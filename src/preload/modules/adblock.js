//built in adblocker

const jsonMod = require('../util/jsonModifiers')
const xhrModifiers = require('../util/xhrModifiers')
const configManager = require('../config')
const config = configManager.get()

const feedPaths = [ '/youtubei/v1/browse', '/youtubei/v1/search', '/youtubei/v1/next' ]

function isAd(item) {
    return !!(
        item?.adSlotRenderer ||
        item?.promoShelfRenderer ||
        item?.shelfRenderer?.tvhtml5Metadata?.hideLogo || //only appears on premium upsells
        item?.tileRenderer?.contentType === 'TILE_CONTENT_TYPE_VIDEO_AD'
    );
}

function removeAds(node) {
    if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i--) {
            if (isAd(node[i])) {
                node.splice(i, 1)
            } else {
                removeAds(node[i])
            }
        }
    } else if (node && typeof node === 'object') {
        for (let key in node) {
            removeAds(node[key])
        }
    }
}

module.exports = () => {
    xhrModifiers.addResponseModifier((url, text) => {
        if (!config.adblock) return;

        let pathname = new URL(url, location.origin).pathname;
        if (!feedPaths.includes(pathname)) return;

        let json = JSON.parse(text)
        removeAds(json)

        return JSON.stringify(json);
    })

    //video ads
    jsonMod.addModifier((json) => {
        if (!config.adblock) return json;

        for (let key of [ 'adPlacements', 'adSlots', 'playerAds' ]) {
            if (json[key]) {
                json[key] = []
            }
        }

        return json;
    })

    //shorts ads
    jsonMod.addModifier((json) => {
        if (!config.adblock) return json;

        if (Array.isArray(json?.entries)) {
            json.entries = json.entries.filter((e) => {
                let reel = e?.command?.reelWatchEndpoint;
                return !reel?.adClientParams?.isAd && reel?.videoType !== 'REEL_VIDEO_TYPE_AD';
            })
        }

        return json;
    })
}