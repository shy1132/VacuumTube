//takes the place of src/preload/index.js: the same modules, on top of the shims that stand in for electron and node

if (!navigator.clipboard || !navigator.clipboard.writeText) {
    //safari 13.1
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
            writeText: async text => {
                const area = document.createElement('textarea');
                area.value = String(text);
                area.style.cssText = 'position:fixed;opacity:0';
                document.body.appendChild(area);
                area.select();
                const copied = document.execCommand('copy');
                area.remove();
                if (!copied) throw new Error('copy refused');
            }
        }
    });
}
if (location.host === 'www.youtube.com' && location.pathname === '/tv') {
    try {
        require('shims/native-console')();
    } catch (err) {
        console.error('[legacy] failed to hook the console', err);
    }
    try {
        require('shims/layout').install();
    } catch (err) {
        console.error('[legacy] failed to set up the layout fallback', err);
    }
    try {
        require('shims/inline-style')();
    } catch (err) {
        console.error('[legacy] failed to set up inline styles', err);
    }
    if (__SYSTEM_WEBKIT__)
        try {
            require('shims/flex-gap')();
            require('shims/system-codecs')();
            require('shims/system-boot')();
        } catch (err) {
            console.error('[legacy] failed to set up for this webkit', err);
        }
    try {
        require('shims/identity')();
    } catch (err) {
        console.error('[legacy] failed to apply identity', err);
    }
    const xhrModifiers = require('preload/util/xhrModifiers');
    xhrModifiers.block();
    const modules = require('generated/modules'); //every module of src/preload/modules, see bundle.js
    for (const [name, load] of modules) {
        try {
            load()();
        } catch (err) {
            console.error('a module experienced failure while loading', name, err);
        }
    }
    for (const [name, load] of [
        ['framerate-cap', () => require('shims/framerate-cap')],
        ['audio-route', () => require('shims/native-audio-route')],
        ['now-playing', () => require('shims/native-now-playing')],
        ['auto-quality', () => require('shims/auto-quality')]
    ]) {
        try {
            load()();
        } catch (err) {
            console.error('a legacy module failed while loading', name, err);
        }
    }
    xhrModifiers.unblock();
}
