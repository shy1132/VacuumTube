//what the menus and the toolbar ask for
const bridge = require('shims/bridge-client');

module.exports = () => {
    if (window !== window.top) return;
    bridge.on('toggle-settings', () => window.vtToggleSettingsOverlay?.());
    bridge.on('toggle-picture-in-picture', () => {
        const video = document.querySelector('video');
        if (!video?.webkitSupportsPresentationMode?.('picture-in-picture') || video.readyState < 1) return;
        video.disablePictureInPicture = false;
        video.webkitSetPresentationMode(video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
    });
};
