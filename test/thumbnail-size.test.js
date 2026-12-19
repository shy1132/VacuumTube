const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const test = require('node:test')
const size = require('../src/thumbnail-size')

test('thumbnail sizes use bounded 5% steps, with malformed values falling back to 100%', () => {
    for (const value of [ undefined, null, '65', NaN, Infinity, {}, [] ]) assert.equal(size.normalize(value), 100)
    for (let value = 50; value <= 100; value += 5) assert.equal(size.normalize(value), value)
    assert.equal(size.normalize(0), 50)
    assert.equal(size.normalize(200), 100)
    assert.equal(size.normalize(63), 65)
})

test('thumbnail sizing tracks native viewport changes and fully restores default styling', () => {
    const injected = []
    const removed = []
    const properties = new Map()
    const viewport = { style: { height: '38.25rem' }, matches: (selector) => selector === 'yt-virtual-list' }
    const section = {
        parentElement: { closest: () => null }, isConnected: true,
        setAttribute() {}, removeAttribute() {},
        matches: () => true,
        querySelector: () => viewport,
        style: {
            getPropertyValue: (key) => properties.get(key),
            setProperty: (key, value) => properties.set(key, value),
            removeProperty: (key) => properties.delete(key)
        }
    }
    viewport.parentElement = section;
    let onConfig, onMutation, disconnected = false;
    const modulePath = path.join(__dirname, '../src/preload/modules/thumbnail-size/index.js')
    const context = {
        module: { exports: {} }, __dirname: path.dirname(modulePath),
        document: { querySelectorAll: () => [ section ] },
        MutationObserver: class {
            constructor(callback) { onMutation = callback }
            observe() { disconnected = false }
            disconnect() { disconnected = true }
        },
        require(request) {
            if (request === 'electron') return { ipcRenderer: { on: (event, callback) => { onConfig = callback } } };
            if (request === '../../config') return { get: () => ({ thumbnail_size: 100 }) };
            if (request === '../../util/css') return { inject: (id, css) => injected.push(css), delete: (id) => removed.push(id) };
            if (request === '../../../thumbnail-size') return size;
            return require(request);
        }
    }
    vm.runInNewContext(fs.readFileSync(modulePath, 'utf-8'), context)
    context.module.exports()
    assert.deepEqual(removed, [ 'thumbnail-size' ])
    assert.equal(injected.length, 0)

    onConfig(null, { thumbnail_size: 65 })
    assert.match(injected[0], /zoom: 0\.65/)
    assert.equal(properties.get('--vt-thumbnail-viewport-height'), '38.25rem')
    onConfig(null, { thumbnail_size: 65, volume: 42 })
    assert.equal(injected.length, 1, 'unrelated updates do not rebuild the style')

    viewport.style.height = '30rem';
    onMutation([ { type: 'attributes', target: viewport } ])
    assert.equal(properties.get('--vt-thumbnail-viewport-height'), '30rem')

    onConfig(null, { thumbnail_size: 50 })
    assert.match(injected[1], /zoom: 0\.5/)
    onConfig(null, { thumbnail_size: 100 })
    assert.equal(disconnected, true)
    assert.equal(properties.size, 0)
    assert.equal(removed.length, 2)
})
