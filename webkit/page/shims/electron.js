var bridge = require('shims/bridge-client');
var events = require('shims/events');
var launchData = require('shims/launch-data');
var PROJECT_URL = 'https://github.com/shy1132/VacuumTube';
var RELEASES_URL = 'https://github.com/shy1132/VacuumTube/releases';
var native = true;
function openExternal(url) {
    if (native) bridge.send('open-external', String(url));
    else window.open(url, '_blank', 'noopener');
    return Promise.resolve();
}
function reload() {
    if (native) bridge.send('reload');
    else location.reload();
}
function aboutInfo() {
    return {
        status: 'unsupported',
        //updates come from rebuilding the legacy port, not from upstream's updater
        currentVersion: __VERSION__,
        latestVersion: '',
        platform: 'darwin',
        arch: 'x64',
        installationType: 'application',
        canAutoUpdate: false,
        progress: null
    };
}
async function microphoneStatus() {
    try {
        const result = await navigator.permissions.query({ name: 'microphone' });
        if (result.state === 'granted') return 'granted';
        if (result.state === 'denied') return 'denied';
        return 'not-determined';
    } catch {
        return 'unknown';
    }
}
var invokeHandlers = {
    'is-focused': () => document.hasFocus(),
    'is-steam': () => false,
    reload: reload,
    'relaunch-app': reload,
    'set-fullscreen': value => bridge.send('set-fullscreen', !!value),
    'set-on-top': value => {
        if (native) bridge.send('set-on-top', !!value);
    },
    'get-deeplink': () => launchData.deeplink,
    'get-userstyles': () => launchData.userstyles,
    'open-userstyles-folder': () => {
        if (native) bridge.send('open-userstyles-folder');
    },
    'get-about-info': aboutInfo,
    'check-for-updates': aboutInfo,
    'download-update': () => openExternal(RELEASES_URL),
    'install-update': () => {},
    'open-project-page': () => openExternal(PROJECT_URL),
    'open-release-page': () => openExternal(RELEASES_URL),
    'open-update-download': () => openExternal(RELEASES_URL),
    'request-microphone-permission': () => 'granted',
    //lets getUserMedia through to chromium's own prompt
    'get-microphone-permission-status': microphoneStatus,
    'open-microphone-privacy-settings': () => {},
    'reset-microphone-permission': () => {}
};
var syncHandlers = {
    'can-auto-update': () => false
};
window.addEventListener('focus', () => events.emit('focus'));
window.addEventListener('blur', () => events.emit('blur'));
var ipcRenderer = {
    on: (channel, listener) => events.on(channel, listener),
    invoke: async (channel, ...args) => {
        const handler = invokeHandlers[channel];
        if (!handler) {
            console.warn(`[legacy] no handler for ipc channel "${channel}"`);
            return undefined;
        }
        return handler(...args);
    },
    send: (channel, ...args) => {
        ipcRenderer.invoke(channel, ...args).catch(() => {});
    },
    sendSync: (channel, ...args) => {
        const handler = syncHandlers[channel];
        if (!handler) {
            console.warn(`[legacy] no handler for sync ipc channel "${channel}"`);
            return undefined;
        }
        return handler(...args);
    }
};
module.exports = {
    ipcRenderer,
    shell: { openExternal }
};
