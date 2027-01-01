var data = window.__vtLaunchData || {};
try {
    delete window.__vtLaunchData;
} catch {}
module.exports = {
    hostname: typeof data.hostname === 'string' ? data.hostname : '',
    deeplink: typeof data.deeplink === 'string' && data.deeplink ? data.deeplink : null,
    userstyles: Array.isArray(data.userstyles) ? data.userstyles : [],
    config: data.config && typeof data.config === 'object' && !Array.isArray(data.config) ? data.config : null,
    //native app only, read from config.json
    launcherVersion: typeof data.launcherVersion === 'string' ? data.launcherVersion : '',
    //native app only: whether this mac's graphics card decodes h.264, asked of videotoolbox the way webkit's own decoder asks
    hardwareH264: !!(data.hardware && data.hardware.h264),
    memoryGB: typeof data.memoryGB === 'number' ? data.memoryGB : 0
    //native app only
};
