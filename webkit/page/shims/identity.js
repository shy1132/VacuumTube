var metadata = __VT_UA_METADATA__;
module.exports = () => {
    if (__SYSTEM_WEBKIT__) {
        if (!/Cobalt\/27\./.test(navigator.userAgent)) return; //user-agents.txt holds older ones for webkits that can't run the newest page
    } else if (!('userAgentData' in Navigator.prototype)) return;
    const lowEntropy = { brands: metadata.brands, mobile: metadata.mobile, platform: metadata.platform };
    const highEntropy = {
        architecture: metadata.architecture,
        bitness: metadata.bitness,
        fullVersionList: metadata.fullVersionList,
        model: metadata.model,
        platformVersion: metadata.platformVersion,
        uaFullVersion: metadata.fullVersion,
        wow64: metadata.wow64
    };
    const userAgentData = {
        get brands() {
            return lowEntropy.brands.map(b => ({ ...b }));
        },
        get mobile() {
            return lowEntropy.mobile;
        },
        get platform() {
            return lowEntropy.platform;
        },
        getHighEntropyValues: async (hints = []) => {
            const values = { ...lowEntropy };
            for (const hint of hints) {
                if (hint in highEntropy) values[hint] = highEntropy[hint];
            }
            return values;
        },
        toJSON: () => ({ ...lowEntropy })
    };
    Object.defineProperty(Navigator.prototype, 'userAgentData', {
        configurable: true,
        enumerable: true,
        get: () => userAgentData
    });
};
