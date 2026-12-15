//toggle guide tabs

const xhrModifiers = require('../util/xhrModifiers')
const tabs = require('../util/tabs')
const configManager = require('../config')
const config = configManager.get()

function getTab(item) {
    let endpoint = item?.guideEntryRenderer?.navigationEndpoint;
    if (endpoint?.searchEndpoint) return 'search';
    if (endpoint?.reelWatchEndpoint) return 'shorts';

    return tabs.byBrowseId[endpoint?.browseEndpoint?.browseId];
}

module.exports = () => {
    const disabledTabs = new Set(config.disabled_tabs)
    if (disabledTabs.size === 0) return;

    xhrModifiers.addResponseModifier(async (url, text) => {
        if (new URL(url, location.origin).pathname !== '/youtubei/v1/guide') return;

        let json = JSON.parse(text)

        for (let section of json.items ?? []) {
            let items = section.guideSectionRenderer?.items;
            if (!items) continue;

            section.guideSectionRenderer.items = items.filter(i => !disabledTabs.has(getTab(i)))
        }

        return JSON.stringify(json);
    })
}