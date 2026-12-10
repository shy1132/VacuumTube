//initialization
const electron = require('electron')
const path = require('path')
const fs = require('fs')
const { parseArgs } = require('util')
const stringArgv = require('string-argv')
const package = require('../package.json')

const { appId } = require('./constants.js')

const commandLineOptions = {
    version: { type: 'boolean', short: 'v' },
    fullscreen: { type: 'boolean' },
    'no-window-decorations': { type: 'boolean' },
    'enable-devtools': { type: 'boolean' },
    'debug-gpu': { type: 'boolean' },
    width: { type: 'string' },
    height: { type: 'string' },
    portable: { type: 'string', short: 'p', optionalValue: true }, //the path is optional
    deeplink: { type: 'string' } //always takes the next argument, unlike a positional url
}

const argv = parseCommandLine(process.argv.slice(process.defaultApp ? 2 : 1))

electron.app.setName('VacuumTube')

let userData = electron.app.getPath('userData')

let portablePath = portable()
if (portablePath) {
    electron.app.setPath('userData', portablePath)
    userData = electron.app.getPath('userData')
}

const sessionData = path.join(userData, 'sessionData')
electron.app.setPath('sessionData', sessionData)

const configManager = require('./config.js')
const permissions = require('./permissions.js')
const updater = require('./updater.js')
const userstyles = require('./userstyles.js')
const ua = require('./ua.js')
const pip = require('./pip')

//code
const youtubeUrl = 'https://www.youtube.com/tv'
const runningOnSteam = process.env.SteamOS === '1' && process.env.SteamGamepadUI === '1'

let win;
let mainView = null;
let pipController = null;
let config;
let windowDeeplink = null;

function broadcastConfigUpdate(nextConfig) {
    if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send('config-update', nextConfig)
    }
    pipController?.broadcastConfig(nextConfig)
}

function attachStandardAccelerators(webContents) {
    if (!webContents || webContents.isDestroyed()) return;

    // Restore standard DevTools and Reload accelerators on BaseWindow (Electron #45386)
    webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown' || input.isAutoRepeat || webContents.isDestroyed()) return;

        const isMac = process.platform === 'darwin'
        const key = (input.key || '').toLowerCase()
        const isLatinLetter = /^[a-z]$/.test(key)
        const isKeyI = key === 'i' || (!isLatinLetter && input.code === 'KeyI')
        const isKeyR = key === 'r' || (!isLatinLetter && input.code === 'KeyR')

        const toggleDevTools = (
            (input.control && input.shift && !input.alt && !input.meta && isKeyI) ||
            (isMac && input.meta && input.alt && !input.control && !input.shift && isKeyI)
        )
        if (toggleDevTools) {
            event.preventDefault()
            webContents.toggleDevTools()
            return;
        }

        const primary = isMac ? (input.meta && !input.control) : (input.control && !input.meta)
        if (primary && !input.alt && isKeyR) {
            event.preventDefault()
            if (input.shift) {
                webContents.reloadIgnoringCache()
            } else {
                webContents.reload()
            }
        }
    })
}

