// Browse-view PiP integration: sidebar "Return to video", video handoff, Shorts guard, and shortcuts.

const { ipcRenderer } = require('electron')
const rcMod = require('../../util/resolveCommandModifiers')
const xhrModifiers = require('../../util/xhrModifiers')
const localeProvider = require('../../util/localeProvider')
const { isPrimaryModifier, isShortcutKey } = require('../../util/shortcuts')
const {
    walkCommands,
    extractWatchCommand,
    isShortsPivotCommand,
    isReelWatchCommand,
    containsExitAppCommand,
    injectReturnToVideoGuideItem
} = require('../../../pip/helpers')
const {
    swallowKeyEvent,
    setIgnoreStrayKeyUp,
    isBackKey,
    isSelectKey,
    isTypingOrSearchPage,
    loadPipLabels,
    cycleCornerWithFeedback
} = require('./dom')

const GUIDE_LOCALE_TIMEOUT_MS = 400

function renderBrowseHint(text) {
    let el = document.getElementById('vt-pip-browse-hint')
    if (!el && document.body) {
        el = document.createElement('div')
        el.id = 'vt-pip-browse-hint'
        document.body.appendChild(el)
    }
    if (!el) return false;
    el.textContent = text;
    el.classList.add('visible')
    clearTimeout(el._hideTimer)
    el._hideTimer = setTimeout(() => el.classList.remove('visible'), 4500)
    return true;
}

function getFocusedGuideEntry() {
    return (
        document.querySelector('ytlr-guide-entry-renderer.zylon-focus') ||
        document.activeElement?.closest?.('ytlr-guide-entry-renderer') ||
        null
    );
}

function isGuideFocused() {
    const guide = document.querySelector('ytlr-guide-response')
    return !!(
        guide?.classList?.contains('zylon-focus') ||
        document.activeElement?.closest?.('ytlr-guide-response, ytlr-guide-entry-renderer') ||
        document.querySelector('ytlr-guide-entry-renderer.zylon-focus')
    );
}

function isInsideShortsPage() {
    return !!(
        document.body?.classList?.contains('WEB_PAGE_TYPE_SHORTS') ||
        document.querySelector('ytlr-shorts-page.zylon-focus')
    );
}

function getForwardedVolumeAction(e) {
    if (e.keyCode === 16002) return 'up';
    if (e.keyCode === 16001) return 'down';
    if (e.keyCode === 16000) return 'mute';
    if (!isShortcutKey(e) || isTypingOrSearchPage()) return null;

    const key = e.key || e.keyCode;
    if (key === '+' || key === '=' || key === 187) return 'up';
    if (key === '-' || key === 189) return 'down';
    if (key === 'm' || key === 'M' || key === 77) return 'mute';
    return null;
}

