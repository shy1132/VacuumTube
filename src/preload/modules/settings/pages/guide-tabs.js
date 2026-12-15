const configManager = require('../../../config')
const tabs = require('../../../util/tabs')

module.exports = {
    id: 'guide_tabs',
    GUIDE_TABS: tabs.ids,

    title: (locale) => locale.guide_tabs.title,
    description: (locale) => locale.guide_tabs.description,

    rows: (config, locale) => tabs.ids.map((name) => ({
        type: 'toggle',
        id: `guide-tab-${name}`,
        title: locale.guide_tabs.tabs[name],
        get: (config) => !(config.disabled_tabs || []).includes(name),
        set: (on, config) => {
            const disabled = (config.disabled_tabs || []).filter((tab) => tab !== name)
            configManager.set({ disabled_tabs: on ? disabled : [ ...disabled, name ] })
        }
    }))
}