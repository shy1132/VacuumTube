// Shared DOM, key-guard, localization, and feedback helpers for the PiP preload modules.

const { isSettingsOpen } = require('../../util/shortcuts')

const DEFAULT_CORNER_LABELS = {
    'bottom-right': 'Bottom Right',
    'top-right': 'Top Right',
    'top-left': 'Top Left',
    'bottom-left': 'Bottom Left'
}

const BACK_KEYS = new Set([ 'Escape', 'Backspace', 'BrowserBack' ])
const BACK_KEY_CODES = new Set([ 27, 8, 32769 ])
const SELECT_KEY_CODES = new Set([ 13, 32768 ])

const OVERLAY_SELECTORS = [
    'ytlr-overlay-panel',
    'ytlr-confirm-dialog-renderer',
    'ytlr-dialog-renderer',
    'ytlr-overlay-section-renderer',
    'ytlr-multi-page-menu-renderer',
    'ytlr-action-panel-renderer',
    'ytlr-engagement-panel-section-list-renderer',
    'ytlr-transport-controls-renderer',
    'ytlr-watch-metadata'
]

const BELOW_PLAYER_SHELF_SELECTORS = [
    'ytlr-watch-next-shelf',
    'ytlr-below-player-section-renderer',
    'ytlr-pivot-shelf-renderer',
    'ytlr-watch-default ytlr-horizontal-list-renderer',
    'ytlr-watch-default ytlr-section-list-renderer',
    'ytlr-watch-default ytlr-shelf-renderer'
]

const FOCUSED_CONTROL_SELECTORS = [
    'ytlr-transport-controls-renderer',
    'ytlr-progress-bar',
    'ytlr-scrubber-bar',
    '[role="slider"]',
    ...BELOW_PLAYER_SHELF_SELECTORS
]

// Track keys swallowed on keydown so matching keypress/keyup never leak to Leanback
const swallowedKeys = new Map()
let ignoreStrayKeyUpUntil = 0;

function keyToken(e) {
    return e?.keyCode ? `c:${e.keyCode}` : `k:${(e?.key || '').toLowerCase()}`;
}

function swallowKeyEvent(e) {
    e.preventDefault()
    e.stopImmediatePropagation()
    swallowedKeys.set(keyToken(e), Date.now() + 1500)
}

function setIgnoreStrayKeyUp(ms = 250) {
    ignoreStrayKeyUpUntil = Date.now() + ms;
}

function installSwallowedKeyGuards(target = window) {
    target.addEventListener('keypress', (e) => {
        const exp = swallowedKeys.get(keyToken(e))
        if (exp && Date.now() <= exp) {
            e.preventDefault()
            e.stopImmediatePropagation()
        }
    }, true)

    target.addEventListener('keyup', (e) => {
        const now = Date.now()
        const tok = keyToken(e)
        const exp = swallowedKeys.get(tok)
        if (exp) {
            swallowedKeys.delete(tok)
            if (now <= exp) {
                e.preventDefault()
                e.stopImmediatePropagation()
                return;
            }
        }
        // Absorb stray keyup leaking across a mainView <-> browseView focus switch
        if (now < ignoreStrayKeyUpUntil) {
            e.preventDefault()
            e.stopImmediatePropagation()
        }
    }, true)
}

function isBackKey(e) {
    return !!e && (BACK_KEYS.has(e.key) || BACK_KEY_CODES.has(e.keyCode));
}

function isSelectKey(e) {
    return !!e && (e.key === 'Enter' || SELECT_KEY_CODES.has(e.keyCode));
}

function getCurrentVideoId() {
    try {
        const player = document.querySelector('.html5-video-player')
        const data = player?.getVideoData?.()
        if (data?.video_id) return data.video_id;
        if (data?.videoId) return data.videoId;
    } catch {}
    try {
        const uri = window.yt?.player?.utils?.videoElement_?.baseURI || ''
        const m = uri.match(/[?&]v=([A-Za-z0-9_-]{11})/)
        if (m) return m[1];
    } catch {}
    const hash = location.hash || ''
    const m2 = hash.match(/[?&]v=([A-Za-z0-9_-]{11})/)
    return m2 ? m2[1] : null;
}

function isElementEffectivelyVisible(el, minWidth = 20, minHeight = 20) {
    if (!el) return false;
    const r = el.getBoundingClientRect()
    if (r.width <= minWidth || r.height <= minHeight) return false;
    const vw = window.innerWidth || document.documentElement?.clientWidth || Infinity;
    const vh = window.innerHeight || document.documentElement?.clientHeight || Infinity;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) return false;

    let cur = el;
    while (cur && cur.nodeType === 1) {
        const st = getComputedStyle(cur)
        if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) <= 0.05) {
            return false;
        }
        cur = cur.parentElement;
    }
    return true;
}

function isOnWatchPage() {
    const bodyClasses = document.body?.classList;
    if (bodyClasses?.contains('WEB_PAGE_TYPE_BROWSE') || bodyClasses?.contains('WEB_PAGE_TYPE_SEARCH')) {
        return false;
    }
    if (bodyClasses?.contains('WEB_PAGE_TYPE_WATCH') || bodyClasses?.contains('WEB_PAGE_TYPE_SHORTS')) {
        return true;
    }
    const hash = (location.hash || '').toLowerCase()
    if (hash.includes('/watch') || hash.includes('watch?')) return true;
    const watch = document.querySelector('ytlr-watch-default')
    if (watch) {
        const r = watch.getBoundingClientRect()
        const st = getComputedStyle(watch)
        if (r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.05) {
            return true;
        }
    }
    return false;
}

