var bridge = require('shims/bridge-client');
function reloadCurrentVideo() {
    const player = document.querySelector('.html5-video-player');
    if (!player || !player.loadVideoById) return 'no player';
    const state = player.getPlayerState ? player.getPlayerState() : -1;
    if (state !== 1 && state !== 2 && state !== 3) return 'nothing playing';
    const data = (player.getVideoData && player.getVideoData()) || {};
    const videoId = data.video_id || data.videoId;
    if (!videoId) return 'no video id';
    const time = Math.max(0, Number(player.getCurrentTime && player.getCurrentTime()) || 0);
    player.loadVideoById(videoId, data.isLive ? undefined : time);
    if (state === 2) setTimeout(() => player.pauseVideo && player.pauseVideo(), 150);
    return `reloaded ${videoId} at ${Math.round(time)}s`;
}
module.exports = () => {
    if (window !== window.top) return;
    bridge.on('audio-output-changed', info => {
        let result;
        try {
            result = reloadCurrentVideo();
        } catch (err) {
            result = `reload failed: ${err && err.message}`;
        }
        bridge.send('log', `audio output is now ${(info && info.name) || 'unknown'}: ${result}`);
    });
};
