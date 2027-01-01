var bridge = require('shims/bridge-client');
var launchData = require('shims/launch-data');
var isTop = window === window.top;
var events = require('shims/events');
var defaults = require('generated/config-defaults');
var webkitDefaults = {
    h264ify: true, //these systems have no fast decoder for anything else
    legacy_max_30fps: false, //see framerate-cap.js and auto-quality.js
    legacy_max_720p: false,
    legacy_prefer_hardware: true
};
if (launchData.memoryGB > 0 && launchData.memoryGB <= 2.5) webkitDefaults.low_memory_mode = true;
var forced = {
    device_discoverability: false, //DIAL needs raw sockets
    auto_update: false,
    no_window_decorations: false
};
var persisted = {};
function write() {
    if (isTop) bridge.send('save-config', { ...persisted });
}
function replace(next) {
    persisted = { ...defaults, ...webkitDefaults, ...next, ...forced };
    for (const key in sharedConfig) delete sharedConfig[key];
    Object.assign(sharedConfig, persisted);
}
//whether the graphics card decodes h.264, asked once by the app. if it doesn't and the processor is slow, 30 fps and 720p are set before
//the first video instead of after a while of dropped frames. what the user changes afterwards stays
function tune(config) {
    const decoder = launchData.hardwareH264 ? 'card' : 'processor';
    if (config.legacy_video_decoder === decoder) return config;
    let limits = {};
    if (decoder === 'processor' && !(navigator.hardwareConcurrency >= 4)) limits = { legacy_max_30fps: true, legacy_max_720p: true };
    if (decoder === 'card' && config.legacy_video_decoder) limits = { legacy_max_30fps: false, legacy_max_720p: false };
    return { ...config, ...limits, legacy_video_decoder: decoder };
}
var sharedConfig = {};
replace(tune(launchData.config || {}));
write();
function announce() {
    setTimeout(() => events.emit('config-update', { ...sharedConfig }), 0);
}
bridge.on('config-patch', patch => {
    let changed = false;
    for (const key in patch) {
        if (sharedConfig[key] !== patch[key]) changed = true;
    }
    if (!changed) return;
    replace({ ...persisted, ...patch });
    write();
    announce();
});
function get() {
    return sharedConfig;
}
function set(newConfig) {
    replace({ ...persisted, ...newConfig });
    write();
    announce();
}
module.exports = {
    get,
    set
};
