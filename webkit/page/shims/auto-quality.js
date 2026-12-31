var bridge = require('shims/bridge-client');
var configManager = require('shims/config');
module.exports = () => {
    if (window !== window.top) return;
    let last = null;
    let slow = 0;
    setInterval(() => {
        const video = document.querySelector('video');
        const player = document.querySelector('.html5-video-player');
        if (!video || !player || video.paused || video.ended || video.readyState < 3 || !video.getVideoPlaybackQuality) {
            last = null;
            slow = 0;
            return;
        }
        const quality = video.getVideoPlaybackQuality();
        const now = performance.now();
        const sample = { time: now, total: quality.totalVideoFrames, src: video.currentSrc };
        const previous = last;
        last = sample;
        if (!previous || previous.src !== sample.src || sample.total < previous.total) return;
        let nominal = 30;
        try {
            const res = String((player.getStatsForNerds && player.getStatsForNerds().resolution) || '');
            const match = res.match(/@(\d+)/);
            if (match) nominal = Number(match[1]);
        } catch {}
        const fps = (sample.total - previous.total) / ((sample.time - previous.time) / 1e3);
        slow = fps < nominal * 0.75 ? slow + 1 : 0;
        if (slow < 2) return;
        slow = 0;
        const config = configManager.get();
        let change = null;
        if (nominal > 31 && !config.legacy_max_30fps) change = { legacy_max_30fps: true };
        else if (video.videoHeight > 720 && !config.legacy_max_720p) change = { legacy_max_720p: true };
        if (!change) return;
        configManager.set(change);
        bridge.send(
            'log',
            `this Mac shows ${fps.toFixed(1)} of ${nominal} fps at ${video.videoWidth}x${video.videoHeight}: turned on ${Object.keys(change)[0] === 'legacy_max_30fps' ? 'Limit to 30 fps' : 'Limit to 720p'}`
        );
        try {
            const data = player.getVideoData();
            const time = Math.max(0, Number(player.getCurrentTime()) || 0);
            if (data && data.video_id) player.loadVideoById(data.video_id, data.isLive ? undefined : time);
        } catch {}
    }, 1e4);
};
