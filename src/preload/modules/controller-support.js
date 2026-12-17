//controller support with console parity
//leanback maps gamepad codes (32768 + button index) itself, we just have to emit the key events for it

const { ipcRenderer } = require('electron')
const controller = require('../util/controller')
const ui = require('../util/ui')
const localeProvider = require('../util/localeProvider')
const configManager = require('../config')
const config = configManager.get()

module.exports = async () => {
    const customKeyCodes = { //custom VacuumTube mappings
        32776: 16001,  //select -> vt volume down
        32777: 16002,  //start  -> vt volume up
        32778: 16000   //l3     -> vt mute
    }

    //Y (triangle) and X (square) act as space/backspace while YouTube's on-screen
    //keyboard is open. Leanback doesn't emit key events for these, so press the
    //actual on-screen keys instead (same behaviour as a console keyboard).
    const textEntryKeys = {
        32771: 'space',     //Y / triangle
        32770: 'backspace'  //X / square
    }

    let hasPressedAnyButton = false;

    const runningOnSteam = await ipcRenderer.invoke('is-steam')

    if (runningOnSteam) {
        setTimeout(async () => {
            if (!hasPressedAnyButton) {
                await localeProvider.waitUntilAvailable()

                const locale = localeProvider.getLocale()
                ui.toast('VacuumTube', locale.general.steam_controller_notice)
            }
        }, 15000)
    }

    controller.on('down', (e) => {
        hasPressedAnyButton = true;

        if (handleTextEntryKey(e.code)) return;

        simulateKeyDown(customKeyCodes[e.code] ?? e.code)
    })

    controller.on('up', (e) => {
        //the matching keydown was swallowed by handleTextEntryKey
        if (textEntryKeys[e.code] && isOnScreenKeyboardOpen()) return;

        simulateKeyUp(customKeyCodes[e.code] ?? e.code)
    })

    function isOnScreenKeyboardOpen() {
        const keyboard = document.querySelector('ytlr-search-keyboard')
        return !!keyboard && keyboard.getBoundingClientRect().width > 0
    }

    function findOnScreenKey(kind) {
        const keyboard = document.querySelector('ytlr-search-keyboard')
        if (!keyboard) return null

        const keys = [...keyboard.querySelectorAll('yt-keyboard-key')]
            .filter(key => key.getBoundingClientRect().width > 0)

        if (kind === 'backspace') {
            return keys.find(key => key.getAttribute('aria-label') === 'Backspace')
        }

        //the last three keys are always space, clear and search
        return keys.length >= 3 ? keys[keys.length - 3] : null
    }

    function pressOnScreenKey(kind) {
        if (!config.controller_support) return false

        const key = findOnScreenKey(kind)
        const container = key && key.parentElement
        if (!container) return false

        //dispatch straight to the key container: no focus change and no bubbling
        //to YouTube's global handler (which treats Backspace as "go back")
        const event = new Event('keydown')
        event.keyCode = kind === 'backspace' ? 8 : 32
        event.which = event.keyCode
        container.dispatchEvent(event)
        return true
    }

    function handleTextEntryKey(code) {
        const kind = textEntryKeys[code]
        if (!kind) return false
        if (!config.controller_support) return false
        if (!isOnScreenKeyboardOpen()) return false

        pressOnScreenKey(kind)
        return true
    }

    function simulateKeyDown(keyCode) {
        if (!config.controller_support) return;

        let event = new Event('keydown')
        event.keyCode = keyCode;
        document.dispatchEvent(event)
    }

    function simulateKeyUp(keyCode) {
        if (!config.controller_support) return;

        let event = new Event('keyup')
        event.keyCode = keyCode;
        document.dispatchEvent(event)
    }
}