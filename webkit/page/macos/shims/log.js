//warnings and errors of the page, and what the player is doing, into the app's log
const bridge = require('shims/bridge-client');

const describe = value => (value instanceof Error ? `${value}\n${value.stack || ''}` : typeof value === 'string' ? value : JSON.stringify(value) || String(value));

module.exports = () => {
    if (window !== window.top) return;
    for (const level of ['warn', 'error']) {
        const original = console[level].bind(console);
        console[level] = (...args) => {
            original(...args);
            try {
                bridge.send('log', `${level}: ${args.map(describe).join(' ').slice(0, 2000)}`);
            } catch {} //something that can't be turned into text
        };
    }
    window.addEventListener('error', e => bridge.send('log', `uncaught: ${e.message} (${e.filename}:${e.lineno})`));
    window.addEventListener('unhandledrejection', e => bridge.send('log', `unhandled rejection: ${describe(e.reason).slice(0, 2000)}`));

    let last = null;
    const playback = () => {
        const video = document.querySelector('video');
        if (!video || video.paused || video.readyState < 3) return (last = null);
        const { totalVideoFrames: total, droppedVideoFrames: dropped } = video.getVideoPlaybackQuality();
        const now = performance.now();
        const codecs = document.querySelector('.html5-video-player')?.getStatsForNerds?.()?.codecs || '';
        const rate = last && total >= last.total ? `${(((total - last.total) * 1000) / (now - last.now)).toFixed(1)} fps, ` : '';
        last = { now, total };
        bridge.send('log', `playback: ${video.videoWidth}x${video.videoHeight}, ${rate}${dropped} of ${total} frames dropped ${codecs}`);
    };
    //once shortly after a video starts, then every 5 minutes. nothing runs while no video plays
    let timer = null;
    window.addEventListener('playing', () => {
        clearInterval(timer);
        setTimeout(playback, 5000);
        setTimeout(playback, 15000);
        timer = setInterval(playback, 300000);
    }, true);
    for (const type of ['pause', 'ended', 'emptied']) window.addEventListener(type, () => clearInterval(timer), true);
};
