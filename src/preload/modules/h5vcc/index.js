const { ipcRenderer } = require('electron')
const http = require('./dial/http')
const DialServer = require('./dial/server')
const discover = require('./dial/discover')
const tabs = require('../../util/tabs')
const configManager = require('../../config')
const config = configManager.get()

function getDefaultTabLink() {
    let existingTabs = tabs.ids;
    let disabledTabs = new Set(config.disabled_tabs)
    let availableTabs = existingTabs.filter(t => !disabledTabs.has(t))

    let defaultTab = availableTabs.includes('home') ? 'home' : availableTabs.find(t => tabs.browseIds[t])
    if (!defaultTab) {
        defaultTab = 'home'
    }

    let browseId = tabs.browseIds[defaultTab]
    return browseId ? `https://www.youtube.com/tv?c=${browseId}` : null;
}

function getMaxResolution() {
    let resolutions = [ '256x144', '426x240', '640x360', '854x480', '1280x720', '1920x1080', '2560x1440', '3840x2160', '7680x4320' ]
    let screenWidth = Math.max(window.screen.width, window.screen.height)
    let screenHeight = Math.min(window.screen.width, window.screen.height)

    for (let i = 0; i < resolutions.length; i++) {
        let [ width, height ] = resolutions[i].split('x').map(Number)
        if (screenWidth <= width && screenHeight <= height) return resolutions[i];
    }

    return `${window.screen.width}x${window.screen.height}`;
}

async function waitForDeviceId() {
    let start = Date.now()
    while ((Date.now() - start) < 10000) {
        try {
            let json = localStorage.getItem('yt.leanback.default::mdx-device-id')
            let id = JSON.parse(json)?.data;
            if (id && typeof id === 'string') return;
        } catch {}

        await new Promise((resolve) => setTimeout(resolve, 50))
    }

    console.warn('[h5vcc] DIAL: Device ID not available after waiting, using fallback UUID')
}

async function startDial() {
    if (!config.device_discoverability) return;

    try {
        await waitForDeviceId()
        await http.listen(config.device_discoverability_port, config.device_discoverability_local_only)
        discover.start()

        console.log('[h5vcc] DIAL: Server started')
    } catch (err) {
        console.error('[h5vcc] DIAL: Failed to start server', err)
    }
}

function createOnDeepLink() {
    let listeners = []
    let pending = [] //deeplinks that arrived before leanback called addListener

    function callListener(listener, deeplink) {
        try {
            listener(deeplink)
        } catch (err) {
            console.error('[h5vcc] Deeplink listener failed', err)
        }
    }

    ipcRenderer.on('deeplink', (event, deeplink) => {
        if (listeners.length === 0) {
            pending.push(deeplink)
            return;
        }

        for (let listener of listeners) {
            callListener(listener, deeplink)
        }
    })

    return {
        addListener: (listener) => {
            listeners.push(listener)
            while (pending.length > 0) {
                callListener(listener, pending.shift())
            }
        }
    };
}

module.exports = () => {
    const maxResolution = getMaxResolution()

    window.h5vcc = {
        dial: { DialServer },
        runtime: {
            initialDeepLink: ipcRenderer.sendSync('get-deeplink') ?? getDefaultTabLink(),
            onDeepLink: createOnDeepLink()
        },
        system: {
            getVideoContainerSizeOverride: () => { //unlock high res
                return config.unlock_resolution ? '7680x4320' : maxResolution;
            },
            userOnExitStrategy: 0,
            exit: () => window.close()
        }
    }

    startDial()
}