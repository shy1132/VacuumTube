const assert = require('node:assert/strict')
const test = require('node:test')

const {
    PIP_CORNERS,
    PIP_SIZES,
    DEFAULT_MARGIN,
    isFeatureEnabled,
    normalizeCorner,
    normalizeSizePercent,
    nextCorner,
    computePipBounds,
    walkCommands,
    clonePlainData,
    extractWatchCommand,
    isShortsPivotCommand,
    isReelWatchCommand,
    containsExitAppCommand,
    injectReturnToVideoGuideItem
} = require('../src/pip/helpers.js')
const { createPipController, registerPipIpc } = require('../src/pip')
const { isPrimaryModifier } = require('../src/preload/util/shortcuts.js')
const {
    swallowKeyEvent,
    setIgnoreStrayKeyUp,
    installSwallowedKeyGuards,
    isBackKey,
    isSelectKey,
    cycleCornerWithFeedback
} = require('../src/preload/modules/pip/dom.js')

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    })
    return { promise, resolve, reject };
}

function createMockView({ loadUrlImpl, withBorderRadius = true } = {}) {
    const sent = []
    const listeners = new Map()
    let destroyed = false;
    let muted = false;
    let focused = 0;
    let bounds = null;
    let radius = 0;
    let bg = null;

    const webContents = {
        isDestroyed: () => destroyed,
        send: (ch, payload) => sent.push({ ch, payload }),
        setAudioMuted: (val) => { muted = !!val },
        isAudioMuted: () => muted,
        focus: () => { focused++ },
        loadURL: (url, opts) => (loadUrlImpl ? loadUrlImpl(url, opts) : Promise.resolve()),
        on: (ev, fn) => {
            if (!listeners.has(ev)) listeners.set(ev, [])
            listeners.get(ev).push(fn)
        },
        emit: (ev, ...args) => {
            for (const fn of listeners.get(ev) || []) fn(...args)
        },
        close: () => {
            if (destroyed) return;
            destroyed = true;
            webContents.emit('destroyed')
        }
    }

    const view = {
        webContents,
        sent,
        setBounds: (b) => { bounds = b },
        getBounds: () => bounds,
        getBorderRadius: () => radius,
        setBackgroundColor: (c) => { bg = c },
        getBackgroundColor: () => bg,
        getFocusCount: () => focused
    }

    if (withBorderRadius) {
        view.setBorderRadius = (r) => { radius = r }
    }

    return view;
}

function createControllerHarness({
    initialConfig = {},
    loadUrlImpl,
    applyUaImpl,
    idleTeardownMs = 60000,
    mainViewOptions = {}
} = {}) {
    let cfg = {
        features_enabled: true,
        pip_feature: true,
        pip_corner: 'bottom-right',
        pip_size: 30,
        low_memory_mode: false,
        ...initialConfig
    }

    const children = []
    const mainView = createMockView(mainViewOptions)
    children.push(mainView)

    const createdBrowseViews = []
    const acceleratorAttached = []
    const configUpdates = []

    const mockElectron = {
        WebContentsView: class {
            constructor(opts) {
                const v = createMockView({ loadUrlImpl })
                v.opts = opts;
                createdBrowseViews.push(v)
                return v;
            }
        }
    }

    const win = {
        isDestroyed: () => false,
        getContentSize: () => [ 1920, 1080 ],
        contentView: {
            addChildView: (view, index) => {
                if (typeof index === 'number') children.splice(index, 0, view)
                else children.push(view)
            },
            removeChildView: (view) => {
                const idx = children.indexOf(view)
                if (idx !== -1) children.splice(idx, 1)
            }
        }
    }

    let controller;
    controller = createPipController({
        electron: mockElectron,
        win,
        mainView,
        getConfig: () => cfg,
        updateConfig: (partial) => {
            configUpdates.push(partial)
            cfg = { ...cfg, ...partial }
            controller.broadcastConfig(cfg)
        },
        ua: {
            userAgent: 'MockUA',
            applyToWebContents: (wc) => (applyUaImpl ? applyUaImpl(wc) : Promise.resolve())
        },
        youtubeUrl: 'https://www.youtube.com/tv',
        webPreferences: { preload: '/tmp/preload.js' },
        attachAccelerators: (wc) => acceleratorAttached.push(wc),
        idleTeardownMs
    })

    return {
        controller,
        mainView,
        win,
        children,
        createdBrowseViews,
        acceleratorAttached,
        configUpdates,
        getConfig: () => cfg,
        setConfig: (next) => { cfg = next }
    };
}