module.exports = function initBrowseView() {
    let pipActive = false;
    let receivedPushState = false;
    const labels = loadPipLabels(null, localeProvider)

    async function getLocalizedReturnLabel() {
        let loc = localeProvider.getLocale()
        if (!loc) {
            await Promise.race([
                localeProvider.waitUntilAvailable().catch(() => {}),
                new Promise((resolve) => setTimeout(resolve, GUIDE_LOCALE_TIMEOUT_MS))
            ])
            loc = localeProvider.getLocale()
        }
        return loc?.settings?.features?.settings?.pip?.return_to_video || labels.returnToVideo;
    }

    // Inject "Return to video" into /youtubei/v1/guide; short-circuit synchronously for all other XHRs
    xhrModifiers.addResponseModifier((url, text) => {
        if (!url.startsWith('/youtubei/v1/guide')) return;
        return (async () => {
            try {
                const json = JSON.parse(text)
                const label = await getLocalizedReturnLabel()
                injectReturnToVideoGuideItem(json, label)
                return JSON.stringify(json);
            } catch {
                return;
            }
        })();
    })

    const pauseBrowseVideos = () => {
        for (const v of document.querySelectorAll('video')) {
            try {
                v.pause()
            } catch {}
        }
    }

    // Pause stray hover-preview videos whenever browseView is detached/inactive
    document.addEventListener('play', (e) => {
        if (!pipActive && e.target?.tagName === 'VIDEO') {
            try {
                e.target.pause()
            } catch {}
        }
    }, true)

    let pendingHint = null;
    let hintDomListener = false;

    const showBrowseHint = (text) => {
        if (renderBrowseHint(text)) {
            pendingHint = null;
            return;
        }
        pendingHint = text;
        if (!hintDomListener) {
            hintDomListener = true;
            document.addEventListener('DOMContentLoaded', () => {
                hintDomListener = false;
                if (pipActive && pendingHint) {
                    const msg = pendingHint;
                    pendingHint = null;
                    renderBrowseHint(msg)
                }
            }, { once: true })
        }
    }

    const applyPipState = (state) => {
        const wasActive = pipActive;
        pipActive = !!state?.active;
        if (pipActive && !wasActive) {
            setIgnoreStrayKeyUp(250)
            showBrowseHint(labels.browseHint)
        } else if (!pipActive) {
            pendingHint = null;
            pauseBrowseVideos()
        }
    }

    ipcRenderer.on('pip-state', (_event, state) => {
        receivedPushState = true;
        applyPipState(state)
    })
    ipcRenderer.invoke('pip-get-state').then((state) => {
        if (!receivedPushState) applyPipState(state)
    }).catch(() => {})

    let lastExplicitKeySelectAt = 0;
    let lastExplicitPointerSelectAt = 0;
    let lastGuidePointerDownAt = 0;
    let lastGuidePointerEntry = null;
    let allowBrowseShortsUntil = 0;
    let pendingShortsPivotCmd = null;
    let pendingShortsEntry = null;

    const clearPendingShorts = () => {
        pendingShortsPivotCmd = null;
        pendingShortsEntry = null;
    }

    // Track pointer clicks separately from keyboard focus so clicking a thumbnail works on the first click even while the sidebar still holds .zylon-focus
    document.addEventListener('pointerdown', (e) => {
        if (!pipActive) return;
        const guideEntry = e.target?.closest?.('ytlr-guide-entry-renderer')
        if (guideEntry || e.target?.closest?.('ytlr-guide-response')) {
            lastExplicitPointerSelectAt = 0;
            lastGuidePointerDownAt = Date.now()
            lastGuidePointerEntry = guideEntry || null;
        } else {
            lastExplicitPointerSelectAt = Date.now()
            lastGuidePointerDownAt = 0;
            lastGuidePointerEntry = null;
        }
    }, true)

    document.addEventListener('click', (e) => {
        if (!pipActive || !pendingShortsPivotCmd || !pendingShortsEntry) return;
        const entry = e.target?.closest?.('ytlr-guide-entry-renderer')
        if (entry && entry === pendingShortsEntry) {
            const cmd = pendingShortsPivotCmd;
            clearPendingShorts()
            lastGuidePointerDownAt = 0;
            lastGuidePointerEntry = null;
            allowBrowseShortsUntil = Date.now() + 3000;
            e.preventDefault()
            e.stopImmediatePropagation()
            rcMod.resolveCommand(cmd)
        }
    }, true)

    // Intercept video launches, Shorts pivot auto-loads, and Exit YouTube attempts in browseView
    rcMod.addInputModifier((command) => {
        if (!pipActive) return command;

        const commands = walkCommands(command)
        if (commands.some((cmd) => cmd?.signalAction?.signal === 'VT_PIP_EXPAND')) {
            ipcRenderer.invoke('pip-exit')
            return false;
        }

        if (containsExitAppCommand(command)) {
            ipcRenderer.invoke('pip-exit')
            return false;
        }

        // Block automatic Shorts playback while scrolling past the Shorts tab, but allow explicit clicks
        if (isShortsPivotCommand(command)) {
            const now = Date.now()
            const clickedGuideEntry = (now - lastGuidePointerDownAt) < 1000 && !!lastGuidePointerEntry;
            if (now <= allowBrowseShortsUntil || clickedGuideEntry) {
                clearPendingShorts()
                lastGuidePointerDownAt = 0;
                lastGuidePointerEntry = null;
                allowBrowseShortsUntil = now + 3000;
                return command;
            }
            pendingShortsPivotCmd = command;
            pendingShortsEntry = getFocusedGuideEntry()
            // Refresh after Leanback finishes moving .zylon-focus onto the Shorts entry
            setTimeout(() => {
                if (pendingShortsPivotCmd === command) {
                    const focused = getFocusedGuideEntry()
                    if (focused) pendingShortsEntry = focused;
                }
            }, 0)
            return false;
        }

        if (commands.some((cmd) => cmd?.browseEndpoint || cmd?.searchEndpoint || cmd?.signalAction || cmd?.openPopupAction)) {
            clearPendingShorts()
            lastGuidePointerDownAt = 0;
            lastGuidePointerEntry = null;
        }

        const watchCmd = extractWatchCommand(command)
        if (watchCmd) {
            const now = Date.now()
            const recentPointerSelect = (now - lastExplicitPointerSelectAt) < 2000;
            const recentKeySelect = !isGuideFocused() && (now - lastExplicitKeySelectAt) < 2000;
            const explicitlySelected = recentPointerSelect || recentKeySelect;

            if (isReelWatchCommand(command)) {
                if (now <= allowBrowseShortsUntil || isInsideShortsPage()) {
                    return command;
                }
                if (!explicitlySelected) return false;
            } else if (!explicitlySelected) {
                return false;
            }

            lastExplicitPointerSelectAt = 0;
            lastExplicitKeySelectAt = 0;
            ipcRenderer.invoke('pip-play-from-browse', watchCmd)
            return false;
        }

        return command;
    })

    // Keyboard, remote, and gamepad bindings inside browseView while PiP is active
    window.addEventListener('keydown', (e) => {
        if (!pipActive) return;

        lastGuidePointerDownAt = 0;
        lastGuidePointerEntry = null;

        const volumeAction = getForwardedVolumeAction(e)
        if (volumeAction) {
            swallowKeyEvent(e)
            ipcRenderer.invoke('pip-volume-action', volumeAction)
            return;
        }

        if (!e.ctrlKey && !e.altKey && !e.metaKey) {
            if (isSelectKey(e)) {
                if (isGuideFocused()) {
                    const focusedGuide = getFocusedGuideEntry()
                    if (pendingShortsPivotCmd && pendingShortsEntry && focusedGuide === pendingShortsEntry) {
                        const cmd = pendingShortsPivotCmd;
                        clearPendingShorts()
                        allowBrowseShortsUntil = Date.now() + 3000;
                        swallowKeyEvent(e)
                        if (!e.repeat) rcMod.resolveCommand(cmd)
                        return;
                    }
                } else {
                    lastExplicitKeySelectAt = Date.now()
                }
            }

            // Pressing Back while focus sits on the left Guide sidebar maximizes PiP
            if (isBackKey(e) && isGuideFocused()) {
                swallowKeyEvent(e)
                if (!e.repeat) ipcRenderer.invoke('pip-exit')
                return;
            }
        }

        if (e.key === 'MediaPlayPause' || e.code === 'MediaPlayPause' || e.keyCode === 179) {
            swallowKeyEvent(e)
            if (!e.repeat) ipcRenderer.invoke('pip-toggle-playback')
            return;
        }

        // Ctrl/Cmd+O exits PiP and opens VacuumTube Settings on mainView in one press
        if (isPrimaryModifier(e) && !e.shiftKey && (e.key || '').toLowerCase() === 'o') {
            swallowKeyEvent(e)
            if (!e.repeat) ipcRenderer.invoke('pip-exit', { stopPlayback: false, openSettings: true })
            return;
        }

        if (isPrimaryModifier(e) && e.shiftKey) {
            const k = (e.key || '').toLowerCase()
            if (k === 'p') {
                swallowKeyEvent(e)
                if (!e.repeat) ipcRenderer.invoke('pip-exit')
                return;
            }
            if (k === 'm') {
                swallowKeyEvent(e)
                if (!e.repeat) {
                    cycleCornerWithFeedback(ipcRenderer, labels, (msg) => showBrowseHint(`${labels.pipPrefix}${msg}`))
                }
                return;
            }
            if (k === 'x') {
                swallowKeyEvent(e)
                if (!e.repeat) ipcRenderer.invoke('pip-exit', { stopPlayback: true })
                return;
            }
        }

        if (!e.ctrlKey && !e.altKey && !e.metaKey && !isTypingOrSearchPage()) {
            const k = (e.key || '').toLowerCase()
            if (k === 'i' && !e.shiftKey) {
                swallowKeyEvent(e)
                if (!e.repeat) ipcRenderer.invoke('pip-exit')
                return;
            }
            if (k === 'i' && e.shiftKey) {
                swallowKeyEvent(e)
                if (!e.repeat) {
                    cycleCornerWithFeedback(ipcRenderer, labels, (msg) => showBrowseHint(`${labels.pipPrefix}${msg}`))
                }
                return;
            }
        }
    }, true)
}
