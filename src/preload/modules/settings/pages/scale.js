const { ipcRenderer } = require('electron')
const configManager = require('../../../config')

const PRESETS = Array.from({ length: (100 - 50) / 5 + 1 }, (_, i) => 50 + i * 5) //50% to 100% in steps of 5

module.exports = {
    id: 'scale',
    PRESETS,

    title: (locale) => locale.scale.title,
    description: (locale) => locale.scale.description,

    rows: (config, locale) => [
        { type: 'info', title: locale.scale.current_label, value: `${config.scale}%` },
        ...PRESETS.map((value) => ({
            type: 'button',
            title: value === config.scale ? `${value}% (${locale.scale.current})` : `${value}%`,
            //the scale is injected into the youtube js as it loads, so the page is reloaded to apply it
            run: () => {
                configManager.set({ scale: value })
                ipcRenderer.invoke('reload-ignoring-cache')
            }
        }))
    ]
}
