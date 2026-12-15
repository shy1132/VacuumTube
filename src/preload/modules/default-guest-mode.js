const rcMod = require('../util/resolveCommandModifiers')
const tabs = require('../util/tabs')
const configManager = require('../config')
const config = configManager.get()

function waitForHome(timeout) {
    return new Promise((resolve) => {
        let start = Date.now()
        let interval = setInterval(() => {
            if (location.hash === '#/' || (Date.now() - start) > timeout) {
                clearInterval(interval)
                resolve()
            }
        }, 50)
    });
}

module.exports = async () => {
    if (!config.default_guest_mode) return;

    await rcMod.resolveCommand({
        switchToGuestMode: {
            identityType: 'UNAUTHENTICATED_IDENTITY_TYPE_GUEST'
        }
    })

    let existingTabs = tabs.ids;
    let disabledTabs = new Set(config.disabled_tabs)
    let availableTabs = existingTabs.filter(t => !disabledTabs.has(t))

    let defaultTab = availableTabs.includes('home') ? 'home' : availableTabs.find(t => tabs.browseIds[t])
    if (!defaultTab) {
        defaultTab = 'home'
    }

    let browseId = tabs.browseIds[defaultTab]
    if (!browseId) return;

    await waitForHome(10000)
    rcMod.resolveCommand({ browseEndpoint: { browseId } })
}