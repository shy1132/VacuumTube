var configManager = require('shims/config');
var config = configManager.get();
var launchData = require('shims/launch-data');
function overFrameRate(type) {
    const match = String(type).match(/framerate=(\d+(\.\d+)?)/);
    return !!match && Number(match[1]) > 31;
}
function overHeight(type) {
    const match = String(type).match(/height=(\d+)/);
    return !!match && Number(match[1]) > 720;
}
function blockedCodec(type) {
    if (!config.h264ify) return false;
    type = String(type);
    return (
        (config.h264ify_disable_webm && type.includes('webm')) ||
        (config.h264ify_disable_vp8 && type.includes('vp8')) ||
        (config.h264ify_disable_vp9 && (type.includes('vp9') || type.includes('vp09'))) ||
        (config.h264ify_disable_av1 && type.includes('av01'))
    );
}
function softwareOnlyVideo(type) {
    if (!config.legacy_prefer_hardware || !launchData.hardwareH264) return false;
    type = String(type).toLowerCase();
    if (!type.startsWith('video/')) return false;
    return type.startsWith('video/webm') || type.includes('vp8') || type.includes('vp9') || type.includes('vp09') || type.includes('av01');
}
function refused(type) {
    return blockedCodec(type) || softwareOnlyVideo(type) || (config.legacy_max_30fps && overFrameRate(type)) || (config.legacy_max_720p && overHeight(type));
}
module.exports = () => {
    const mse = window.MediaSource;
    if (mse) {
        const isTypeSupported = mse.isTypeSupported;
        mse.isTypeSupported = function (type) {
            return refused(type) ? false : isTypeSupported.call(mse, type);
        };
    }
    for (const name of ['ManagedMediaSource', 'WebKitMediaSource']) {
        const source = window[name];
        if (!source || !source.isTypeSupported) continue;
        const check = source.isTypeSupported;
        source.isTypeSupported = function (type) {
            return refused(type) ? false : check.call(source, type);
        };
    }
    const capabilities = navigator.mediaCapabilities;
    if (capabilities && capabilities.decodingInfo) {
        const decodingInfo = capabilities.decodingInfo.bind(capabilities);
        capabilities.decodingInfo = function (configuration) {
            const video = configuration && configuration.video;
            const audio = configuration && configuration.audio;
            const asked = [video && `${video.contentType}; framerate=${video.framerate}; height=${video.height}`, audio && audio.contentType].filter(Boolean);
            if (asked.some(refused)) return Promise.resolve({ supported: false, smooth: false, powerEfficient: false, configuration });
            return decodingInfo(configuration);
        };
    }
    const proto = HTMLMediaElement.prototype;
    const canPlayType = proto.canPlayType;
    proto.canPlayType = function (type) {
        return refused(type) ? '' : canPlayType.call(this, type);
    };
};