async function main() {
    if (argv['version']) {
        process.stdout.write(`VacuumTube ${package.version}\n`, () => { //console.log then process.exit isn't safe since console.log is async, so that's why it's done with process.stdout instead
            process.exit(0)
        })

        return;
    }

    windowDeeplink = getDeeplink()

    if (!electron.app.requestSingleInstanceLock({ deeplink: windowDeeplink })) {
        electron.app.quit()
        return;
    }

    electron.app.on('second-instance', (event, commandLine, workingDirectory, additionalData) => {
        if (!win) { //on macos the app keeps running with no window after it's closed, so open one (with the new deeplink)
            windowDeeplink = additionalData?.deeplink ?? null;
            createWindow().catch((err) => console.error('Failed to create window', err))
            return;
        }

        if (win.isMinimized()) win.restore()
        win.focus()

        if (additionalData?.deeplink && win.webContents && !win.webContents.isDestroyed()) {
            pipController?.exit({ stopPlayback: false })
            win.webContents.send('deeplink', additionalData.deeplink)
        }
    })

    if (runningOnSteam) {
        electron.app.commandLine.appendSwitch('--no-sandbox') //won't run without this in game mode for me
    }

    config = configManager.init({
        fullscreen: !!runningOnSteam //if running on steam in game mode, override fullscreen to be on by default (note that this was broken from 1.3.0 until 1.3.6 due to config bug)
    })

    const flagsPath = path.join(userData, 'flags.txt')
    if (fs.existsSync(flagsPath)) {
        let extraFlags = fs.readFileSync(flagsPath, 'utf-8').trim()

        let { switches, positionals } = parseSwitches(stringArgv.parseArgsStringToArgv(extraFlags))

        for (let { name, value } of switches) {
            if (value === undefined) {
                electron.app.commandLine.appendSwitch(name)
            } else {
                electron.app.commandLine.appendSwitch(name, value)
            }
        }

        if (positionals.length > 0) {
            console.warn('[flags.txt] Ignoring positional values:', positionals)
        }
    }

    let enabledFeatures = electron.app.commandLine.getSwitchValue('enable-features').split(',')
    let disabledFeatures = electron.app.commandLine.getSwitchValue('disable-features').split(',')

    if (process.platform === 'linux' && !config.wayland_hdr) {
        disabledFeatures.push('WaylandWpColorManagerV1') //colors on wayland are super washed out in newer chromium versions for some reason, but this seems to fix it
    }

    if (!config.hardware_decoding) {
        electron.app.disableHardwareAcceleration()
    } else {
        enabledFeatures.push('AcceleratedVideoEncoder')
        enabledFeatures.push('AcceleratedVideoDecoder')

        if (process.platform === 'linux') {
            enabledFeatures.push('AcceleratedVideoDecodeLinuxGL')
            enabledFeatures.push('AcceleratedVideoDecodeLinuxZeroCopyGL')
        }
    }

    enabledFeatures = [ ...new Set(enabledFeatures.filter(f => f)) ]
    disabledFeatures = [ ...new Set(disabledFeatures.filter(f => f && !enabledFeatures.includes(f))) ]

    if (enabledFeatures.length > 0) {
        electron.app.commandLine.appendSwitch('enable-features', enabledFeatures.join(','))
    }

    if (disabledFeatures.length > 0) {
        electron.app.commandLine.appendSwitch('disable-features', disabledFeatures.join(','))
    }

    electron.app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') electron.app.quit()
    })

    electron.app.on('before-quit', () => {
        configManager.save()
    })

    electron.app.userAgentFallback = ua.userAgent; //default for anything not covered below (e.g. workers)

    await permissions.resetAfterUpdate({ appId, userData })

    await electron.app.whenReady()

    permissions.setup({ appId })

    //general request modification
    electron.session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
        let url = new URL(details.url)
        if (url.host === 'csp.withgoogle.com') return callback({ cancel: true }); //electron refuses to modify or remove the Report-To header, so i just block csp by domain. they have specific csp endpoints for the cobalt engine, and i don't wanna mess with those analytics

        callback({ cancel: false })
    })

    //general response modification
    electron.session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        let url = new URL(details.url)
        if (url.host !== 'www.youtube.com') return callback({ cancel: false });

        delete details.responseHeaders['content-security-policy-report-only'];

        // CSP override for userstyles and sponsorblock/dearrow support, and other minor fixes (like allowing data urls since they're used)
        if (details.responseHeaders['content-security-policy']) {
            for (let i = 0; i < details.responseHeaders['content-security-policy'].length; i++) {
                let header = details.responseHeaders['content-security-policy'][i]

                //allow eval (it's used by youtube for bot checks)
                let trustedTypesPattern = /require-trusted-types-for\s+'script'/
                let trustedTypesMatch = header.match(trustedTypesPattern)
                if (trustedTypesMatch) {
                    header = header.replace(/require-trusted-types-for\s+'script';?\s*/g, '')
                }

                // Allow unsafe-inline, data URLs, and external stylesheets for userstyles
                // Remove nonces since unsafe-inline is ignored when nonces are present
                // this has to be done even if userstyles are disabled, since they can be enabled live
                let styleSrcPattern = /style-src\s([^;]*)/
                let styleSrcMatch = header.match(styleSrcPattern)
                if (styleSrcMatch) {
                    let existing = styleSrcMatch[1]
                    // Remove all nonce values and add unsafe-inline, data URLs, and wildcard for @import
                    let withoutNonces = existing.replace(/'nonce-[^']*'/g, '').trim()
                    let updated = `style-src ${withoutNonces} 'unsafe-inline' data: *`
                    header = header.replace(styleSrcPattern, updated)
                }

                // Allow external fonts
                // also has to be done even if userstyles are disabled
                let fontSrcPattern = /font-src\s([^;]*)/
                let fontSrcMatch = header.match(fontSrcPattern)
                if (fontSrcMatch) {
                    let existing = fontSrcMatch[1]
                    let updated = `font-src ${existing} * data:`
                    header = header.replace(fontSrcPattern, updated)
                }

                //sponsorblock and return youtube dislike
                let connectPattern = /connect-src\s([^;]*)/
                let connectMatch = header.match(connectPattern)
                if (connectMatch) {
                    let existing = connectMatch[1]
                    let additions = 'sponsor.ajay.app returnyoutubedislikeapi.com data:'
                    let updated = `connect-src ${existing} ${additions}`
                    header = header.replace(connectPattern, updated)
                }

                //dearrow
                let imgPattern = /img-src\s([^;]*)/
                let imgMatch = header.match(imgPattern)
                if (imgMatch) {
                    let existing = imgMatch[1]
                    let additions = 'dearrow-thumb.ajay.app data:'
                    let updated = `img-src ${existing} ${additions}`
                    header = header.replace(imgPattern, updated)
                }

                details.responseHeaders['content-security-policy'][i] = header;
            }
        }

        callback({
            responseHeaders: details.responseHeaders
        })
    })

    electron.session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
        ua.applyToRequestHeaders(new URL(details.url), details.requestHeaders)

        callback({
            requestHeaders: details.requestHeaders
        })
    })

    //config management on the web side
    electron.ipcMain.on('get-config', (event) => {
        event.returnValue = config;
    })

    electron.ipcMain.on('set-config', (event, newConfig) => {
        configManager.update(newConfig)
        config = configManager.get()

        broadcastConfigUpdate(config)

        if ('auto_update' in newConfig) {
            updater.onPreferenceChanged()
        }

        event.returnValue = config;
    })

    //etc helpers
    electron.ipcMain.handle('is-focused', () => {
        if (win) {
            return win.isFocused();
        } else {
            return false;
        }
    })

    electron.ipcMain.handle('is-steam', () => {
        return runningOnSteam;
    })

    electron.ipcMain.handle('reload', (event) => {
        if (event?.sender && !event.sender.isDestroyed()) {
            event.sender.reload()
        } else if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
            win.webContents.reload()
        }
    })

    pip.registerPipIpc(electron.ipcMain, () => pipController)

    electron.ipcMain.handle('set-fullscreen', (e, value) => {
        if (win) {
            win.setFullScreen(value)
        }
    })

    electron.ipcMain.handle('set-on-top', (e, value) => {
        if (win) {
            win.setAlwaysOnTop(value)
        }
    })

    electron.ipcMain.handle('get-deeplink', (event) => {
        if (!mainView || event.sender !== mainView.webContents) return null;
        return windowDeeplink;
    })

    electron.ipcMain.handle('relaunch-app', () => {
        electron.app.relaunch()
        electron.app.quit()
    })

    userstyles.setup({ userData, getWindow: () => win })

    await createWindow()

    updater.setup({
        electron,
        autoUpdater: require('electron-updater').autoUpdater,
        getWindow: () => win,
        isAutoUpdateEnabled: () => configManager.get().auto_update !== false
    })

    userstyles.startWatcher()

    electron.app.on('activate', () => {
        if (electron.BaseWindow.getAllWindows().length === 0) {
            windowDeeplink = null; //reopening from the dock shouldn't open the launch url again
            createWindow()
        }
    })
}

