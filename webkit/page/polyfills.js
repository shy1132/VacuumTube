//what Safari 10.1 (10.10) and 11.1 (10.11) don't have yet. loaded before anything of the page's

require('./polyfills-first');
require('core-js/stable/object/from-entries');
require('core-js/stable/object/has-own');
require('core-js/stable/array/flat');
require('core-js/stable/array/flat-map');
require('core-js/stable/array/at');
require('core-js/stable/array/find-last');
require('core-js/stable/array/find-last-index');
require('core-js/stable/string/match-all');
require('core-js/stable/string/replace-all');
require('core-js/stable/string/at');
require('core-js/stable/string/trim-start');
require('core-js/stable/string/trim-end');
require('core-js/stable/promise/finally');
require('core-js/stable/promise/all-settled');
require('core-js/stable/promise/any');
require('core-js/stable/global-this');
require('core-js/stable/symbol/async-iterator');
require('core-js/stable/symbol/description');
require('core-js/stable/structured-clone');
const { ResizeObserver } = require('@juggle/resize-observer');
require('intersection-observer');
require('abortcontroller-polyfill/dist/polyfill-patch-fetch');

if (!window.ResizeObserver) window.ResizeObserver = ResizeObserver;
if (typeof window.queueMicrotask !== 'function') {
    window.queueMicrotask = function (callback) {
        if (typeof callback !== 'function') throw new TypeError('queueMicrotask needs a function');
        Promise.resolve()
            .then(callback)
            .catch(error =>
                setTimeout(() => {
                    throw error;
                })
            );
    };
}
var NativeNumberFormat = Intl.NumberFormat;
var formatsUnits = (() => {
    try {
        new NativeNumberFormat('en', { style: 'unit', unit: 'minute' });
        return true;
    } catch (error) {
        return false;
    }
})();
if (!formatsUnits) {
    const suffixes = { percent: '%', second: ' s', minute: ' min', hour: ' h', day: ' d' };
    Intl.NumberFormat = function (locales, options) {
        if (!options || options.style !== 'unit') return new NativeNumberFormat(locales, options);
        const plain = new NativeNumberFormat(locales);
        const suffix = suffixes[options.unit] !== undefined ? suffixes[options.unit] : ' ' + options.unit;
        return { format: value => plain.format(value) + suffix, resolvedOptions: () => plain.resolvedOptions() };
    };
    Intl.NumberFormat.prototype = NativeNumberFormat.prototype;
    Intl.NumberFormat.supportedLocalesOf = NativeNumberFormat.supportedLocalesOf;
}
if (!window.requestIdleCallback) {
    window.requestIdleCallback = (callback, options) => {
        const start = Date.now();
        return setTimeout(
            () => callback({ didTimeout: false, timeRemaining: () => Math.max(0, 50 - (Date.now() - start)) }),
            options && options.timeout && options.timeout < 1 ? 0 : 1
        );
    };
    window.cancelIdleCallback = id => clearTimeout(id);
}
if (window.crypto && !window.crypto.randomUUID) {
    window.crypto.randomUUID = () => {
        const b = window.crypto.getRandomValues(new Uint8Array(16));
        b[6] = (b[6] & 15) | 64;
        b[8] = (b[8] & 63) | 128;
        const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    };
}
for (const proto of [Element.prototype, Document.prototype, DocumentFragment.prototype]) {
    if (!proto.replaceChildren) {
        proto.replaceChildren = function (...nodes) {
            while (this.lastChild) this.removeChild(this.lastChild);
            if (nodes.length) this.append(...nodes);
        };
    }
}
if (!Element.prototype.toggleAttribute) {
    Element.prototype.toggleAttribute = function (name, force) {
        const has = this.hasAttribute(name);
        const want = force === undefined ? !has : !!force;
        if (want && !has) this.setAttribute(name, '');
        if (!want && has) this.removeAttribute(name);
        return want;
    };
}
