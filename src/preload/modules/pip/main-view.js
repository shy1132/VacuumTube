// Main-view PiP integration: overlay controls, playback-settings item, playback handoff, and shortcuts.

const { ipcRenderer } = require('electron')
const rcMod = require('../../util/resolveCommandModifiers')
const ui = require('../../util/ui')
const { isPrimaryModifier, isShortcutKey, isSettingsOpen } = require('../../util/shortcuts')
const { walkCommands } = require('../../../pip/helpers')
const {
    swallowKeyEvent,
    setIgnoreStrayKeyUp,
    isBackKey,
    getCurrentVideoId,
    isOnWatchPage,
    isTypingOrSearchPage,
    hasBlockingOverlayOpen,
    isActivelyPlayingVideo,
    hasActiveWatchVideo,
    loadPipLabels,
    cycleCornerWithFeedback
} = require('./dom')

const VOLUME_ACTION_KEY_CODES = {
    up: 16002,
    down: 16001,
    mute: 16000
}

module.exports = function initMainView(shared) {
    let pipActive = false;
    let receivedPushState = false;

    const labels = loadPipLabels((updated) => {
        const expandBtn = document.querySelector('#vt-pip-controls .vt-pip-btn-expand')
        if (expandBtn) expandBtn.textContent = `⤢ ${updated.expandBtn}`;
        const moveBtn = document.querySelector('#vt-pip-controls .vt-pip-btn-corner')
        if (moveBtn) moveBtn.textContent = `↻ ${updated.moveBtn}`;
        const pill = document.querySelector('#vt-pip-controls .vt-pip-expand-pill')
        if (pill) pill.textContent = updated.expandHint;
    })

    function ensurePipControlsOverlay() {
        let root = document.getElementById('vt-pip-controls')
        if (root || !document.body) return root;

        root = document.createElement('div')
        root.id = 'vt-pip-controls'

        const top = document.createElement('div')
        top.className = 'vt-pip-controls-top'

        const expandBtn = document.createElement('button')
        expandBtn.type = 'button'
        expandBtn.className = 'vt-pip-btn vt-pip-btn-expand'
        expandBtn.textContent = `⤢ ${labels.expandBtn}`
        expandBtn.addEventListener('click', (e) => {
            e.preventDefault()
            e.stopImmediatePropagation()
            ipcRenderer.invoke('pip-exit')
        })

        const moveBtn = document.createElement('button')
        moveBtn.type = 'button'
        moveBtn.className = 'vt-pip-btn vt-pip-btn-corner'
        moveBtn.textContent = `↻ ${labels.moveBtn}`
        moveBtn.addEventListener('click', (e) => {
            e.preventDefault()
            e.stopImmediatePropagation()
            ipcRenderer.invoke('pip-cycle-corner')
        })

        const closeBtn = document.createElement('button')
        closeBtn.type = 'button'
        closeBtn.className = 'vt-pip-btn vt-pip-btn-close'
        closeBtn.textContent = labels.closeBtn
        closeBtn.addEventListener('click', (e) => {
            e.preventDefault()
            e.stopImmediatePropagation()
            ipcRenderer.invoke('pip-exit', { stopPlayback: true })
        })

        top.append(expandBtn, moveBtn, closeBtn)

        const bottom = document.createElement('div')
        bottom.className = 'vt-pip-controls-bottom'

        const pill = document.createElement('span')
        pill.className = 'vt-pip-expand-pill'
        pill.textContent = labels.expandHint
        bottom.appendChild(pill)

        root.append(top, bottom)
        document.body.appendChild(root)
        return root;
    }

    function flashPipControls() {
        const root = ensurePipControlsOverlay()
        if (!root) return;
        root.classList.add('vt-pip-controls-visible')
        clearTimeout(root._hideTimer)
        root._hideTimer = setTimeout(() => root.classList.remove('vt-pip-controls-visible'), 4000)
    }

    function buildPipMenuItem() {
        return {
            compactLinkRenderer: {
                icon: { iconType: 'PICTURE_IN_PICTURE' },
                serviceEndpoint: {
                    signalAction: { signal: 'VT_PIP_TOGGLE' }
                },
                title: {
                    runs: [ { text: labels.title } ]
                }
            }
        };
    }

    function injectPipMenuItem(items) {
        if (!Array.isArray(items)) return;
        const existingIdx = items.findIndex((item) =>
            item?.compactLinkRenderer?.serviceEndpoint?.signalAction?.signal === 'VT_PIP_TOGGLE'
        )
        const item = buildPipMenuItem()
        if (existingIdx === -1) {
            const speedIdx = items.findIndex((existing) =>
                existing?.compactLinkRenderer?.serviceEndpoint?.openClientOverlayAction?.type === 'CLIENT_OVERLAY_TYPE_VIDEO_PLAYBACK_SPEED'
            )
            const insertAt = speedIdx === -1 ? items.length : speedIdx + 1;
            items.splice(insertAt, 0, item)
        } else {
            items[existingIdx] = item;
        }
    }

    function closePlaybackSettingsPopup() {
        try {
            rcMod.resolveCommand({ signalAction: { signal: 'POPUP_BACK' } })
        } catch {}
    }

    // Hook playback-settings popup and handle menu selection (strip stale entry if feature was turned off)
    rcMod.addInputModifier((command) => {
        if (command?.openPopupAction?.uniqueId === 'playback-settings') {
            const items = command?.openPopupAction?.popup?.overlaySectionRenderer?.overlay?.overlayTwoPanelRenderer?.actionPanel?.overlayPanelRenderer?.content?.overlayPanelItemListRenderer?.items;
            if (Array.isArray(items)) {
                if (shared.featureEnabled) {
                    injectPipMenuItem(items)
                } else {
                    const idx = items.findIndex((item) =>
                        item?.compactLinkRenderer?.serviceEndpoint?.signalAction?.signal === 'VT_PIP_TOGGLE'
                    )
                    if (idx !== -1) items.splice(idx, 1)
                }
            }
            return command;
        }

        if (walkCommands(command).some((cmd) => cmd?.signalAction?.signal === 'VT_PIP_TOGGLE')) {
            setTimeout(() => {
                closePlaybackSettingsPopup()
                if (shared.featureEnabled && hasActiveWatchVideo()) {
                    ipcRenderer.invoke('pip-toggle')
                }
            }, 0)
            return false;
        }

        return command;
    })

    let lastPipState = null;
    let domReadyScheduled = false;

    const applyPipState = (state) => {
        const wasActive = pipActive;
        lastPipState = state;
        pipActive = !!state?.active;
        document.documentElement?.classList?.toggle('vt-pip-active', pipActive)
        document.documentElement?.classList?.toggle('vt-pip-rounded', pipActive && !!state?.rounded)
        if (pipActive) {
            if (!document.body || !document.documentElement) {
                if (!domReadyScheduled) {
                    domReadyScheduled = true;
                    document.addEventListener('DOMContentLoaded', () => {
                        domReadyScheduled = false;
                        if (!pipActive) return;
                        document.documentElement?.classList?.toggle('vt-pip-active', true)
                        document.documentElement?.classList?.toggle('vt-pip-rounded', !!lastPipState?.rounded)
                        flashPipControls()
                    }, { once: true })
                }
            } else if (!wasActive) {
                flashPipControls()
            }
        } else if (wasActive) {
            setIgnoreStrayKeyUp(250)
        }
    }

    ipcRenderer.on('pip-state', (_event, state) => {
        receivedPushState = true;
        applyPipState(state)
    })
    ipcRenderer.invoke('pip-get-state').then((state) => {
        if (!receivedPushState) applyPipState(state)
    }).catch(() => {})

    // Play a video picked from browseView directly in mainView without resetting if already playing
    ipcRenderer.on('pip-play-command', (_event, watchCommand) => {
        const targetId = watchCommand?.watchEndpoint?.videoId
        if (!targetId) return;
        if (targetId === getCurrentVideoId() && isOnWatchPage()) {
            const video = document.querySelector('video')
            if (video && video.paused) video.play().catch(() => {})
            return;
        }
        rcMod.resolveCommand(watchCommand)
    })

    ipcRenderer.on('pip-toggle-playback', () => {
        const video = document.querySelector('video')
        if (video) {
            if (video.paused) video.play().catch(() => {})
            else video.pause()
            return;
        }
        rcMod.resolveCommand({
            commandMetadata: { webCommandMetadata: { clientAction: true } },
            playerControlAction: {
                playerControlType: 'PLAYER_CONTROL_ACTION_TYPE_PLAY_PAUSE',
                userInitiated: true
            }
        })
    })

    ipcRenderer.on('pip-volume-action', (_event, action) => {
        const keyCode = VOLUME_ACTION_KEY_CODES[action]
        if (!keyCode) return;
        const event = new Event('keydown')
        event.keyCode = keyCode;
        document.dispatchEvent(event)
    })

    ipcRenderer.on('pip-open-settings', () => {
        window.vtOpenSettingsOverlay?.()
    })

    ipcRenderer.on('pip-stop-and-browse', () => {
        const video = document.querySelector('video')
        if (video) video.pause()
        if (isOnWatchPage()) {
            rcMod.resolveCommand({
                browseEndpoint: { browseId: 'FEwhat_to_watch' }
            })
        }
    })

    // Suppress Leanback pointer-to-Enter handling on the corner PiP while still letting clicks reach our overlay buttons
    for (const evtName of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        window.addEventListener(evtName, (e) => {
            if (!pipActive) return;
            e.stopPropagation()
        }, true)
    }

    // Clicking the corner PiP video (outside our overlay buttons) expands it back to fullscreen
    window.addEventListener('click', (e) => {
        if (!pipActive) return;
        if (e.target?.closest?.('.vt-pip-btn')) return;
        e.preventDefault()
        e.stopImmediatePropagation()
        ipcRenderer.invoke('pip-exit')
    }, true)

    // Keyboard & remote bindings in mainView (capture phase so Back intercepts before video stops)
    window.addEventListener('keydown', (e) => {
        if (!shared.featureEnabled) return;

        if (isPrimaryModifier(e) && e.shiftKey) {
            const k = (e.key || '').toLowerCase()
            if (k === 'p') {
                swallowKeyEvent(e)
                if (e.repeat) return;
                if (pipActive || hasActiveWatchVideo()) {
                    ipcRenderer.invoke('pip-toggle')
                } else {
                    ui.toast(labels.title, labels.noVideo)
                }
                return;
            }
            if (k === 'm') {
                swallowKeyEvent(e)
                if (e.repeat) return;
                cycleCornerWithFeedback(ipcRenderer, labels, (msg) => ui.toast(labels.title, msg))
                return;
            }
            if (k === 'x') {
                if (!pipActive) return;
                swallowKeyEvent(e)
                if (e.repeat) return;
                ipcRenderer.invoke('pip-exit', { stopPlayback: true })
                return;
            }
        }

        // Plain 'i' / 'Shift+I' shortcuts (skip when typing, searching, or inside settings)
        if (!e.ctrlKey && !e.altKey && !e.metaKey && !isSettingsOpen() && !isTypingOrSearchPage()) {
            const k = (e.key || '').toLowerCase()
            if (k === 'i' && !e.shiftKey) {
                if (pipActive || hasActiveWatchVideo()) {
                    swallowKeyEvent(e)
                    if (!e.repeat) ipcRenderer.invoke('pip-toggle')
                }
                return;
            }
            if (k === 'i' && e.shiftKey && pipActive) {
                swallowKeyEvent(e)
                if (!e.repeat) {
                    cycleCornerWithFeedback(ipcRenderer, labels, (msg) => ui.toast(labels.title, msg))
                }
                return;
            }
        }

        // Pressing Back while a video is actively playing drops into corner PiP
        if (shared.pipOnBack && !pipActive && isShortcutKey(e)) {
            if (isBackKey(e) && isActivelyPlayingVideo() && !hasBlockingOverlayOpen()) {
                swallowKeyEvent(e)
                if (!e.repeat) ipcRenderer.invoke('pip-enter')
            }
        }
    }, true)
}
