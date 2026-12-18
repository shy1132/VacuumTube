/*
a module for VacuumTube that handles integrating controllers with ui easily, supporting steam input and stuff

controller keycodes are 32768 + button index, which is compatible with what youtube expects (starboard keycodes)
axes are read as virtual buttons past that:
17: left stick up
18: left stick down
19: left stick left
20: left stick right

21: right stick up
22: right stick down
23: right stick left
24: right stick right

steam game mode (gamescope):
- focus: the window doesn't reliably get blur events under gamescope, so the focused app is read from gamescope
  itself (GAMESCOPE_FOCUSED_APP vs $SteamAppId, see gamescope-focus.js). with a game or the steam overlay in
  front, nothing is delivered. elsewhere the window focus events are used, like before
- every steam input virtual controller is read, not just the first one (multiple players / controllers)
- without steam input virtual controllers, every controller is read directly
- with steam input virtual controllers present, a directly read controller can be the twin of one steam is
  already wrapping (double input) or a controller steam input doesn't handle. its events are held for 80ms and
  delivered only if no steam virtual controller moved at the same moment: the twin is dropped, a controller
  steam doesn't handle still works
- the home/guide button belongs to steam there (home opens the steam menu, home + a opens quick access), so it's never
  delivered, and nothing is delivered while it's held and for a moment after it's released
- held buttons are released when the window loses focus, and buttons pressed while unfocused (like the press that
  brought VacuumTube back) aren't delivered, not even their release
*/

const { ipcRenderer } = require('electron')
const { EventEmitter } = require('events')
const gamescope = require('./gamescope-focus')

const emitter = new EventEmitter()

const buttonOffset = 32768;
const axisThreshold = 0.5;
const buttonRepeatInterval = 100;
const buttonRepeatDelay = 500;
const twinWindow = 80; //ms, a raw controller event this close to steam virtual controller activity is a twin
const axisActivity = 0.03; //steam virtual controller axis movement that counts as activity
const guideCode = buttonOffset + 16; //home/guide/ps button
const guideGrace = 1000; //game mode only, ms after home is released where nothing is delivered (steam is opening its menu)

const axisButtons = [
    [ 19, 20 ],
    [ 17, 18 ],
    [ 23, 24 ],
    [ 21, 22 ]
]

const steamVirtual = /Vendor: 28de Product: 11ff\)\s*$/i; //steam input virtual controller

//focus
let windowFocused = true;
let focused = true;

function updateFocus() {
    const gs = gamescope.state()
    const value = gs === null ? windowFocused : gs;
    if (value === focused) return;
    focused = value;
    if (!value) {
        releaseEverything()
        pendingRaw.length = 0;
    }
}

gamescope.start(updateFocus)

ipcRenderer.on('focus', () => {
    windowFocused = true;
    updateFocus()
})

ipcRenderer.on('blur', () => {
    windowFocused = false;
    updateFocus()
})

//in case a focus/blur event gets lost
setInterval(() => {
    ipcRenderer.invoke('is-focused').then((value) => {
        windowFocused = !!value;
        updateFocus()
    }).catch(() => {})
}, 1000)

//delivery
//per controller: physical state (buttons/axes), and which codes youtube currently holds from it
const pads = new Map() //key -> { buttons: {}, axes: {}, prevAxes: [], delivered: Set }
let buttonRepeatTimeout;
let guideHeld = false;
let guideBlockUntil = 0;

function deliverDown(pad, code) {
    if (!focused) return;
    if (gamescope.available && code === guideCode) return;
    if (guideHeld || performance.now() < guideBlockUntil) return;

    pad.delivered.add(code)
    emitter.emit('down', { code })
    stopButtonRepeat()
    buttonRepeatTimeout = setTimeout(() => startButtonRepeat(code), buttonRepeatDelay)
}

function deliverUp(pad, code) {
    if (!pad.delivered.has(code)) return; //its press never reached youtube
    pad.delivered.delete(code)
    emitter.emit('up', { code })
    stopButtonRepeat()
}

function releasePad(pad) {
    for (const code of [ ...pad.delivered ]) deliverUp(pad, code)
}

function releaseEverything() {
    for (const pad of pads.values()) releasePad(pad)
    stopButtonRepeat()
}

function startButtonRepeat(code) {
    stopButtonRepeat()
    buttonRepeatTimeout = setInterval(() => {
        if (focused) emitter.emit('down', { code })
    }, buttonRepeatInterval)
}

