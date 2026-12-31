//title, picture and buttons for control center, the media keys and headphones, through webkit's own media session
const bridge = require('shims/bridge-client');
const player = () => document.querySelector('.html5-video-player');

module.exports = () => {
    if (window !== window.top || !navigator.mediaSession) return;
    const session = navigator.mediaSession;
    let own = null;

    const seek = by => player()?.seekTo?.(Math.max(0, player().getCurrentTime() + by), true);
    //leanback replaces the ones it handles itself
    for (const [action, run] of Object.entries({
        play: () => player()?.playVideo?.(),
        pause: () => player()?.pauseVideo?.(),
        seekbackward: e => seek(-(e.seekOffset || 10)),
        seekforward: e => seek(e.seekOffset || 10),
        seekto: e => player()?.seekTo?.(e.seekTime, true),
        previoustrack: () => player()?.previousVideo?.(),
        nexttrack: () => player()?.nextVideo?.()
    })) {
        try {
            session.setActionHandler(action, run);
        } catch {} //one that this webkit doesn't know
    }

    function update(e) {
        if (!(e.target instanceof HTMLVideoElement)) return;
        const { video_id: id, title, author } = player()?.getVideoData?.() || {};
        const ended = e.type === 'emptied' || e.type === 'ended';
        bridge.send('now-playing', { title: ended ? '' : title || '', playing: e.type === 'playing' });
        if (ended || !title || (session.metadata && session.metadata !== own) || own?.title === title) return;
        own = new MediaMetadata({ title, artist: author || '', artwork: [{ src: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, sizes: '480x360', type: 'image/jpeg' }] });
        session.metadata = own;
    }
    for (const type of ['playing', 'pause', 'ended', 'emptied']) window.addEventListener(type, update, true);
};
