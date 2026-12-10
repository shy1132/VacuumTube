const fs = require('fs')
const path = require('path')
const { ipcRenderer } = require('electron')
const configManager = require('../../config')
const css = require('../../util/css')
const { isFeatureEnabled } = require('../../../pip/helpers')
const { installSwallowedKeyGuards } = require('./dom')
const initMainView = require('./main-view')
const initBrowseView = require('./browse-view')

const IS_BROWSE_VIEW = process.argv.includes('--vt-browse-view')

module.exports = () => {
    const style = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf-8')
    css.inject('pip', style)
    installSwallowedKeyGuards()

    const shared = {
        featureEnabled: false,
        pipOnBack: true
    }

    const applyConfig = (cfg) => {
        shared.featureEnabled = isFeatureEnabled(cfg)
        shared.pipOnBack = cfg.pip_on_back !== false;
    }

    applyConfig(configManager.get())
    ipcRenderer.on('config-update', (_event, nextConfig) => applyConfig(nextConfig))

    if (IS_BROWSE_VIEW) {
        initBrowseView()
    } else {
        initMainView(shared)
    }
}