async function createWindow() {
    let forcedFullscreen = argv['fullscreen'] || runningOnSteam;
    let fullscreen = forcedFullscreen || config.fullscreen || false;
    let noWindowDecs = argv['no-window-decorations'] || config.no_window_decorations || false;
    let enableDevtools = !!argv['enable-devtools']

    let width = 1200;
    let height = 675;

    if (argv['width'] !== undefined) {
        const parsed = Number(argv['width'])
        if (typeof argv['width'] === 'boolean' || !Number.isFinite(parsed) || parsed < 1) throw new Error(`invalid width: ${argv['width']}`);

        width = Math.floor(parsed)
    }

    if (argv['height'] !== undefined) {
        const parsed = Number(argv['height'])
        if (typeof argv['height'] === 'boolean' || !Number.isFinite(parsed) || parsed < 1) throw new Error(`invalid height: ${argv['height']}`);

        height = Math.floor(parsed)
    }

    const webPreferences = {
        nodeIntegration: false,
        contextIsolation: false,
        sandbox: false, //allows me to use node apis in preload, but doesn't allow youtube to do so (solely need node apis for requiring the modules)
        nodeIntegrationInSubFrames: true, //since nodeIntegration is already false, it doesn't actually enable nodeIntegration in frames, but it does enable the preload script in frames which is needed for some weird edgecases where youtube may place the entirety of leanback in a frame
        preload: path.join(__dirname, 'preload/index.js'),
        spellcheck: false //no use for this here, downloads a file in background on linux (hunspell)
    }

    const currentWin = new electron.BaseWindow({
        width,
        height,
        backgroundColor: '#282828',
        show: false,
        fullscreen, //this sometimes doesn't work for people, so it's repeated below
        fullscreenable: true, //explicitly enable fullscreen functionality on macOS
        titleBarStyle: noWindowDecs ? 'hidden' : 'default',
        frame: noWindowDecs ? false : true,
        icon: path.join(__dirname, '../assets/icon.png'),
        title: 'VacuumTube'
    })

    const currentView = new electron.WebContentsView({ webPreferences })
    currentView.setBackgroundColor('#282828')
    currentWin.contentView.addChildView(currentView)

    win = currentWin;
    mainView = currentView;

    // Keep BrowserWindow-style accessors on win so userstyles/updater/helpers work seamlessly
    Object.defineProperty(currentWin, 'webContents', {
        get: () => currentView.webContents,
        configurable: true
    })
    currentWin.loadURL = (...args) => currentView.webContents.loadURL(...args)

    attachStandardAccelerators(currentView.webContents)

    const currentPip = pip.createPipController({
        electron,
        win: currentWin,
        mainView: currentView,
        getConfig: () => config,
        updateConfig: (partial) => {
            configManager.update(partial)
            config = configManager.get()
            broadcastConfigUpdate(config)
        },
        ua,
        youtubeUrl,
        webPreferences,
        attachAccelerators: attachStandardAccelerators
    })
    pipController = currentPip;

    const updateLayout = () => currentPip.updateLayout()

    currentWin.on('resize', updateLayout)
    currentWin.on('maximize', updateLayout)
    currentWin.on('unmaximize', updateLayout)
    currentWin.on('restore', updateLayout)

    //remember fullscreen preference
    let hasEnteredFullscreen = false;
    currentWin.on('enter-full-screen', () => {
        hasEnteredFullscreen = true;
        updateLayout()
        if (forcedFullscreen || config.fullscreen === true) return;

        configManager.update({ fullscreen: true })
        config = configManager.get()
        broadcastConfigUpdate(config)
    })

    currentWin.on('leave-full-screen', () => {
        hasEnteredFullscreen = true;
        updateLayout()
        if (forcedFullscreen || config.fullscreen === false) return;

        configManager.update({ fullscreen: false })
        config = configManager.get()
        broadcastConfigUpdate(config)
    })

    const closeWindowFromView = () => {
        if (!currentWin.isDestroyed()) {
            currentWin.close()
        }
    }
    currentView.webContents.on('destroyed', closeWindowFromView)

    currentWin.on('closed', () => {
        currentPip.destroy()
        if (pipController === currentPip) pipController = null;
        if (!currentView.webContents.isDestroyed()) {
            try {
                currentView.webContents.close()
            } catch {}
        }
        if (mainView === currentView) mainView = null;
        if (win === currentWin) win = null;
    })

    //for the controller support and pause-on-blur to know whether or not the window itself is in focus
    currentWin.addListener('focus', () => {
        currentPip.notifyWindowFocus(true)
        currentPip.focusActiveView()
    })

    currentWin.addListener('blur', () => {
        currentPip.notifyWindowFocus(false)
    })

    //keep window title as VacuumTube
    currentView.webContents.on('page-title-updated', (e) => {
        e.preventDefault()
    })

    updateLayout()

    // Ensure the *content* area (excluding OS window borders) stays 16:9 on all platforms.
    const [ outerW, outerH ] = currentWin.getSize()
    const [ innerW, innerH ] = currentWin.getContentSize()
    const extraWidth = outerW - innerW;
    const extraHeight = outerH - innerH;

    const TARGET_RATIO = 16 / 9;
    const isWindows = process.platform === 'win32'

    if (isWindows) {
        // Custom resize handling for Windows where OS chrome breaks outer-ratio locking.
        // To keep this implementation simple, we'll prevent the user from resizing
        // the window on the wide side. It will automatically adjust the height.
        currentWin.on('will-resize', (event, newBounds) => {
            event.preventDefault()

            const contentW = newBounds.width - extraWidth;
            const adjustedContentH = Math.round(contentW / TARGET_RATIO)

            currentWin.setBounds({
                width: newBounds.width,
                height: adjustedContentH + extraHeight
            })
        })

        currentWin.setBounds({
            width: outerW,
            height: Math.round((outerW - extraWidth) / TARGET_RATIO) + extraHeight
        })
    } else {
        // Built-in electron aspect ratio lock works fine elsewhere.
        currentWin.setAspectRatio(TARGET_RATIO)
    }

    currentWin.setMenuBarVisibility(false)
    currentWin.setAutoHideMenuBar(false)

    const reapplyFullscreenIfNeeded = () => {
        if (fullscreen && !hasEnteredFullscreen && !currentWin.isDestroyed() && !currentWin.isFullScreen()) {
            currentWin.setFullScreen(true)
            updateLayout()
        }
    }

    const showWindow = () => {
        if (currentWin.isDestroyed()) return;
        currentWin.setFullScreen(fullscreen)
        currentWin.setAlwaysOnTop(config.keep_on_top)
        currentWin.show()
        updateLayout()
    }

    if (fullscreen) {
        // Some Linux WMs ignore fullscreen requests made before the window is mapped
        currentWin.once('show', reapplyFullscreenIfNeeded)
    }

    if (argv['debug-gpu']) {
        console.log('Loading chrome://gpu')
        await currentWin.loadURL('chrome://gpu')
        showWindow()
        return;
    }

    await currentWin.loadURL('about:blank') //the metadata override can only be applied once there's a page
    if (currentWin.isDestroyed() || currentView.webContents.isDestroyed()) return;

    showWindow()

    if (enableDevtools) {
        console.log('Launching with developer tools enabled')
        currentView.webContents.toggleDevTools()
    }

    await ua.applyToWebContents(currentView.webContents)
    if (currentWin.isDestroyed() || currentView.webContents.isDestroyed()) return;

    if (fullscreen) {
        currentView.webContents.once('did-finish-load', reapplyFullscreenIfNeeded)
    }

    console.log(`Loading ${youtubeUrl}`)
    Promise.resolve(currentWin.loadURL(youtubeUrl, { userAgent: ua.userAgent })).catch((err) => {
        if (!currentWin.isDestroyed()) {
            console.error(`Failed to load ${youtubeUrl}`, err)
        }
    })

    currentView.webContents.once('dom-ready', () => {
        if (currentWin.isDestroyed()) return;
        updateLayout()
        if (!enableDevtools) {
            currentPip.focusActiveView()
        }
    })
}