test('isFeatureEnabled requires both features_enabled and pip_feature', () => {
    assert.equal(isFeatureEnabled({ features_enabled: true, pip_feature: true }), true)
    assert.equal(isFeatureEnabled({ features_enabled: false, pip_feature: true }), false)
    assert.equal(isFeatureEnabled({ features_enabled: true, pip_feature: false }), false)
    assert.equal(isFeatureEnabled(null), false)
})

test('normalizeCorner falls back to bottom-right for unknown values', () => {
    for (const corner of PIP_CORNERS) {
        assert.equal(normalizeCorner(corner), corner)
    }
    assert.equal(normalizeCorner('center'), 'bottom-right')
    assert.equal(normalizeCorner(undefined), 'bottom-right')
})

test('normalizeSizePercent clamps to PIP_SIZES range (25..40) and defaults to 30', () => {
    assert.deepEqual(PIP_SIZES, [ 25, 30, 35, 40 ])
    assert.equal(normalizeSizePercent(undefined), 30)
    assert.equal(normalizeSizePercent('not-a-number'), 30)
    assert.equal(normalizeSizePercent(10), 25)
    assert.equal(normalizeSizePercent(25), 25)
    assert.equal(normalizeSizePercent(30), 30)
    assert.equal(normalizeSizePercent(40), 40)
    assert.equal(normalizeSizePercent(80), 40)
})

test('nextCorner cycles cleanly through all four corners', () => {
    assert.equal(nextCorner('bottom-right'), 'top-right')
    assert.equal(nextCorner('top-right'), 'top-left')
    assert.equal(nextCorner('top-left'), 'bottom-left')
    assert.equal(nextCorner('bottom-left'), 'bottom-right')
    assert.equal(nextCorner('invalid'), 'top-right')
})

test('computePipBounds places 16:9 miniplayer accurately in every corner', () => {
    const w = 1920;
    const h = 1080;
    const expectedW = Math.round((w * 30) / 100) // 576
    const expectedH = Math.round((expectedW * 9) / 16) // 324

    assert.deepEqual(computePipBounds(w, h, { corner: 'bottom-right', sizePercent: 30 }), {
        x: w - expectedW - DEFAULT_MARGIN,
        y: h - expectedH - DEFAULT_MARGIN,
        width: expectedW,
        height: expectedH
    })

    assert.deepEqual(computePipBounds(w, h, { corner: 'top-right', sizePercent: 30 }), {
        x: w - expectedW - DEFAULT_MARGIN,
        y: DEFAULT_MARGIN,
        width: expectedW,
        height: expectedH
    })

    assert.deepEqual(computePipBounds(w, h, { corner: 'top-left', sizePercent: 30 }), {
        x: DEFAULT_MARGIN,
        y: DEFAULT_MARGIN,
        width: expectedW,
        height: expectedH
    })

    assert.deepEqual(computePipBounds(w, h, { corner: 'bottom-left', sizePercent: 30 }), {
        x: DEFAULT_MARGIN,
        y: h - expectedH - DEFAULT_MARGIN,
        width: expectedW,
        height: expectedH
    })
})

test('computePipBounds clamps safely inside small and extreme viewports/margins', () => {
    const cases = [
        [ 320, 180, { sizePercent: 40, margin: 20 } ],
        [ 100, 60, { sizePercent: 40, margin: 50 } ],
        [ 20, 20, { sizePercent: 40, margin: 28 } ],
        [ 200, 40, { sizePercent: 40, margin: 28 } ],
        [ 1, 1, { sizePercent: 40, margin: 100 } ],
        [ 400, 225, { sizePercent: 30, margin: 0 } ]
    ]

    for (const [ w, h, opts ] of cases) {
        for (const corner of PIP_CORNERS) {
            const bounds = computePipBounds(w, h, { ...opts, corner })
            assert.ok(bounds.x >= 0, `x>=0 for ${w}x${h} ${corner}`)
            assert.ok(bounds.y >= 0, `y>=0 for ${w}x${h} ${corner}`)
            assert.ok(bounds.width >= 1 && bounds.width <= w, `width<=w for ${w}x${h} ${corner}`)
            assert.ok(bounds.height >= 1 && bounds.height <= h, `height<=h for ${w}x${h} ${corner}`)
            assert.ok(bounds.x + bounds.width <= w, `x+w<=w for ${w}x${h} ${corner}`)
            assert.ok(bounds.y + bounds.height <= h, `y+h<=h for ${w}x${h} ${corner}`)
        }
    }
})

