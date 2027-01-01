//the settings: the app keeps the file, the page has the copy that everything reads
const bridge = require('shims/bridge-client');
const events = require('shims/events');
const launchData = require('shims/launch-data');

const forced = {
    device_discoverability: false, //DIAL needs a server
    auto_update: false,
    no_window_decorations: false
};
const config = { ...require('generated/config-defaults'), ...launchData.config, ...forced };

function save() {
    if (window === window.top) bridge.send('save-config', { ...config });
}

function set(changes) {
    Object.assign(config, changes, forced);
    save();
    setTimeout(() => events.emit('config-update', { ...config }), 0);
}

if (!launchData.config) save(); //keeps the random sponsorblock id of the first start
bridge.on('config-patch', changes => {
    if (Object.keys(changes).some(key => config[key] !== changes[key])) set(changes);
});

module.exports = { get: () => config, set };
