function simplify(type) {
    const parts = String(type)
        .split(';')
        .map(p => p.trim())
        .filter(Boolean);
    const kept = [parts[0]];
    for (const part of parts.slice(1)) {
        if (/^codecs\s*=/i.test(part)) kept.push(part);
    }
    return kept.join('; ');
}
function hasUnsupported(type) {
    return /eotf=(smpte2084|arib-std-b67)|channels=([3-9]|\d\d)/i.test(String(type));
}
module.exports = () => {
    const mse = window.MediaSource || window.WebKitMediaSource;
    if (mse && mse.isTypeSupported) {
        const isTypeSupported = mse.isTypeSupported;
        mse.isTypeSupported = function (type) {
            return !hasUnsupported(type) && isTypeSupported.call(mse, simplify(type));
        };
    }
    const proto = HTMLMediaElement.prototype;
    const canPlayType = proto.canPlayType;
    proto.canPlayType = function (type) {
        return hasUnsupported(type) ? '' : canPlayType.call(this, simplify(type));
    };
};
