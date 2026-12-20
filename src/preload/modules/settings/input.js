//maps keyboard, controller and mouse events to overlay actions

const controller = require('../../util/controller')

let pointerActions = null;
let draggedRange = null;
let dragPointer = null;
let dragInitial = null;

function moveRange(range, clientX) {
    const rect = range.getBoundingClientRect()
    const thumb = 16; //matches .vt-range's thumb size
    let ratio = Math.max(0, Math.min(1, (clientX - rect.left - thumb / 2) / Math.max(1, rect.width - thumb)));
    if (getComputedStyle(range).direction === 'rtl') ratio = 1 - ratio;
    const min = Number(range.min), max = Number(range.max), step = Number(range.step) || 1;
    range.value = String(Math.max(min, Math.min(max, min + Math.round(ratio * (max - min) / step) * step)));
    range.dispatchEvent(new Event('input', { bubbles: true }))
}

//Register during preload, before Leanback installs its window-level handlers.
//Leanback cancels native range dragging and treats pointer presses as Enter.
//Route range pointer input here, while retaining the native input for its
//appearance, semantics, value constraints and keyboard/controller handling.
for (const type of [ 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mousemove', 'mouseup', 'click' ]) {
    window.addEventListener(type, (event) => {
        if (!pointerActions?.isOpen()) {
            draggedRange = null;
            dragPointer = null;
            return;
        }
        const range = draggedRange || event.target.closest?.('#vt-settings-overlay-root input[type="range"]');
        if (!range) return;

        if (type === 'pointerdown' && event.button === 0 && !range.disabled) {
            draggedRange = range;
            dragPointer = event.pointerId;
            dragInitial = range.value;
            pointerActions.focus?.(range.closest('.vt-focusable'))
            range.setPointerCapture(event.pointerId)
            moveRange(range, event.clientX)
        }
        event.stopImmediatePropagation()
        event.preventDefault()
        if (dragPointer !== null && event.pointerId === dragPointer) {
            if (type === 'pointermove') moveRange(range, event.clientX)
            if (type === 'pointerup' || type === 'pointercancel') {
                if (type === 'pointercancel') {
                    range.value = dragInitial;
                    range.dispatchEvent(new Event('input', { bubbles: true }))
                } else {
                    moveRange(range, event.clientX)
                }
                if (range.hasPointerCapture(dragPointer)) range.releasePointerCapture(dragPointer)
                dragPointer = null;
                if (type === 'pointerup' && range.value !== dragInitial) range.dispatchEvent(new Event('change', { bubbles: true }))
            }
        }
        if (type === 'pointerup' || type === 'pointercancel') {
            //The compatibility mouseup/click events follow in the same task.
            setTimeout(() => { if (dragPointer === null) draggedRange = null }, 0)
        }
    }, true)
}

const directions = {
    'ArrowUp': 'up',
    'ArrowDown': 'down',
    'ArrowLeft': 'left',
    'ArrowRight': 'right'
}

//leanback's key codes for controller buttons
const gamepadKeys = {
    32768: 'Enter',      //a
    32769: 'Escape',     //b
    32780: 'ArrowUp',    //dpad up
    32781: 'ArrowDown',  //dpad down
    32782: 'ArrowLeft',  //dpad left
    32783: 'ArrowRight', //dpad right

    32785: 'ArrowUp',    //left stick up
    32786: 'ArrowDown',  //left stick down
    32787: 'ArrowLeft',  //left stick left
    32788: 'ArrowRight'  //left stick right
}

/**
 * @param {object} actions - isOpen(), toggle(), close(), back(), move(direction), activate(node?), focus(node)
 * @returns {{ markOpened: () => void }} - marks the open time, so the input that opened the overlay is ignored
 */
function listen(actions) {
    pointerActions = actions;
    let openedAt = 0;

    const justOpened = () => (Date.now() - openedAt) < 100;

    const handleKey = (key) => {
        if (key === 'Escape' || key === 'Backspace') {
            actions.back()
        } else if (directions[key]) {
            actions.move(directions[key])
        } else if (key === 'Enter' || key === ' ') {
            actions.activate()
        }
    }

    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.key.toLowerCase() === 'o') {
            e.preventDefault()
            e.stopPropagation()
            actions.toggle()
        }
    }, true)

    //while the overlay is open every key is swallowed, otherwise leanback acts on it too
    for (const type of [ 'keydown', 'keyup' ]) {
        document.addEventListener(type, (e) => {
            if (!actions.isOpen()) return;

            e.preventDefault()
            e.stopPropagation()
            e.stopImmediatePropagation()

            if (type === 'keydown' && !justOpened()) handleKey(e.key)
        }, true)
    }

    document.addEventListener('click', (e) => {
        if (!actions.isOpen() || justOpened()) return;

        if (e.target.classList.contains('vt-settings-backdrop')) {
            actions.close()
            return;
        }

        const node = e.target.closest('#vt-settings-overlay-root .vt-focusable')
        if (node) actions.activate(node)
    }, true)

    controller.on('down', (e) => {
        if (!actions.isOpen() || justOpened()) return;

        const key = gamepadKeys[e.code]
        if (key) handleKey(key)
    })

    return { markOpened: () => { openedAt = Date.now() } };
}

module.exports = { listen }
