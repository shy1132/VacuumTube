var events = require('shims/events');
var launchData = require('shims/launch-data');
var configManager = require('shims/config');
var config = configManager.get();
var tabs = require('../../util/tabs');
function getDefaultTabLink() {
    let disabledTabs = new Set(config.disabled_tabs || []);
    let availableTabs = tabs.ids.filter(t => !disabledTabs.has(t));
    let defaultTab = availableTabs.includes('home') ? 'home' : availableTabs.find(t => tabs.browseIds[t]) || 'home';
    let browseId = tabs.browseIds[defaultTab];
    return browseId ? `https://www.youtube.com/tv?c=${browseId}` : null;
}
function getMaxResolution() {
    let resolutions = ['256x144', '426x240', '640x360', '854x480', '1280x720', '1920x1080', '2560x1440', '3840x2160', '7680x4320'];
    let screenWidth = Math.max(window.screen.width, window.screen.height);
    let screenHeight = Math.min(window.screen.width, window.screen.height);
    for (let i = 0; i < resolutions.length; i++) {
        let [width, height] = resolutions[i].split('x').map(Number);
        if (screenWidth <= width && screenHeight <= height) return resolutions[i];
    }
    return `${window.screen.width}x${window.screen.height}`;
}
function smallWindowSize(cap) {
    const { width, height } = require('shims/layout').windowSize();
    if (launchData.hardwareH264 && width >= 1280 && height >= 720) return cap;
    const shown = Math.min(width, (height * 16) / 9) / 1.1;
    const [capWidth, capHeight] = cap.split('x').map(Number);
    for (const tier of ['640x360', '854x480', '1280x720', '1920x1080', '2560x1440', '3840x2160']) {
        const [w, h] = tier.split('x').map(Number);
        if (w > capWidth || h > capHeight) break;
        if (w >= shown) return tier;
    }
    return cap;
}
function createOnDeepLink() {
    let listeners = [];
    let pending = [];
    events.on('deeplink', (event, deeplink) => {
        if (listeners.length === 0) {
            pending.push(deeplink);
            return;
        }
        for (let listener of listeners) {
            try {
                listener(deeplink);
            } catch (err) {
                console.error('[h5vcc] Deeplink listener failed', err);
            }
        }
    });
    return {
        addListener: listener => {
            listeners.push(listener);
            while (pending.length > 0) {
                try {
                    listener(pending.shift());
                } catch (err) {
                    console.error('[h5vcc] Deeplink listener failed', err);
                }
            }
        }
    };
}
module.exports = () => {
    const maxResolution = getMaxResolution();
    window.h5vcc = {
        runtime: {
            initialDeepLink: launchData.deeplink || getDefaultTabLink(),
            onDeepLink: createOnDeepLink()
        },
        system: {
            getVideoContainerSizeOverride: () => {
                let cap = config.unlock_resolution ? '7680x4320' : maxResolution;
                if (config.legacy_max_720p) cap = '1280x720';
                return smallWindowSize(cap);
            }
        }
    };
};