function stopButtonRepeat() {
    clearTimeout(buttonRepeatTimeout)
    clearInterval(buttonRepeatTimeout)
}

//polling
const pendingRaw = [] //{ pad, type: 'down'|'up', code, at }
const steamActivity = [] //timestamps of steam virtual controller activity
let lastPoll = 0;

requestAnimationFrame(rafLoop)

function rafLoop() {
    pollGamepads()
    requestAnimationFrame(rafLoop)
}

//requestAnimationFrame can stop when chromium thinks the window is hidden, so keep reading the controllers
setInterval(() => {
    if (performance.now() - lastPoll < 100) return;
    pollGamepads()
}, 50)

function pollGamepads() {
    const now = performance.now()
    lastPoll = now;
    let list;
    try {
        list = Array.from(navigator.getGamepads()).filter(g => g && g.connected)
    } catch {
        return;
    }

    const steamCount = list.filter(g => steamVirtual.test(g.id)).length;

    //forget controllers that went away (releasing what they held)
    const present = new Set(list.map(padKey))
    for (const [ key, pad ] of pads) {
        if (!present.has(key)) {
            releasePad(pad)
            pads.delete(key)
        }
    }

    //home held on any controller (the raw one reports it even when steam keeps it for itself)
    const guideNow = gamescope.available && list.some(g => g.buttons[16] && g.buttons[16].pressed)
    if (guideNow && !guideHeld) {
        releaseEverything() //a held dpad must not keep scrolling behind steam's menu
        pendingRaw.length = 0;
    }
    if (!guideNow && guideHeld) guideBlockUntil = now + guideGrace;
    guideHeld = guideNow;

    const rawEvents = []
    for (const g of list) {
        const key = padKey(g)
        let pad = pads.get(key)
        if (!pad) {
            pad = { buttons: {}, axes: {}, prevAxes: [], delivered: new Set() }
            pads.set(key, pad)
        }
        const steam = steamVirtual.test(g.id)
        const events = readPad(g, pad)
        if (steam) {
            if (events.length || axesMoved(g, pad)) steamActivity.push(now)
            for (const e of events) e.type === 'down' ? deliverDown(pad, e.code) : deliverUp(pad, e.code)
        } else if (steamCount === 0) {
            for (const e of events) e.type === 'down' ? deliverDown(pad, e.code) : deliverUp(pad, e.code)
        } else {
            for (const e of events) rawEvents.push({ pad, ...e, at: now })
        }
        pad.prevAxes = Array.from(g.axes)
    }

    //raw controllers next to steam virtual ones: deliver an event only if no steam virtual controller moved around it
    pendingRaw.push(...rawEvents)
    while (steamActivity.length && steamActivity[0] < now - 1000) steamActivity.shift()
    while (pendingRaw.length && pendingRaw[0].at <= now - twinWindow) {
        const e = pendingRaw.shift()
        const twin = steamActivity.some(t => Math.abs(t - e.at) <= twinWindow)
        if (twin) continue;
        e.type === 'down' ? deliverDown(e.pad, e.code) : deliverUp(e.pad, e.code)
    }
}

function padKey(g) {
    return `${g.index}|${g.id}`;
}

function axesMoved(g, pad) {
    for (let i = 0; i < g.axes.length; i++) {
        if (Math.abs(g.axes[i] - (pad.prevAxes[i] ?? 0)) > axisActivity) return true;
    }
    return false;
}

//physical state changes of one controller -> [{ type, code }]
function readPad(gamepad, pad) {
    const events = []
    for (let i = 0; i < gamepad.buttons.length; i++) {
        const code = buttonOffset + i;
        const isPressed = gamepad.buttons[i].pressed;
        if (isPressed && !pad.buttons[code]) {
            pad.buttons[code] = true;
            events.push({ type: 'down', code })
        } else if (!isPressed && pad.buttons[code]) {
            pad.buttons[code] = false;
            events.push({ type: 'up', code })
        }
    }

    for (let i = 0; i < axisButtons.length && i < gamepad.axes.length; i++) {
        const value = gamepad.axes[i]
        let code = null;
        if (value < -axisThreshold) {
            code = buttonOffset + axisButtons[i][0]
        } else if (value > axisThreshold) {
            code = buttonOffset + axisButtons[i][1]
        }
        const held = pad.axes[i] ?? null;
        if (code === held) continue;
        if (held) events.push({ type: 'up', code: held })
        pad.axes[i] = code;
        if (code) events.push({ type: 'down', code })
    }
    return events;
}

module.exports = emitter;
