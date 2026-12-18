const assert = require('node:assert/strict')
const Module = require('node:module')
const path = require('node:path')
const test = require('node:test')

const controllerPath = path.join(__dirname, '../src/preload/util/controller.js')

const RAW_DUALSENSE = 'Sony Interactive Entertainment DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)'
const RAW_8BITDO = '8BitDo Ultimate 2C Wireless Controller (STANDARD GAMEPAD Vendor: 2dc8 Product: 310a)'
const STEAM_PAD = 'Microsoft X-Box 360 pad 0 (STANDARD GAMEPAD Vendor: 28de Product: 11ff)'

function pad(index, id) {
    return {
        index,
        id,
        connected: true,
        buttons: Array.from({ length: 17 }, () => ({ pressed: false })),
        axes: [ 0, 0, 0, 0 ]
    };
}

//loads a fresh controller module with a fake electron, gamepad api and clock
function loadController({ gameMode = false } = {}) {
    const ipcHandlers = {}
    let now = 0;
    let frame = null;
    let gamepads = []
    let gamescopeFocus = null;
    let onGamescopeFocus = () => {}

    const originalLoad = Module._load;
    const originalSetInterval = global.setInterval;

    Module._load = function (request, ...args) {
        if (request === 'electron') {
            return { ipcRenderer: { on: (name, fn) => (ipcHandlers[name] = fn), invoke: async () => true } };
        }
        if (request === './gamescope-focus') {
            return { available: gameMode, state: () => gamescopeFocus, start: (fn) => (onGamescopeFocus = fn) };
        }
        return originalLoad.call(this, request, ...args)
    }
    global.setInterval = () => 0; //the module's background timers are driven by step() instead
    global.performance = { now: () => now }
    global.requestAnimationFrame = (fn) => (frame = fn)
    Object.defineProperty(global, 'navigator', { value: { getGamepads: () => gamepads }, configurable: true, writable: true })

    delete require.cache[controllerPath]
    const controller = require(controllerPath)

    Module._load = originalLoad;
    global.setInterval = originalSetInterval;

    const events = []
    controller.on('down', (e) => events.push(`down ${e.code - 32768}`))
    controller.on('up', (e) => events.push(`up ${e.code - 32768}`))

    return {
        events,
        ipc: ipcHandlers,
        setGamescopeFocus(value) {
            gamescopeFocus = value;
            onGamescopeFocus(value)
        },
        setPads(list) {
            gamepads = list;
        },
        step(ms) {
            for (let i = 0; i < ms; i += 16) {
                now += 16;
                frame()
            }
        }
    };
}

function press(sim, pads, button, holdMs = 48) {
    for (const p of pads) p.buttons[button].pressed = true;
    sim.step(holdMs)
    for (const p of pads) p.buttons[button].pressed = false;
    sim.step(160)
}

test('a controller read directly is delivered right away', () => {
    const sim = loadController()
    const raw = pad(0, RAW_8BITDO)
    sim.setPads([ raw ])
    sim.step(32)
    press(sim, [ raw ], 0)
    assert.deepEqual(sim.events, [ 'down 0', 'up 0' ])
})

test('every steam input virtual controller is read, not only the first one', () => {
    const sim = loadController()
    const first = pad(2, STEAM_PAD)
    const second = pad(3, STEAM_PAD.replace('pad 0', 'pad 1'))
    sim.setPads([ first, second ])
    sim.step(32)
    press(sim, [ first ], 0)
    press(sim, [ second ], 1)
    assert.deepEqual(sim.events, [ 'down 0', 'up 0', 'down 1', 'up 1' ])
})

test('the raw twin of a steam input controller is not delivered twice', () => {
    const sim = loadController()
    const raw = pad(0, RAW_DUALSENSE)
    const steam = pad(2, STEAM_PAD)
    sim.setPads([ raw, steam ])
    sim.step(32)
    press(sim, [ raw, steam ], 0)
    assert.deepEqual(sim.events, [ 'down 0', 'up 0' ])
})

test('a controller steam input does not handle still works next to steam input ones', () => {
    const sim = loadController()
    const dualsense = pad(0, RAW_DUALSENSE)
    const eightbitdo = pad(1, RAW_8BITDO)
    const steam = pad(2, STEAM_PAD) //wraps the dualsense only
    sim.setPads([ dualsense, eightbitdo, steam ])
    sim.step(32)
    press(sim, [ dualsense, steam ], 1)
    press(sim, [ eightbitdo ], 0)
    assert.deepEqual(sim.events, [ 'down 1', 'up 1', 'down 0', 'up 0' ])
})

test('in game mode home is never delivered, and home + a does not leak the a', () => {
    const sim = loadController({ gameMode: true })
    const raw = pad(0, RAW_DUALSENSE)
    const steam = pad(2, STEAM_PAD)
    sim.setPads([ raw, steam ])
    sim.step(32)

    raw.buttons[16].pressed = true; //steam keeps home + a for itself: only the raw controller reports them
    sim.step(96)
    raw.buttons[0].pressed = true;
    sim.step(160)
    raw.buttons[0].pressed = false;
    raw.buttons[16].pressed = false;
    sim.step(1200)
    assert.deepEqual(sim.events, [])

    press(sim, [ raw, steam ], 0)
    assert.deepEqual(sim.events, [ 'down 0', 'up 0' ])
})

test('buttons are released on blur, and presses made while unfocused are not delivered', () => {
    const sim = loadController()
    const raw = pad(0, RAW_8BITDO)
    sim.setPads([ raw ])
    sim.step(32)

    raw.buttons[13].pressed = true; //holding dpad down
    sim.step(32)
    sim.ipc.blur()
    raw.buttons[0].pressed = true; //the a that brings VacuumTube back
    sim.step(32)
    sim.ipc.focus()
    sim.step(32)
    raw.buttons[0].pressed = false;
    raw.buttons[13].pressed = false;
    sim.step(32)
    press(sim, [ raw ], 3)

    assert.deepEqual(sim.events, [ 'down 13', 'up 13', 'down 3', 'up 3' ])
})

test('outside game mode home is delivered like any other button', () => {
    const sim = loadController()
    const raw = pad(0, RAW_8BITDO)
    sim.setPads([ raw ])
    sim.step(32)
    press(sim, [ raw ], 16)
    press(sim, [ raw ], 0)
    assert.deepEqual(sim.events, [ 'down 16', 'up 16', 'down 0', 'up 0' ])
})

test('in game mode the focus reported by gamescope wins over the window focus', () => {
    const sim = loadController({ gameMode: true })
    const raw = pad(0, RAW_8BITDO)
    sim.setPads([ raw ])
    sim.step(32)

    sim.setGamescopeFocus(false) //a game is in front, but the window never got a blur
    press(sim, [ raw ], 0)
    assert.deepEqual(sim.events, [])

    sim.setGamescopeFocus(true)
    press(sim, [ raw ], 0)
    assert.deepEqual(sim.events, [ 'down 0', 'up 0' ])
})
