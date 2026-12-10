//controller support with console parity
//leanback maps gamepad codes (32768 + button index) itself, we just have to emit the key events for it

const { ipcRenderer } = require('electron')
const controller = require('../util/controller')
const ui = require('../util/ui')
const localeProvider = require('../util/localeProvider')
const configManager = require('../config')
const config = configManager.get()

const IS_BROWSE_VIEW = process.argv.includes('--vt-browse-view')

module.exports = async () => {
    const customKeyCodes = { //custom VacuumTube mappings
        32776: 16001,  //select -> vt volume down
        32777: 16002,  //start  -> vt volume up
        32778: 16000   //l3     -> vt mute
    }

    let hasPressedAnyButton = false;
    let activeForInput = !IS_BROWSE_VIEW;
    let receivedPushState = false;
    const heldKeyCodes = new Set()

    const releaseHeldKeys = () => {
        for (const keyCode of heldKeyCodes) {
            simulateKeyUp(keyCode)
        }
        heldKeyCodes.clear()
    }

    const updateInputOwnership = (state) => {
        const pipActive = !!state?.active
        const nextActive = IS_BROWSE_VIEW ? pipActive : !pipActive;
        if (activeForInput && !nextActive) {
            releaseHeldKeys()
        }
        activeForInput = nextActive;
    }

    ipcRenderer.on('pip-state', (_event, state) => {
        receivedPushState = true;
        updateInputOwnership(state)
    })
    ipcRenderer.invoke('pip-get-state').then((state) => {
        if (!receivedPushState) updateInputOwnership(state)
    }).catch(() => {})

    const runningOnSteam = await ipcRenderer.invoke('is-steam')

    if (runningOnSteam && !IS_BROWSE_VIEW) {
        setTimeout(async () => {
            if (!hasPressedAnyButton) {
                await localeProvider.waitUntilAvailable()

                const locale = localeProvider.getLocale()
                ui.toast('VacuumTube', locale.general.steam_controller_notice)
            }
        }, 15000)
    }

    controller.on('down', (e) => {
        if (!activeForInput) return;
        hasPressedAnyButton = true;
        const keyCode = customKeyCodes[e.code] ?? e.code;
        if (simulateKeyDown(keyCode)) {
            heldKeyCodes.add(keyCode)
        }
    })

    controller.on('up', (e) => {
        const keyCode = customKeyCodes[e.code] ?? e.code;
        if (!heldKeyCodes.delete(keyCode)) return;
        simulateKeyUp(keyCode)
    })

    function simulateKeyDown(keyCode) {
        if (!config.controller_support) return false;

        let event = new Event('keydown')
        event.keyCode = keyCode;
        document.dispatchEvent(event)
        return true;
    }

    function simulateKeyUp(keyCode) {
        if (!config.controller_support) return;

        let event = new Event('keyup')
        event.keyCode = keyCode;
        document.dispatchEvent(event)
    }
}
