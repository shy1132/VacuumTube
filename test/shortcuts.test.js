const assert = require('node:assert/strict')
const Module = require('node:module')
const test = require('node:test')
const { getLetter } = require('../src/preload/util/shortcuts')

//loads the settings overlay's input handling with a fake document, and returns a function that presses a key
function loadSettingsInput(t, actions) {
    const originalLoad = Module._load
    const originalDocument = global.document;
    const listeners = []

    Module._load = function (request, ...rest) {
        if (request.endsWith('util/controller')) return { on() {} };
        return originalLoad.call(this, request, ...rest);
    }
    global.document = {
        addEventListener: (type, listener) => {
            if (type === 'keydown') listeners.push(listener)
        }
    }

    t.after(() => {
        Module._load = originalLoad
        global.document = originalDocument
    })

    require('../src/preload/modules/settings/input').listen(actions)

    return (e) => {
        for (const listener of listeners) {
            listener({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...e })
        }
    };
}

test('latin layouts use the letter that was typed', () => {
    assert.equal(getLetter({ key: 'm', code: 'KeyM' }), 'm')
    assert.equal(getLetter({ key: 'M', code: 'KeyM' }), 'm')
    assert.equal(getLetter({ key: 'a', code: 'KeyQ' }), 'a') //azerty
    assert.equal(getLetter({ key: 'm', code: 'Semicolon' }), 'm') //azerty
    assert.equal(getLetter({ key: 'c', code: 'KeyI' }), 'c') //dvorak
})

test('layouts for other scripts use the position of the key', () => {
    assert.equal(getLetter({ key: 'ь', code: 'KeyM' }), 'm') //russian
    assert.equal(getLetter({ key: 'С', code: 'KeyC' }), 'c') //russian, uppercase
    assert.equal(getLetter({ key: 'μ', code: 'KeyM' }), 'm') //greek
    assert.equal(getLetter({ key: 'פ', code: 'KeyP' }), 'p') //hebrew
    assert.equal(getLetter({ key: 'ش', code: 'KeyA' }), 'a') //arabic
    assert.equal(getLetter({ key: 'ж', code: 'Semicolon' }), null)
})

test('keys that are not letters are ignored', () => {
    assert.equal(getLetter({ key: 'ArrowUp', code: 'ArrowUp' }), null)
    assert.equal(getLetter({ key: '+', code: 'Equal' }), null)
    assert.equal(getLetter({ key: '\'', code: 'KeyQ' }), null) //dvorak
    assert.equal(getLetter({ key: 'ı', code: 'KeyR' }), null) //turkish f
    assert.equal(getLetter({ key: 'µ', code: 'KeyM' }), null) //altgr+m on a german layout
    assert.equal(getLetter({ key: 'Process', code: 'KeyM' }), null) //being handled by an ime
    assert.equal(getLetter({ keyCode: 16000 }), null) //custom controller key code
})

test('ctrl+o toggles the settings on a russian layout', (t) => {
    let toggles = 0;
    const press = loadSettingsInput(t, { isOpen: () => false, toggle: () => toggles++ })

    press({ key: 'щ', code: 'KeyO', ctrlKey: true })
    assert.equal(toggles, 1)

    press({ key: 'o', code: 'KeyO', ctrlKey: true })
    assert.equal(toggles, 2)

    press({ key: 'щ', code: 'KeyO', ctrlKey: false })
    assert.equal(toggles, 2)
})
