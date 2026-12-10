if (location.host === 'www.youtube.com' && location.pathname === '/tv') {
    const xhrModifiers = require('./util/xhrModifiers')
    xhrModifiers.block() //it makes an xhr request pretty fast as soon as it loads, so fast that some modules don't have time to modify it...

    const fs = require('fs')
    const path = require('path')

    const isBrowseView = process.argv.includes('--vt-browse-view')
    // Keep playback, DIAL, settings, and guest-mode switching on mainView; browseView only loads browse-safe modules
    const BROWSE_VIEW_ALLOWED_MODULES = new Set([
        'adblock',
        'block-sign-in-popup',
        'controller-support',
        'css',
        'dearrow',
        'disable-direct-sign-in',
        'fix-reloads',
        'fix-voice',
        'guide-tabs',
        'hide-shorts',
        'keybinds',
        'low-memory-mode',
        'mouse',
        'no-f11',
        'pip',
        'support-webp',
        'touch-support',
        'ultrawide',
        'userstyles',
        'voice-privacy-notice'
    ])

    let modulesPath = path.join(__dirname, 'modules')
    let moduleFiles = fs.readdirSync(modulesPath, { withFileTypes: true })

    let modules = []
    for (let file of moduleFiles) {
        let moduleName;
        let modulePath;
        if (file.isDirectory()) {
            moduleName = file.name
            modulePath = path.join(modulesPath, file.name + '/index.js')
        } else if (file.name.endsWith('.js')) {
            moduleName = file.name.slice(0, -3)
            modulePath = path.join(modulesPath, file.name)
        } else {
            continue;
        }

        if (isBrowseView && !BROWSE_VIEW_ALLOWED_MODULES.has(moduleName)) continue;

        modules.push(require(modulePath))
    }

    for (let module of modules) {
        try {
            module()
        } catch (err) {
            console.error('a module experienced failure while loading', err)
        }
    }

    xhrModifiers.unblock()
}
