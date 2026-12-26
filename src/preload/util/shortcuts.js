//shared util for VacuumTube's shortcuts

function isSettingsOpen() {
    let root = document.getElementById('vt-settings-overlay-root')
    return !!root && !root.classList.contains('vt-settings-hidden');
}

//whether a keydown should trigger a shortcut
function isShortcutKey(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    return !isSettingsOpen();
}

//the lowercase latin letter of a key event, or null if it isn't one
//layouts for other scripts (cyrillic, greek, etc) don't produce latin letters, so those use the letter at the same position on a us keyboard
function getLetter(e) {
    if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
    if (!e.key || /^[\p{Script=Latin}\p{Script=Common}]/u.test(e.key)) return null; //named keys, accented letters, digits, punctuation

    return /^Key([A-Z])$/.exec(e.code)?.[1].toLowerCase() ?? null;
}

module.exports = {
    getLetter,
    isShortcutKey,
    isSettingsOpen
}