function parseCommandLine(args) {
    //util.parseArgs doesn't support options with an optional value, it always takes the next argument
    //so when one of those isn't followed by a value, it's given an empty one explicitly (e.g. --portable --fullscreen -> --portable= --fullscreen)
    let optionalValueFlags = new Map()
    for (let [ name, option ] of Object.entries(commandLineOptions)) {
        if (!option.optionalValue) continue;

        optionalValueFlags.set(`--${name}`, name)
        if (option.short) optionalValueFlags.set(`-${option.short}`, name)
    }

    args = args.map((arg, i) => {
        let next = args[i + 1]
        if (optionalValueFlags.has(arg) && (next === undefined || next.startsWith('-'))) {
            return `--${optionalValueFlags.get(arg)}=`;
        }

        return arg;
    })

    let { values, positionals } = parseSwitches(args, commandLineOptions)

    return { ...values, _: positionals };
}

function parseSwitches(args, options = {}) {
    let { values, tokens } = parseArgs({ args, options, strict: false, allowPositionals: true, tokens: true })

    let switches = []
    let positionals = []

    for (let i = 0; i < tokens.length; i++) {
        let token = tokens[i]

        if (token.kind === 'positional') {
            positionals.push(token.value)
        } else if (token.kind === 'option') {
            let value = token.value
            let next = tokens[i + 1]

            if (!(token.name in options) && value === undefined && next?.kind === 'positional') {
                value = next.value;
                values[token.name] = value;
                i++
            }

            switches.push({ name: token.name, value })
        }
    }

    return { values, switches, positionals };
}

