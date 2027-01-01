//takes the place of src/preload/index.js on current versions of macos: the same modules, on top of the shims that stand in for electron and node

if (location.host === 'www.youtube.com' && location.pathname === '/tv') {
    const run = (name, load) => {
        try {
            load()();
        } catch (err) {
            console.error('failed to load', name, err);
        }
    };

    run('log', () => require('shims/log'));
    run('codecs', () => require('shims/codecs'));
    run('system-boot', () => require('shims/system-boot'));
    run('identity', () => require('shims/identity'));

    const xhrModifiers = require('preload/util/xhrModifiers');
    xhrModifiers.block();
    for (const [name, load] of require('generated/modules')) run(name, load); //every module of src/preload/modules, see bundle.js
    run('media-session', () => require('shims/media-session'));
    run('menu-commands', () => require('shims/menu-commands'));
    xhrModifiers.unblock();
} else {
    delete window.__vtLaunchData; //the sign-in page and frames of other sites have no use for the settings or this mac's name
}