function isTypingOrSearchPage() {
    const el = document.activeElement
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) {
        return true;
    }
    if (document.body?.classList?.contains('WEB_PAGE_TYPE_SEARCH')) return true;
    const hash = (location.hash || '').toLowerCase()
    if (hash.includes('/search')) return true;
    const kb = document.querySelector('ytlr-keyboard-renderer, ytlr-search-keyboard')
    return isElementEffectivelyVisible(kb, 1, 1);
}

function hasBlockingOverlayOpen() {
    if (isSettingsOpen()) return true;

    for (const sel of OVERLAY_SELECTORS) {
        for (const node of document.querySelectorAll(sel)) {
            if (isElementEffectivelyVisible(node)) return true;
        }
    }

    // Respect Back when focus sits inside the transport HUD, scrubber, or below-player shelf
    const activeEl = document.activeElement
    for (const sel of FOCUSED_CONTROL_SELECTORS) {
        if (activeEl?.closest?.(sel)) return true;
        const focused = document.querySelector(`${sel}.zylon-focus, ${sel} .zylon-focus`)
        if (focused && isElementEffectivelyVisible(focused, 1, 1)) return true;
    }

    // Also avoid hijacking Back while a below-player shelf is scrolled into view
    const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
    const shelves = document.querySelectorAll(BELOW_PLAYER_SHELF_SELECTORS.join(', '))
    for (const shelf of shelves) {
        const r = shelf.getBoundingClientRect()
        if (r.top < vh - 20 && r.bottom > 20 && isElementEffectivelyVisible(shelf)) {
            return true;
        }
    }

    return false;
}

function isActivelyPlayingVideo() {
    if (!isOnWatchPage()) return false;
    const video = document.querySelector('video')
    if (!video) return false;
    return video.readyState >= 2 && !video.ended && video.currentTime > 0 && !video.paused;
}

function hasActiveWatchVideo() {
    if (!isOnWatchPage()) return false;
    const video = document.querySelector('video')
    if (!video) return false;
    return video.readyState >= 2 && !video.ended;
}

function createDefaultLabels() {
    return {
        title: 'Miniplayer (PiP)',
        noVideo: 'Start a video first to use Miniplayer',
        moved: 'Moved to {corner}',
        expandBtn: 'Expand',
        moveBtn: 'Corner',
        closeBtn: '✕',
        expandHint: 'Sidebar "Return to video" · Back · Click to expand',
        browseHint: 'PiP active · Select a video · Sidebar "Return to video" or Back to maximize',
        returnToVideo: 'Return to video',
        pipPrefix: 'PiP: ',
        corners: { ...DEFAULT_CORNER_LABELS }
    };
}

function applyLocaleToLabels(labels, loc) {
    const pipLoc = loc?.settings?.features?.settings?.pip
    if (!pipLoc) return labels;
    if (pipLoc.title) labels.title = pipLoc.title;
    if (pipLoc.no_video_toast) labels.noVideo = pipLoc.no_video_toast;
    if (pipLoc.moved_toast) labels.moved = pipLoc.moved_toast;
    if (pipLoc.expand_button) labels.expandBtn = pipLoc.expand_button;
    if (pipLoc.corner_button) labels.moveBtn = pipLoc.corner_button;
    if (pipLoc.expand_hint) labels.expandHint = pipLoc.expand_hint;
    if (pipLoc.browse_hint) labels.browseHint = pipLoc.browse_hint;
    if (pipLoc.return_to_video) labels.returnToVideo = pipLoc.return_to_video;
    if (pipLoc.pip_prefix !== undefined) labels.pipPrefix = pipLoc.pip_prefix;
    if (pipLoc.corners) labels.corners = { ...DEFAULT_CORNER_LABELS, ...pipLoc.corners }
    return labels;
}

function loadPipLabels(onUpdate, provider) {
    const labels = createDefaultLabels()
    const locProvider = provider || require('../../util/localeProvider')

    const existing = locProvider.getLocale?.()
    if (existing) {
        applyLocaleToLabels(labels, existing)
        onUpdate?.(labels)
    } else {
        locProvider.waitUntilAvailable().then(() => {
            applyLocaleToLabels(labels, locProvider.getLocale?.())
            onUpdate?.(labels)
        }).catch(() => {})
    }

    return labels;
}

function cycleCornerWithFeedback(ipcRenderer, labels, onFeedback) {
    return ipcRenderer.invoke('pip-cycle-corner').then((state) => {
        if (state?.corner && onFeedback) {
            const cornerName = labels.corners?.[state.corner] || state.corner;
            onFeedback(labels.moved.replace('{corner}', cornerName))
        }
        return state;
    }).catch(() => null);
}

module.exports = {
    DEFAULT_CORNER_LABELS,
    swallowKeyEvent,
    setIgnoreStrayKeyUp,
    installSwallowedKeyGuards,
    isBackKey,
    isSelectKey,
    getCurrentVideoId,
    isOnWatchPage,
    isTypingOrSearchPage,
    isElementEffectivelyVisible,
    hasBlockingOverlayOpen,
    isActivelyPlayingVideo,
    hasActiveWatchVideo,
    loadPipLabels,
    cycleCornerWithFeedback
}