test('walkCommands terminates safely on cyclic command graphs and respects maxNodes', () => {
    const a = { id: 'a', commandExecutorCommand: { commands: [] } }
    const b = { id: 'b', commandExecutorCommand: { commands: [ a ] } }
    a.commandExecutorCommand.commands.push(b)

    const walked = walkCommands(a)
    assert.deepEqual(walked.map((c) => c.id), [ 'a', 'b' ])

    const many = { commandExecutorCommand: { commands: Array.from({ length: 50 }, (_, i) => ({ idx: i })) } }
    assert.equal(walkCommands(many, 10).length, 10)
    assert.deepEqual(walkCommands(null), [])
})

test('clonePlainData strips __proto__, constructor, prototype, and tracking fields', () => {
    const hostile = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"clickTrackingParams":"strip","loggingContext":{"x":1},"videoId":"abc12345678","nested":{"__proto__":{"deep":true},"ok":42}}')
    const cloned = clonePlainData(hostile)

    assert.equal(Object.prototype.polluted, undefined)
    assert.equal(Object.prototype.deep, undefined)
    assert.equal(Object.prototype.hasOwnProperty.call(cloned, '__proto__'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(cloned, 'constructor'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(cloned, 'prototype'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(cloned, 'clickTrackingParams'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(cloned, 'loggingContext'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(cloned.nested, '__proto__'), false)
    assert.deepEqual(cloned, { videoId: 'abc12345678', nested: { ok: 42 } })
})

test('extractWatchCommand handles direct, nested, and shorts watch endpoints', () => {
    assert.deepEqual(
        extractWatchCommand({
            watchEndpoint: {
                videoId: 'dQw4w9WgXcQ',
                playlistId: 'PL123',
                index: 2,
                startTimeSeconds: '45',
                continuePlayback: true,
                params: 'resumeParams',
                playerParams: 'playerMeta',
                clickTrackingParams: 'stripMe'
            }
        }),
        {
            watchEndpoint: {
                videoId: 'dQw4w9WgXcQ',
                playlistId: 'PL123',
                index: 2,
                startTimeSeconds: 45,
                continuePlayback: true,
                params: 'resumeParams',
                playerParams: 'playerMeta'
            }
        }
    )

    assert.deepEqual(
        extractWatchCommand({
            commandExecutorCommand: {
                commands: [
                    { signalAction: { signal: 'SOMETHING' } },
                    { watchEndpoint: { videoId: 'abc12345678' } }
                ]
            }
        }),
        { watchEndpoint: { videoId: 'abc12345678' } }
    )

    assert.deepEqual(
        extractWatchCommand({ reelWatchEndpoint: { videoId: 'short123456' } }),
        { watchEndpoint: { videoId: 'short123456' } }
    )

    assert.equal(extractWatchCommand({ browseEndpoint: { browseId: 'FEhome' } }), null)
    assert.equal(extractWatchCommand(null), null)
})

test('containsExitAppCommand detects direct EXIT_APP, nested dialogs, and handles cycles', () => {
    assert.equal(containsExitAppCommand({ signalAction: { signal: 'EXIT_APP' } }), true)
    assert.equal(
        containsExitAppCommand({
            openPopupAction: {
                popup: {
                    confirmDialogRenderer: {
                        confirmButton: {
                            buttonRenderer: {
                                command: {
                                    commandExecutorCommand: {
                                        commands: [ { signalAction: { signal: 'EXIT_APP' } } ]
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }),
        true
    )
    assert.equal(containsExitAppCommand({ startWelcomeCommand: { identityActionContext: { eventTrigger: 'ACCOUNT_EVENT_TRIGGER_ON_EXIT' } } }), true)
    assert.equal(containsExitAppCommand({ browseEndpoint: { browseId: 'FEwhat_to_watch' } }), false)

    const cyclic = { label: 'loop' }
    cyclic.self = cyclic;
    assert.equal(containsExitAppCommand(cyclic), false)
    assert.equal(containsExitAppCommand(null), false)
})

test('injectReturnToVideoGuideItem targets WHAT_TO_WATCH/SEARCH section even with trailing non-section items', () => {
    const guide = {
        items: [
            {
                guideSectionRenderer: {
                    items: [
                        { guideEntryRenderer: { icon: { iconType: 'ACCOUNT_CIRCLE' }, formattedTitle: { simpleText: 'Account' } } }
                    ]
                }
            },
            {
                guideSectionRenderer: {
                    items: [
                        { guideEntryRenderer: { icon: { iconType: 'SEARCH' }, formattedTitle: { simpleText: 'Search' } } },
                        { guideEntryRenderer: { icon: { iconType: 'WHAT_TO_WATCH' }, formattedTitle: { simpleText: 'Home' } } }
                    ]
                }
            },
            {
                guideFooterRenderer: { text: 'Trailing non-section entry' }
            }
        ]
    }

    injectReturnToVideoGuideItem(guide, 'Return to video')
    injectReturnToVideoGuideItem(guide, 'Return to video')

    assert.equal(guide.items[0].guideSectionRenderer.items.length, 1)
    const mainItems = guide.items[1].guideSectionRenderer.items;
    assert.equal(mainItems.length, 3)
    assert.equal(mainItems[0].guideEntryRenderer.formattedTitle.simpleText, 'Return to video')
    assert.equal(mainItems[0].guideEntryRenderer.navigationEndpoint.signalAction.signal, 'VT_PIP_EXPAND')
    assert.equal(mainItems[1].guideEntryRenderer.icon.iconType, 'SEARCH')
})

test('injectReturnToVideoGuideItem falls back to first guideSectionRenderer when no known icon matches', () => {
    const guide = {
        items: [
            { guideHeaderRenderer: {} },
            {
                guideSectionRenderer: {
                    items: [
                        { guideEntryRenderer: { icon: { iconType: 'CUSTOM' }, formattedTitle: { simpleText: 'Custom' } } }
                    ]
                }
            }
        ]
    }
    injectReturnToVideoGuideItem(guide, 'Zurück zum Video')
    const items = guide.items[1].guideSectionRenderer.items;
    assert.equal(items.length, 2)
    assert.equal(items[0].guideEntryRenderer.formattedTitle.simpleText, 'Zurück zum Video')
})

test('isShortsPivotCommand distinguishes sidebar Shorts pivot loads from explicit video clicks', () => {
    assert.equal(isShortsPivotCommand({
        reelWatchEndpoint: {
            watchEndpointSource: 'REEL_WATCH_ENDPOINT_SOURCE_SHORTS_PIVOT_BAR',
            sequenceProvider: 'REEL_WATCH_SEQUENCE_PROVIDER_RPC'
        }
    }), true)
    assert.equal(isShortsPivotCommand({
        reelWatchEndpoint: { videoId: 'short123456' }
    }), false)
    assert.equal(isReelWatchCommand({
        reelWatchEndpoint: { videoId: 'short123456' }
    }), true)
    assert.equal(isReelWatchCommand({
        watchEndpoint: { videoId: 'dQw4w9WgXcQ' }
    }), false)
})

test('isPrimaryModifier supports Cmd/Ctrl properly across darwin, linux, and win32', () => {
    assert.equal(isPrimaryModifier({ metaKey: true, ctrlKey: false, altKey: false }, 'darwin'), true)
    assert.equal(isPrimaryModifier({ metaKey: false, ctrlKey: true, altKey: false }, 'darwin'), true)
    assert.equal(isPrimaryModifier({ metaKey: true, ctrlKey: true, altKey: false }, 'darwin'), false)
    assert.equal(isPrimaryModifier({ metaKey: true, ctrlKey: false, altKey: true }, 'darwin'), false)
    assert.equal(isPrimaryModifier({ metaKey: false, ctrlKey: false, altKey: false }, 'darwin'), false)

    for (const platform of [ 'linux', 'win32' ]) {
        assert.equal(isPrimaryModifier({ ctrlKey: true, metaKey: false, altKey: false }, platform), true)
        assert.equal(isPrimaryModifier({ ctrlKey: false, metaKey: true, altKey: false }, platform), false)
        assert.equal(isPrimaryModifier({ ctrlKey: true, metaKey: true, altKey: false }, platform), false)
        assert.equal(isPrimaryModifier({ ctrlKey: true, metaKey: false, altKey: true }, platform), false)
    }
})

test('dom helpers recognize Back/Select keys, swallow matching keypress/keyup, and format corner feedback', async () => {
    assert.equal(isBackKey({ key: 'Escape' }), true)
    assert.equal(isBackKey({ key: 'Backspace' }), true)
    assert.equal(isBackKey({ key: 'BrowserBack' }), true)
    assert.equal(isBackKey({ keyCode: 32769 }), true)
    assert.equal(isBackKey({ key: 'Enter', keyCode: 13 }), false)
    assert.equal(isBackKey(null), false)

    assert.equal(isSelectKey({ key: 'Enter' }), true)
    assert.equal(isSelectKey({ keyCode: 13 }), true)
    assert.equal(isSelectKey({ keyCode: 32768 }), true)
    assert.equal(isSelectKey({ key: 'Escape', keyCode: 27 }), false)
    assert.equal(isSelectKey(null), false)

    const handlers = new Map()
    const target = {
        addEventListener: (type, fn) => handlers.set(type, fn)
    }
    installSwallowedKeyGuards(target)

    const makeEvent = (props) => ({
        ...props,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true },
        stopImmediatePropagation() { this.stopped = true }
    })

    const downEvt = makeEvent({ key: 'Escape', keyCode: 27 })
    swallowKeyEvent(downEvt)
    assert.equal(downEvt.defaultPrevented, true)
    assert.equal(downEvt.stopped, true)

    const pressEvt = makeEvent({ key: 'Escape', keyCode: 27 })
    handlers.get('keypress')(pressEvt)
    assert.equal(pressEvt.defaultPrevented, true)

    const upEvt = makeEvent({ key: 'Escape', keyCode: 27 })
    handlers.get('keyup')(upEvt)
    assert.equal(upEvt.defaultPrevented, true)

    // Subsequent unrelated keyup passes through after the swallowed keyup is consumed
    const nextUp = makeEvent({ key: 'Escape', keyCode: 27 })
    handlers.get('keyup')(nextUp)
    assert.equal(nextUp.defaultPrevented, false)

    // Stray keyup across view focus switch is absorbed while window is active
    setIgnoreStrayKeyUp(500)
    const strayUp = makeEvent({ key: 'Enter', keyCode: 13 })
    handlers.get('keyup')(strayUp)
    assert.equal(strayUp.defaultPrevented, true)
    setIgnoreStrayKeyUp(0)

    const feedbacks = []
    const mockIpc = {
        invoke: async (ch) => (ch === 'pip-cycle-corner' ? { corner: 'top-left' } : null)
    }
    await cycleCornerWithFeedback(
        mockIpc,
        { moved: 'Moved to {corner}', corners: { 'top-left': 'Top Left' } },
        (msg) => feedbacks.push(msg)
    )
    assert.deepEqual(feedbacks, [ 'Moved to Top Left' ])
})

test('createPipController manages dual-view layout, muting, accelerators, corner cycling, play handoff, volume, focus, and teardown', async () => {
    const h = createControllerHarness()

    // Enter PiP
    const entered = await h.controller.enter()
    assert.equal(entered.active, true)
    assert.equal(entered.rounded, true)
    assert.equal(h.controller.isActive(), true)
    assert.equal(h.createdBrowseViews.length, 1)
    const browseView = h.createdBrowseViews[0]
    assert.equal(browseView.webContents.isAudioMuted(), true)
    assert.deepEqual(h.acceleratorAttached, [ browseView.webContents ])
    assert.ok(browseView.opts.webPreferences.additionalArguments.includes('--vt-browse-view'))
    assert.equal(h.children[0], browseView)
    assert.equal(h.children[1], h.mainView)
    assert.deepEqual(browseView.getBounds(), { x: 0, y: 0, width: 1920, height: 1080 })
    assert.equal(h.mainView.getBorderRadius(), 14)
    assert.deepEqual(h.mainView.getBounds(), computePipBounds(1920, 1080, { corner: 'bottom-right', sizePercent: 30 }))

    // focusActiveView restores browseView while PiP is active
    const browseFocusBefore = browseView.getFocusCount()
    h.controller.focusActiveView()
    assert.equal(browseView.getFocusCount(), browseFocusBefore + 1)

    // Volume action forwards cleanly to mainView
    assert.equal(h.controller.forwardVolumeAction('up'), true)
    assert.equal(h.controller.forwardVolumeAction('invalid'), false)
    assert.ok(h.mainView.sent.some((m) => m.ch === 'pip-volume-action' && m.payload === 'up'))

    // Cycle corner broadcasts pip-state once per view AND refocuses browseView
    const mainPipStateBefore = h.mainView.sent.filter((m) => m.ch === 'pip-state').length
    const browsePipStateBefore = browseView.sent.filter((m) => m.ch === 'pip-state').length
    const browseFocusBeforeCycle = browseView.getFocusCount()
    const moved = h.controller.cycleCorner()
    assert.equal(moved.corner, 'top-right')
    assert.deepEqual(h.mainView.getBounds(), computePipBounds(1920, 1080, { corner: 'top-right', sizePercent: 30 }))
    assert.equal(h.mainView.sent.filter((m) => m.ch === 'pip-state').length - mainPipStateBefore, 1)
    assert.equal(browseView.sent.filter((m) => m.ch === 'pip-state').length - browsePipStateBefore, 1)
    assert.equal(browseView.getFocusCount(), browseFocusBeforeCycle + 1)

    // Play a video picked from browseView -> exits PiP & dispatches command to mainView
    const played = h.controller.playFromBrowse({ watchEndpoint: { videoId: 'xyz98765432' } })
    assert.equal(played, true)
    assert.equal(h.controller.isActive(), false)
    assert.equal(h.children.length, 1)
    assert.equal(h.children[0], h.mainView)
    assert.equal(h.mainView.getBorderRadius(), 0)
    assert.deepEqual(h.mainView.getBounds(), { x: 0, y: 0, width: 1920, height: 1080 })
    assert.ok(h.mainView.sent.some((m) => m.ch === 'pip-play-command' && m.payload.watchEndpoint.videoId === 'xyz98765432'))

    // focusActiveView restores mainView when PiP is inactive
    const mainFocusBefore = h.mainView.getFocusCount()
    h.controller.focusActiveView()
    assert.equal(h.mainView.getFocusCount(), mainFocusBefore + 1)

    // exit({ openSettings: true }) while active exits PiP and asks mainView to open settings
    await h.controller.enter()
    h.controller.exit({ stopPlayback: false, openSettings: true })
    assert.equal(h.controller.isActive(), false)
    assert.ok(h.mainView.sent.some((m) => m.ch === 'pip-open-settings'))

    // Disabling pip_feature immediately exits PiP and destroys browseView
    await h.controller.enter()
    assert.equal(h.controller.isActive(), true)
    const disabledCfg = { ...h.getConfig(), pip_feature: false }
    h.setConfig(disabledCfg)
    h.controller.broadcastConfig(disabledCfg)
    assert.equal(h.controller.isActive(), false)
    assert.equal(browseView.webContents.isDestroyed(), true)

    h.controller.destroy()
})

test('cycleCorner and playFromBrowse guard disabled feature and destroyed controller', () => {
    const disabledHarness = createControllerHarness({
        initialConfig: { pip_feature: false }
    })
    const beforeState = disabledHarness.controller.cycleCorner()
    assert.equal(beforeState.corner, 'bottom-right')
    assert.equal(disabledHarness.configUpdates.length, 0)
    disabledHarness.controller.destroy()

    const destroyedHarness = createControllerHarness()
    destroyedHarness.controller.destroy()
    const afterDestroy = destroyedHarness.controller.cycleCorner()
    assert.equal(afterDestroy.corner, 'bottom-right')
    assert.equal(destroyedHarness.configUpdates.length, 0)
    assert.equal(destroyedHarness.controller.playFromBrowse({ watchEndpoint: { videoId: 'abc12345678' } }), false)
    assert.equal(destroyedHarness.mainView.sent.length, 0)
})

test('registerPipIpc wires all PiP IPC channels and falls back safely when controller is null', async () => {
    const handlers = new Map()
    const mockIpcMain = {
        handle: (ch, fn) => handlers.set(ch, fn)
    }

    let current = null;
    registerPipIpc(mockIpcMain, () => current)

    const expectedChannels = [
        'pip-enter',
        'pip-exit',
        'pip-toggle',
        'pip-cycle-corner',
        'pip-play-from-browse',
        'pip-toggle-playback',
        'pip-volume-action',
        'pip-get-state'
    ]
    for (const ch of expectedChannels) {
        assert.ok(handlers.has(ch), `expected handler for ${ch}`)
    }

    assert.deepEqual(handlers.get('pip-get-state')(), {
        active: false,
        corner: 'bottom-right',
        sizePercent: 30,
        rounded: false
    })

    const h = createControllerHarness()
    current = h.controller;
    const state = await handlers.get('pip-enter')()
    assert.equal(state.active, true)
    assert.equal(handlers.get('pip-get-state')().active, true)
    h.controller.destroy()
})

test('exit(null) and exit(undefined) never throw TypeError', async () => {
    const h = createControllerHarness()
    assert.doesNotThrow(() => h.controller.exit(null))
    assert.doesNotThrow(() => h.controller.exit(undefined))

    await h.controller.enter()
    assert.doesNotThrow(() => h.controller.exit(null))
    assert.equal(h.controller.isActive(), false)
    h.controller.destroy()
})

test('concurrent enter() creates only one browseView', async () => {
    const gate = deferred()
    const h = createControllerHarness({
        loadUrlImpl: (url) => (url === 'about:blank' ? gate.promise : Promise.resolve())
    })

    const p1 = h.controller.enter()
    const p2 = h.controller.enter()
    gate.resolve()

    const [ s1, s2 ] = await Promise.all([ p1, p2 ])
    assert.equal(s1.active, true)
    assert.equal(s2.active, true)
    assert.equal(h.createdBrowseViews.length, 1)
    assert.equal(h.children.length, 2)
    h.controller.destroy()
})

test('destroy() mid-ensureBrowseView() closes newly created browseView and aborts', async () => {
    const gate = deferred()
    const h = createControllerHarness({
        loadUrlImpl: (url) => (url === 'about:blank' ? gate.promise : Promise.resolve())
    })

    const enterPromise = h.controller.enter()
    assert.equal(h.createdBrowseViews.length, 1)
    h.controller.destroy()
    gate.resolve()

    const state = await enterPromise;
    assert.equal(state.active, false)
    assert.equal(h.controller.isActive(), false)
    assert.equal(h.createdBrowseViews[0].webContents.isDestroyed(), true)
    assert.equal(h.children.length, 1)
})

test('render-process-gone mid-ensureBrowseView() closes crashed view and aborts cleanly', async () => {
    const gate = deferred()
    let blockFirstUa = true;
    const h = createControllerHarness({
        applyUaImpl: () => {
            if (blockFirstUa) {
                blockFirstUa = false;
                return gate.promise;
            }
            return Promise.resolve();
        }
    })

    const enterPromise = h.controller.enter()
    await Promise.resolve()
    assert.equal(h.createdBrowseViews.length, 1)

    // Crash happens before browseView is assigned or attached
    h.createdBrowseViews[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    gate.resolve()

    const aborted = await enterPromise;
    assert.equal(aborted.active, false)
    assert.equal(h.controller.isActive(), false)
    assert.equal(h.createdBrowseViews[0].webContents.isDestroyed(), true)
    assert.equal(h.children.length, 1)

    // Subsequent enter() creates a fresh healthy view
    const entered = await h.controller.enter()
    assert.equal(entered.active, true)
    assert.equal(h.createdBrowseViews.length, 2)
    assert.equal(h.createdBrowseViews[1].webContents.isDestroyed(), false)
    h.controller.destroy()
})

test('exit() mid-ensureBrowseView() cancels enter, closes newly created view, and allows future enter()', async () => {
    const gate = deferred()
    let blockFirstBlank = true;
    const h = createControllerHarness({
        loadUrlImpl: (url) => {
            if (url === 'about:blank' && blockFirstBlank) {
                blockFirstBlank = false;
                return gate.promise;
            }
            return Promise.resolve();
        }
    })

    const enterPromise = h.controller.enter()
    assert.equal(h.createdBrowseViews.length, 1)
    h.controller.exit()
    gate.resolve()

    const aborted = await enterPromise;
    assert.equal(aborted.active, false)
    assert.equal(h.controller.isActive(), false)
    assert.equal(h.createdBrowseViews[0].webContents.isDestroyed(), true)
    assert.equal(h.children.length, 1)

    const entered = await h.controller.enter()
    assert.equal(entered.active, true)
    assert.equal(h.createdBrowseViews.length, 2)
    assert.equal(h.createdBrowseViews[1].webContents.isDestroyed(), false)
    h.controller.destroy()
})

test('pip_feature disabled mid-ensureBrowseView() closes newly created view and aborts', async () => {
    const gate = deferred()
    const h = createControllerHarness({
        applyUaImpl: () => gate.promise
    })

    const enterPromise = h.controller.enter()
    await Promise.resolve()
    assert.equal(h.createdBrowseViews.length, 1)

    const disabledCfg = { ...h.getConfig(), pip_feature: false }
    h.setConfig(disabledCfg)
    h.controller.broadcastConfig(disabledCfg)
    gate.resolve()

    const state = await enterPromise;
    assert.equal(state.active, false)
    assert.equal(h.controller.isActive(), false)
    assert.equal(h.createdBrowseViews[0].webContents.isDestroyed(), true)
    assert.equal(h.children.length, 1)
    h.controller.destroy()
})

test('browseView crash (render-process-gone) and destroyed recovery restores mainView cleanly', async () => {
    const h = createControllerHarness()

    await h.controller.enter()
    assert.equal(h.controller.isActive(), true)
    const firstView = h.createdBrowseViews[0]

    firstView.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    assert.equal(h.controller.isActive(), false)
    assert.equal(firstView.webContents.isDestroyed(), true)
    assert.equal(h.children.length, 1)
    assert.equal(h.mainView.getBorderRadius(), 0)
    assert.deepEqual(h.mainView.getBounds(), { x: 0, y: 0, width: 1920, height: 1080 })

    const reentered = await h.controller.enter()
    assert.equal(reentered.active, true)
    assert.equal(h.createdBrowseViews.length, 2)
    const secondView = h.createdBrowseViews[1]

    secondView.webContents.close()
    assert.equal(h.controller.isActive(), false)
    assert.equal(h.children.length, 1)
    h.controller.destroy()
})

test('idle teardown timer destroys browseView after exit and cancels if re-entered', async () => {
    const h = createControllerHarness({ idleTeardownMs: 40 })

    await h.controller.enter()
    const firstView = h.createdBrowseViews[0]
    h.controller.exit()
    assert.equal(firstView.webContents.isDestroyed(), false)

    await new Promise((r) => setTimeout(r, 15))
    await h.controller.enter()
    assert.equal(h.createdBrowseViews.length, 1)
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(firstView.webContents.isDestroyed(), false)

    h.controller.exit()
    await new Promise((r) => setTimeout(r, 70))
    assert.equal(firstView.webContents.isDestroyed(), true)
    h.controller.destroy()
})

test('low_memory_mode destroys browseView immediately on exit() and on config toggle while idle', async () => {
    const h = createControllerHarness({
        initialConfig: { low_memory_mode: true },
        idleTeardownMs: 60000
    })

    await h.controller.enter()
    const firstView = h.createdBrowseViews[0]
    h.controller.exit()
    assert.equal(firstView.webContents.isDestroyed(), true)

    const normalCfg = { ...h.getConfig(), low_memory_mode: false }
    h.setConfig(normalCfg)
    h.controller.broadcastConfig(normalCfg)

    await h.controller.enter()
    const secondView = h.createdBrowseViews[1]
    h.controller.exit()
    assert.equal(secondView.webContents.isDestroyed(), false)

    const lowMemCfg = { ...h.getConfig(), low_memory_mode: true }
    h.setConfig(lowMemCfg)
    h.controller.broadcastConfig(lowMemCfg)
    assert.equal(secondView.webContents.isDestroyed(), true)

    h.controller.destroy()
})

test('rounded state is false when WebContentsView lacks setBorderRadius', async () => {
    const h = createControllerHarness({
        mainViewOptions: { withBorderRadius: false }
    })

    const state = await h.controller.enter()
    assert.equal(state.active, true)
    assert.equal(state.rounded, false)
    h.controller.destroy()
})

test('browseView loadURL rejection is caught without unhandled rejection', async () => {
    const h = createControllerHarness({
        loadUrlImpl: (url) => (url === 'about:blank' ? Promise.resolve() : Promise.reject(new Error('ERR_ABORTED')))
    })

    const state = await h.controller.enter()
    assert.equal(state.active, true)
    await new Promise((r) => setTimeout(r, 10))
    h.controller.destroy()
})
