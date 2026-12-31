var bridge = require('shims/bridge-client');
function describe(value) {
    if (value instanceof Error)
        return value.stack && value.stack.indexOf(String(value.message)) === -1
            ? `${value}
${value.stack}`
            : value.stack || String(value);
    if (typeof value === 'string') return value;
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}
module.exports = () => {
    if (window !== window.top) return;
    for (const level of ['warn', 'error']) {
        const original = console[level].bind(console);
        console[level] = (...args) => {
            original(...args);
            try {
                bridge.send('log', `${level}: ${args.map(describe).join(' ').slice(0, 2e3)}`);
            } catch {}
        };
    }
    window.addEventListener('error', event => {
        bridge.send('log', `uncaught: ${event.message} (${event.filename}:${event.lineno})`);
    });
    window.addEventListener('unhandledrejection', event => {
        bridge.send('log', `unhandled rejection: ${describe(event.reason).slice(0, 2e3)}`);
    });
    const seen = new Set();
    document.addEventListener('securitypolicyviolation', event => {
        const where = event.sourceFile ? ` from ${event.sourceFile}:${event.lineNumber}` : '';
        const key = `${event.effectiveDirective} ${event.blockedURI} ${where}`;
        if (seen.has(key) || seen.size > 40) return;
        seen.add(key);
        const sample = event.sample ? ` "${event.sample}"` : '';
        bridge.send('log', `csp: ${event.effectiveDirective} blocked ${event.blockedURI || '(inline)'}${where}${sample}`);
    });
    const capabilities = navigator.mediaCapabilities;
    const nativeDecodingInfo = capabilities && capabilities.decodingInfo ? capabilities.decodingInfo.bind(capabilities) : null;
    try {
        const config = require('shims/config').get();
        const on = value => (value ? 'on' : 'off');
        const blocked = ['webm', 'vp8', 'vp9', 'av1'].filter(name => config[`h264ify_disable_${name}`]).join(' ');
        bridge.send(
            'log',
            `settings: h264ify ${on(config.h264ify)}${config.h264ify ? ` (blocks ${blocked || 'nothing'})` : ''}, prefer gpu decoding ${on(config.legacy_prefer_hardware)}, app found a hardware h.264 decoder: ${require('shims/launch-data').hardwareH264 ? 'yes' : 'no'}, limit to 30 fps ${on(config.legacy_max_30fps)}, limit to 720p ${on(config.legacy_max_720p)}, unlock resolution ${on(config.unlock_resolution)}, sponsorblock ${on(config.sponsorblock)}, adblock ${on(config.adblock)}`
        );
    } catch {}
    if (nativeDecodingInfo) {
        const ask = (label, contentType) =>
            nativeDecodingInfo({ type: 'media-source', video: { contentType, width: 1280, height: 720, bitrate: 3e6, framerate: 30 } }).then(
                info => `${label} ${info.supported ? (info.powerEfficient ? 'hardware' : 'software') : 'no'}`,
                () => `${label} unknown`
            );
        Promise.all([
            ask('h.264', 'video/mp4; codecs="avc1.4d401f"'),
            ask('vp9', 'video/webm; codecs="vp09.00.31.08"'),
            ask('av1', 'video/mp4; codecs="av01.0.05M.08"')
        ]).then(
            answers => bridge.send('log', `decoders webkit would use at 720p: ${answers.join(', ')}`),
            () => {}
        );
    }
    let last = null;
    function playbackLine() {
        const video = document.querySelector('video');
        if (!video) return 'playback: no video element';
        const quality = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
        const now = performance.now();
        let rate = '';
        if (quality && last && now > last.time && quality.totalVideoFrames >= last.total) {
            const seconds = (now - last.time) / 1e3;
            const shown = quality.totalVideoFrames - last.total;
            const dropped = quality.droppedVideoFrames - last.dropped;
            rate = `, last ${Math.round(seconds)}s: ${(shown / seconds).toFixed(1)} fps, ${dropped} dropped`;
        }
        if (quality) last = { time: now, total: quality.totalVideoFrames, dropped: quality.droppedVideoFrames };
        let format = '';
        try {
            const player = document.querySelector('.html5-video-player');
            const stats = player && player.getStatsForNerds && player.getStatsForNerds();
            if (stats) {
                const wanted = ['codecs', 'resolution', 'dims_and_frames', 'current_res', 'optimal_res', 'bandwidth_kbps', 'buffer_health_seconds'];
                format =
                    ', ' +
                    wanted
                        .filter(k => stats[k] !== undefined)
                        .map(k => `${k} ${String(stats[k]).replace(/\s+/g, ' ').slice(0, 80)}`)
                        .join(', ');
            }
        } catch {}
        const totals = quality ? `dropped ${quality.droppedVideoFrames} of ${quality.totalVideoFrames} frames` : 'no frame counts';
        return `playback: ${video.videoWidth}x${video.videoHeight}, ${totals}${rate}${format}`;
    }
    const nativeTypeCheck = window.MediaSource && window.MediaSource.isTypeSupported ? window.MediaSource.isTypeSupported.bind(window.MediaSource) : null;
    let formatsLogged = false;
    function logFormats() {
        if (formatsLogged || !nativeTypeCheck) return;
        formatsLogged = true;
        const formats = [
            ['480p30', 'avc1.4d401f', 854, 480, 30],
            ['720p30', 'avc1.4d401f', 1280, 720, 30],
            ['720p60', 'avc1.4d4020', 1280, 720, 60],
            ['1080p30', 'avc1.640028', 1920, 1080, 30],
            ['1080p60', 'avc1.64002a', 1920, 1080, 60]
        ];
        const answers = formats.map(([label, codec, w, h, fps]) => {
            const plain = nativeTypeCheck(`video/mp4; codecs="${codec}"`);
            const full = nativeTypeCheck(`video/mp4; codecs="${codec}"; width=${w}; height=${h}; framerate=${fps}`);
            const wrapped = window.MediaSource.isTypeSupported(`video/mp4; codecs="${codec}"; width=${w}; height=${h}; framerate=${fps}`);
            return `${label} ${plain ? 'yes' : 'no'}/${full ? 'yes' : 'no'}/${wrapped ? 'yes' : 'no'}`;
        });
        for (const [label, type] of [
            ['vp9', 'video/webm; codecs="vp09.00.51.08"'],
            ['av1', 'video/mp4; codecs="av01.0.05M.08"']
        ])
            answers.push(`${label} ${nativeTypeCheck(type) ? 'yes' : 'no'}/${window.MediaSource.isTypeSupported(type) ? 'yes' : 'no'}`);
        let container = '?';
        try {
            container = window.h5vcc.system.getVideoContainerSizeOverride();
        } catch {}
        bridge.send(
            'log',
            `formats (plain/with size/as the page sees it): ${answers.join(', ')}; container ${container}; window ${window.innerWidth}x${window.innerHeight} at ${window.devicePixelRatio}x`
        );
    }
    bridge.on('report-playback', () => {
        logFormats();
        bridge.send('log', playbackLine());
    });
    setInterval(() => {
        const video = document.querySelector('video');
        if (video && !video.paused && !video.ended && video.readyState > 2) {
            logFormats();
            bridge.send('log', playbackLine());
        }
    }, 6e4);
};
