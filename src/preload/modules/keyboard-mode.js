//makes searching with a physical keyboard work like on desktop (if enabled)
//leanback expects a remote, so it ignores typing outside of search, loses the first key after a click, and makes enter press the highlighted on-screen key

const configManager = require('../config')
const functions = require('../util/functions')
const rcMod = require('../util/resolveCommandModifiers')
const shortcuts = require('../util/shortcuts')

module.exports = () => {
    const config = configManager.get()

    let typing = false; //whether the last input was typing, rather than navigating
    let pendingKeys = null; //keys typed while search is opening
    let blockedKey = null; //leanback also acts on keyup, so that has to be blocked too

    const isSearchOpen = () => {
        return document.querySelector('ytlr-search-keyboard')?.getBoundingClientRect().width > 0;
    }

    const isBrowsing = () => {
        return document.body.classList.contains('WEB_PAGE_TYPE_BROWSE') && !document.activeElement.closest('[role="dialog"]');
    }

    const getTypedText = () => {
        return document.querySelector('ytlr-search-text-box')?.__instance?.props?.searchQuery?.userInput;
    }

    const search = (query) => {
        rcMod.resolveCommand({ searchEndpoint: { query } })
    }

    const pressKey = (key, keyCode) => {
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true }))
        document.activeElement.dispatchEvent(new KeyboardEvent('keyup', { key, keyCode, bubbles: true }))
    }

    const blockKey = (e) => {
        e.stopImmediatePropagation()
        blockedKey = e.key;
    }

    //leanback uses up the first key after a click to leave mouse mode, so give it one that does nothing
    const leaveMouseMode = () => pressKey('', 16)

    const openSearch = async () => {
        pendingKeys = []
        search('')

        await functions.waitForCondition(isSearchOpen)

        leaveMouseMode()
        pendingKeys.forEach((e) => pressKey(e.key, e.keyCode))
        pendingKeys = null;
        typing = true;
    }

    window.addEventListener('pointerdown', () => {
        typing = false;
    }, true)

    window.addEventListener('keydown', (e) => {
        if (!config.keyboard_mode || !e.isTrusted || !shortcuts.isShortcutKey(e)) return;

        const isCharacter = e.key.length === 1;

        if (isCharacter && e.key !== ' ' && !pendingKeys && isBrowsing()) openSearch()

        if (pendingKeys) {
            blockKey(e)
            if (isCharacter) pendingKeys.push(e)
            return;
        }

        if (!isSearchOpen() || e.key === 'Shift') return;

        if (isCharacter) leaveMouseMode()

        if (e.key === 'Enter' && typing && getTypedText()) {
            blockKey(e)
            search(getTypedText())
        }

        typing = isCharacter || e.key === 'Backspace';
    }, true)

    window.addEventListener('keyup', (e) => {
        if (!e.isTrusted || e.key !== blockedKey) return;

        e.stopImmediatePropagation()
        blockedKey = null;
    }, true)
}