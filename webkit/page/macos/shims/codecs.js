//youtube picks av1 or vp9 where webkit can play them, even if only the processor can decode them, which costs battery and heats the mac up.
//so with "hardware decoding" on, only the kinds of video that the graphics chip decodes are offered (as long as there is one)
//without a hardware decoder for vp9 or av1 that means 1080p at most, youtube has nothing higher in h.264
const { hardware } = require('shims/launch-data');
const config = require('shims/config').get();

const KINDS = { h264: /avc1|avc3/i, vp9: /vp0?9/i, av1: /av01/i };

module.exports = () => {
    const refused = type => config.hardware_decoding && hardware.h264 && Object.keys(KINDS).some(kind => !hardware[kind] && KINDS[kind].test(String(type)));

    for (const source of [window.MediaSource, window.ManagedMediaSource]) {
        if (!source) continue;
        const isTypeSupported = source.isTypeSupported;
        source.isTypeSupported = type => !refused(type) && isTypeSupported.call(source, type);
    }

    const canPlayType = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
        return refused(type) ? '' : canPlayType.call(this, type);
    };

    const { mediaCapabilities } = navigator;
    const decodingInfo = mediaCapabilities.decodingInfo.bind(mediaCapabilities);
    mediaCapabilities.decodingInfo = async configuration =>
        refused(configuration?.video?.contentType) ? { supported: false, smooth: false, powerEfficient: false, configuration } : decodingInfo(configuration);
};
