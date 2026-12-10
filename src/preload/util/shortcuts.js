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

function isPrimaryModifier(e, platform = process.platform) {
    if (!e || e.altKey) return false;
    if (platform === 'darwin') {
        return !!(e.metaKey || e.ctrlKey) && !(e.metaKey && e.ctrlKey);
    }
    return !!e.ctrlKey && !e.metaKey;
}

module.exports = {
    isShortcutKey,
    isSettingsOpen,
    isPrimaryModifier
}