function getDeeplink() {
    let deeplink = argv['deeplink'] || argv._[argv._.length - 1]
    if (!deeplink) return null;

    return normalizeDeeplink(String(deeplink));
}

function normalizeDeeplink(deeplink) {
    let url;
    try {
        url = new URL(/^[a-z]+:\/\//i.test(deeplink) ? deeplink : `https://${deeplink}`) //scheme is optional
    } catch {
        return deeplink;
    }

    if (url.hostname !== 'youtu.be' && url.hostname !== 'www.youtu.be') return deeplink;

    let videoId = url.pathname.split('/')[1]
    if (!videoId) return deeplink;

    let watchUrl = new URL('https://www.youtube.com/watch')
    watchUrl.searchParams.set('v', videoId)

    for (let [ key, value ] of url.searchParams) {
        if (key === 'v') continue;
        watchUrl.searchParams.append(key, value)
    }

    return watchUrl.toString();
}

function portable() {
    try {
        let exeDir;
        if (process.platform === 'linux' && process.env.APPIMAGE) {
            exeDir = path.dirname(process.env.APPIMAGE)
        } else {
            exeDir = path.dirname(electron.app.getPath('exe'))
        }

        let portablePath = null;
        if (fs.existsSync(path.join(exeDir, './portable.txt'))) {
            let str = fs.readFileSync(path.join(exeDir, './portable.txt'), 'utf-8')
            if (str && str.trim().length !== 0) {
                portablePath = path.resolve(exeDir, str.trim()) //relative to the executable
            } else {
                portablePath = path.join(exeDir, 'data')
            }
        } else if (argv['portable'] === '') { //arg specified, but not set to any particular path
            portablePath = path.join(exeDir, 'data')
        } else if (argv['portable']) { //portable arg set to particular path (relative to where it was launched from)
            portablePath = path.resolve(argv['portable'])
        }

        return portablePath;
    } catch (err) {
        console.error('Failed to detect portable mode, assuming non-portable', err)
        return null;
    }
}

main().catch((err) => {
    //without this, the process would stay running with no window

    console.error('Failed to start', err)
    electron.dialog.showErrorBox('VacuumTube failed to start', err?.stack || String(err)) //i don't like doing this but it's a rare case and it's not worth risking another failure by launching a pretty window for it
    electron.app.exit(1)
})
