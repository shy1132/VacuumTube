//like the one in src/preload, without the DIAL server, and with the screen's size in real pixels
const { ipcRenderer } = require('electron');
const original = require('original/modules/h5vcc');
const launchData = require('shims/launch-data');
const config = require('shims/config').get();

module.exports = () => {
    const sendSync = ipcRenderer.sendSync;
    ipcRenderer.sendSync = channel => (channel === 'get-deeplink' ? launchData.deeplink : sendSync(channel));
    original();
    delete window.h5vcc.dial;
    window.h5vcc.system.getVideoContainerSizeOverride = () => {
        const height = Math.min(screen.width, screen.height) * devicePixelRatio;
        const tier = config.unlock_resolution ? 4320 : [720, 1080, 1440, 2160, 4320].find(tier => height <= tier * 1.12) || 4320; //16:10 screens are a little taller
        return `${Math.round((tier * 16) / 9)}x${tier}`;
    };
};
