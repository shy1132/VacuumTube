var bridge = require('shims/bridge-client');
var LAYOUT_WIDTH = 1280;
var LAYOUT_HEIGHT = 720;
var fallbackScale = 1;
var overridden = false;
var zoom = 1;
var nativeRatio = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio') || Object.getOwnPropertyDescriptor(Window.prototype, 'devicePixelRatio');
var realRatio = () => (nativeRatio && nativeRatio.get ? nativeRatio.get.call(window) : 1);
function applyTvMetrics() {
    const tv = zoom < 1;
    try {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => (tv ? Math.max(1, Math.round(realRatio() / zoom)) : realRatio()) });
    } catch {}
    for (const [name, inner] of [
        ['width', 'innerWidth'],
        ['height', 'innerHeight'],
        ['availWidth', 'innerWidth'],
        ['availHeight', 'innerHeight']
    ]) {
        try {
            const native = Object.getOwnPropertyDescriptor(Screen.prototype, name);
            Object.defineProperty(window.screen, name, { configurable: true, get: () => (tv ? window[inner] : native.get.call(window.screen)) });
        } catch {}
    }
}
var realInner = {
    width: Object.getOwnPropertyDescriptor(window, 'innerWidth') || null,
    height: Object.getOwnPropertyDescriptor(window, 'innerHeight') || null
};
function realSize(name) {
    const d = realInner[name];
    if (d && d.get) return d.get.call(window);
    return name === 'width' ? document.documentElement.clientWidth : document.documentElement.clientHeight;
}
function applyFallback(scale) {
    const root = document.documentElement;
    if (!root) return;
    fallbackScale = scale < 1 ? scale : 1;
    if (fallbackScale < 1) {
        root.style.width = LAYOUT_WIDTH + 'px';
        root.style.height = LAYOUT_HEIGHT + 'px';
        root.style.transformOrigin = '0 0';
        root.style.transform = `scale(${fallbackScale})`;
        root.style.overflow = 'hidden';
        if (!overridden) {
            try {
                Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => LAYOUT_WIDTH });
                Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => LAYOUT_HEIGHT });
                overridden = true;
            } catch (err) {
                console.warn('[legacy] could not report the scaled layout size to the page', err);
            }
        }
    } else {
        for (const p of ['width', 'height', 'transformOrigin', 'transform', 'overflow']) root.style[p] = '';
        if (overridden) {
            for (const name of ['width', 'height']) {
                const key = name === 'width' ? 'innerWidth' : 'innerHeight';
                if (realInner[name]) Object.defineProperty(window, key, realInner[name]);
                else delete window[key];
            }
            overridden = false;
        }
    }
    window.dispatchEvent(new Event('resize'));
}
module.exports = {
    install: () => {
        if (window !== window.top) return;
        Object.defineProperty(window, '__vtRealInnerWidth', { value: () => realSize('width'), enumerable: false });
        bridge.on('layout-zoom', payload => {
            zoom = Number(payload && payload.zoom) || 1;
            applyTvMetrics();
        });
        bridge.on('layout-scale', payload => {
            const scale = Number(payload && payload.scale) || 1;
            if (scale >= 1 && fallbackScale >= 1) return;
            if (document.documentElement) applyFallback(scale);
            else document.addEventListener('DOMContentLoaded', () => applyFallback(scale), { once: true });
        });
    },
    //the window's size in device pixels, whichever way the page is scaled
    windowSize: () => {
        const ratio = realRatio() || 1;
        if (fallbackScale < 1) return { width: LAYOUT_WIDTH * fallbackScale * ratio, height: LAYOUT_HEIGHT * fallbackScale * ratio };
        return { width: realSize('width') * ratio, height: realSize('height') * ratio };
    }
};
