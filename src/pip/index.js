// In-app Picture-in-Picture (PiP) miniplayer controller for VacuumTube.
// Keeps the live mainView running in a corner overlay while a lazy, muted browseView opens behind it.

const helpers = require('./helpers.js')

const {
    PIP_CORNERS,
    DEFAULT_IDLE_TEARDOWN_MS,
    isFeatureEnabled,
    normalizeCorner,
    normalizeSizePercent,
    nextCorner,
    computePipBounds,
    extractWatchCommand
} = helpers

const VALID_VOLUME_ACTIONS = new Set([ 'up', 'down', 'mute' ])

function createPipController({
    electron,
    win,
    mainView,
    getConfig,
    updateConfig,
    ua,
    youtubeUrl,
    webPreferences,
    attachAccelerators,
    idleTeardownMs = DEFAULT_IDLE_TEARDOWN_MS
}) {
    let browseView = null;
    let browseAttached = false;
    let active = false;
    let rounded = false;
    let destroyed = false;
    let enterToken = 0;
    let pendingEnter = null;
    let pendingEnterToken = 0;
    let idleTeardownTimer = null;

    function getState() {
        const cfg = getConfig()
        return {
            active,
            corner: normalizeCorner(cfg.pip_corner),
            sizePercent: normalizeSizePercent(cfg.pip_size),
            rounded
        };
    }

    function sendState() {
        const state = getState()
        if (mainView && !mainView.webContents.isDestroyed()) {
            mainView.webContents.send('pip-state', { ...state, role: 'main' })
        }
        if (browseView && !browseView.webContents.isDestroyed()) {
            browseView.webContents.send('pip-state', { ...state, role: 'browse' })
        }
    }

    function closeView(view) {
        if (view && !view.webContents.isDestroyed()) {
            try {
                view.webContents.close()
            } catch {}
        }
    }

    function clearIdleTeardown() {
        if (idleTeardownTimer) {
            clearTimeout(idleTeardownTimer)
            idleTeardownTimer = null;
        }
    }

    function destroyBrowseView(target = browseView) {
        if (!target) return;
        clearIdleTeardown()
        if (target === browseView) {
            if (browseAttached && win && !win.isDestroyed()) {
                try {
                    win.contentView.removeChildView(target)
                } catch {}
            }
            browseAttached = false;
            browseView = null;
        }
        closeView(target)
    }

    function scheduleIdleTeardown() {
        clearIdleTeardown()
        if (!browseView || active || destroyed) return;
        const cfg = getConfig()
        if (cfg?.low_memory_mode) {
            destroyBrowseView()
            return;
        }
        idleTeardownTimer = setTimeout(() => {
            idleTeardownTimer = null;
            if (!active && !destroyed) {
                destroyBrowseView()
            }
        }, idleTeardownMs)
        if (typeof idleTeardownTimer.unref === 'function') {
            idleTeardownTimer.unref()
        }
    }

    function applyRadius(view, radius) {
        if (view && typeof view.setBorderRadius === 'function') {
            try {
                view.setBorderRadius(radius)
                return radius > 0;
            } catch {
                return false;
            }
        }
        return false;
    }

    function focusActiveView() {
        if (destroyed) return;
        const target = (active && browseView && !browseView.webContents.isDestroyed())
            ? browseView.webContents
            : mainView?.webContents;
        if (target && !target.isDestroyed() && !target.isDevToolsFocused?.()) {
            target.focus()
        }
    }

    function updateLayout() {
        if (destroyed || !win || win.isDestroyed() || !mainView) return;
        const [ w, h ] = win.getContentSize()
        if (w <= 0 || h <= 0) return;

        if (active && browseView && browseAttached) {
            browseView.setBounds({ x: 0, y: 0, width: w, height: h })
            const cfg = getConfig()
            const pipBounds = computePipBounds(w, h, {
                corner: cfg.pip_corner,
                sizePercent: cfg.pip_size
            })
            mainView.setBounds(pipBounds)
            rounded = applyRadius(mainView, 14)
        } else {
            rounded = false;
            applyRadius(mainView, 0)
            mainView.setBounds({ x: 0, y: 0, width: w, height: h })
        }
    }

    function isEnterCancelled(token) {
        return destroyed || token !== enterToken || !win || win.isDestroyed() || !isFeatureEnabled(getConfig());
    }

    async function ensureBrowseView(token) {
        if (isEnterCancelled(token)) return null;
        if (browseView && !browseView.webContents.isDestroyed()) return browseView;

        const view = new electron.WebContentsView({
            webPreferences: {
                ...webPreferences,
                additionalArguments: [
                    ...(webPreferences.additionalArguments || []),
                    '--vt-browse-view'
                ]
            }
        })

        // Keep hover previews in browseView strictly muted so they never compete with PiP audio
        view.webContents.setAudioMuted(true)
        view.setBackgroundColor('#0f0f0f')
        attachAccelerators?.(view.webContents)

        const syncBrowseIfActive = () => {
            if (active && browseView === view && !view.webContents.isDestroyed()) {
                sendState()
                focusActiveView()
            }
        }
        view.webContents.on('dom-ready', syncBrowseIfActive)
        view.webContents.on('did-finish-load', syncBrowseIfActive)

        let viewGone = false;
        const handleBrowseViewGone = () => {
            viewGone = true;
            if (browseView !== view) return;
            clearIdleTeardown()
            const wasActiveOrAttached = active || browseAttached;
            if (browseAttached && win && !win.isDestroyed()) {
                try {
                    win.contentView.removeChildView(view)
                } catch {}
            }
            browseAttached = false;
            browseView = null;
            closeView(view)
            if (active) {
                active = false;
                enterToken++;
            }
            if (wasActiveOrAttached && !destroyed && win && !win.isDestroyed()) {
                updateLayout()
                sendState()
                focusActiveView()
            }
        }
        view.webContents.on('destroyed', handleBrowseViewGone)
        view.webContents.on('render-process-gone', handleBrowseViewGone)

        const isViewInvalid = () => viewGone || isEnterCancelled(token) || view.webContents.isDestroyed()

        try {
            await view.webContents.loadURL('about:blank')
            if (isViewInvalid()) {
                closeView(view)
                return null;
            }

            await ua.applyToWebContents(view.webContents)
            if (isViewInvalid()) {
                closeView(view)
                return null;
            }

            Promise.resolve(view.webContents.loadURL(youtubeUrl, { userAgent: ua.userAgent })).catch((err) => {
                if (!destroyed && !view.webContents.isDestroyed()) {
                    console.error('[PiP] Failed to load browse view URL', err)
                }
            })

            browseView = view;
            return view;
        } catch (err) {
            closeView(view)
            if (!destroyed) {
                console.error('[PiP] Failed to initialize browse view', err)
            }
            return null;
        }
    }

    async function enter() {
        if (destroyed || !isFeatureEnabled(getConfig()) || !win || win.isDestroyed()) return getState();

        clearIdleTeardown()
        if (active) {
            updateLayout()
            focusActiveView()
            return getState();
        }
        if (pendingEnter && pendingEnterToken === enterToken) {
            return pendingEnter;
        }

        const token = ++enterToken;
        pendingEnterToken = token;
        const enterPromise = (async () => {
            const view = await ensureBrowseView(token)
            if (!view || isEnterCancelled(token) || view.webContents.isDestroyed()) {
                if (view && !active && !browseAttached && pendingEnter === enterPromise) {
                    const cfg = getConfig()
                    if (destroyed || !isFeatureEnabled(cfg) || cfg?.low_memory_mode) {
                        destroyBrowseView(view)
                    } else {
                        scheduleIdleTeardown()
                    }
                }
                return getState();
            }

            // Mount muted browseView underneath mainView (index 0)
            view.webContents.setAudioMuted(true)
            if (!browseAttached) {
                win.contentView.addChildView(view, 0)
                browseAttached = true;
            }

            active = true;
            updateLayout()
            sendState()
            focusActiveView()
            return getState();
        })();

        pendingEnter = enterPromise;
        try {
            return await enterPromise;
        } finally {
            if (pendingEnter === enterPromise) {
                pendingEnter = null;
            }
        }
    }

    function exit(options) {
        const { stopPlayback = false, openSettings = false } = options || {};
        enterToken++;

        if (destroyed || !win || win.isDestroyed()) return getState();
        if (!active && !browseAttached) {
            if (openSettings && mainView && !mainView.webContents.isDestroyed()) {
                mainView.webContents.send('pip-open-settings')
                focusActiveView()
            }
            return getState();
        }

        active = false;
        if (browseView && browseAttached) {
            try {
                win.contentView.removeChildView(browseView)
            } catch {}
            browseAttached = false;
        }

        updateLayout()
        sendState()

        if (mainView && !mainView.webContents.isDestroyed()) {
            if (stopPlayback) {
                mainView.webContents.send('pip-stop-and-browse')
            }
            if (openSettings) {
                mainView.webContents.send('pip-open-settings')
            }
        }
        focusActiveView()

        scheduleIdleTeardown()
        return getState();
    }

    async function toggle() {
        const entering = pendingEnter !== null && pendingEnterToken === enterToken;
        return (active || entering) ? exit() : enter();
    }

    function cycleCorner(explicitCorner) {
        if (destroyed) return getState();
        const cfg = getConfig()
        if (!isFeatureEnabled(cfg)) return getState();

        const target = explicitCorner && PIP_CORNERS.includes(explicitCorner)
            ? explicitCorner
            : nextCorner(cfg.pip_corner)

        updateConfig({ pip_corner: target })
        if (active) {
            focusActiveView()
        }
        return getState();
    }

    function playFromBrowse(command) {
        if (destroyed) return false;
        const watchCmd = extractWatchCommand(command)
        if (!watchCmd) return false;

        exit({ stopPlayback: false })
        if (mainView && !mainView.webContents.isDestroyed()) {
            mainView.webContents.send('pip-play-command', watchCmd)
        }
        return true;
    }

    function toggleMainPlayback() {
        if (destroyed) return;
        if (mainView && !mainView.webContents.isDestroyed()) {
            mainView.webContents.send('pip-toggle-playback')
        }
    }

    function forwardVolumeAction(action) {
        if (destroyed || !VALID_VOLUME_ACTIONS.has(action)) return false;
        if (mainView && !mainView.webContents.isDestroyed()) {
            mainView.webContents.send('pip-volume-action', action)
            return true;
        }
        return false;
    }

    function broadcastConfig(newConfig) {
        if (destroyed) return;

        if (!isFeatureEnabled(newConfig)) {
            enterToken++;
            if (active || browseAttached) {
                exit({ stopPlayback: false })
            }
            destroyBrowseView()
            return;
        }

        if (browseView && !browseView.webContents.isDestroyed()) {
            if (!active && newConfig.low_memory_mode) {
                destroyBrowseView()
            } else {
                browseView.webContents.send('config-update', newConfig)
            }
        }

        if (active) {
            updateLayout()
            sendState()
        }
    }

    function notifyWindowFocus(focused) {
        const event = focused ? 'focus' : 'blur'
        if (mainView && !mainView.webContents.isDestroyed()) {
            mainView.webContents.send(event)
        }
        if (browseView && !browseView.webContents.isDestroyed()) {
            browseView.webContents.send(event)
        }
    }

    function destroy() {
        destroyed = true;
        enterToken++;
        active = false;
        clearIdleTeardown()
        destroyBrowseView()
    }

    return {
        enter,
        exit,
        toggle,
        cycleCorner,
        playFromBrowse,
        toggleMainPlayback,
        forwardVolumeAction,
        focusActiveView,
        updateLayout,
        broadcastConfig,
        notifyWindowFocus,
        getState,
        isActive: () => active,
        destroy
    };
}

function registerPipIpc(ipcMain, getController) {
    ipcMain.handle('pip-enter', () => getController()?.enter())
    ipcMain.handle('pip-exit', (_e, options) => getController()?.exit(options))
    ipcMain.handle('pip-toggle', () => getController()?.toggle())
    ipcMain.handle('pip-cycle-corner', (_e, corner) => getController()?.cycleCorner(corner))
    ipcMain.handle('pip-play-from-browse', (_e, command) => getController()?.playFromBrowse(command))
    ipcMain.handle('pip-toggle-playback', () => getController()?.toggleMainPlayback())
    ipcMain.handle('pip-volume-action', (_e, action) => getController()?.forwardVolumeAction(action))
    ipcMain.handle('pip-get-state', () => getController()?.getState() || {
        active: false,
        corner: 'bottom-right',
        sizePercent: 30,
        rounded: false
    })
}

module.exports = {
    ...helpers,
    createPipController,
    registerPipIpc
}
