var bridge = require('shims/bridge-client');
module.exports = () => {
    if (window !== window.top) return;
    let last = null;
    setInterval(() => {
        let title = '';
        let playing = false;
        try {
            const player = document.querySelector('.html5-video-player');
            const state = player && player.getPlayerState ? player.getPlayerState() : -1;
            const data = player && player.getVideoData ? player.getVideoData() : null;
            if (data && (state === 1 || state === 2 || state === 3)) title = String(data.title || '');
            playing = state === 1;
        } catch {}
        const key = `${playing ? 1 : 0}${title}`;
        if (key === last) return;
        last = key;
        bridge.send('now-playing', { title, playing });
    }, 3e3);
};
