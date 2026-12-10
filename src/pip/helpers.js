// Pure, Electron-free helpers shared by the PiP controller, preload modules, and settings UI.

const PIP_CORNERS = [ 'bottom-right', 'top-right', 'top-left', 'bottom-left' ]
const PIP_SIZES = [ 25, 30, 35, 40 ]
const DEFAULT_MARGIN = 28
const DEFAULT_IDLE_TEARDOWN_MS = 3 * 60 * 1000
const MIN_SIZE_PERCENT = PIP_SIZES[0]
const MAX_SIZE_PERCENT = PIP_SIZES[PIP_SIZES.length - 1]
const UNSAFE_KEYS = new Set([ '__proto__', 'constructor', 'prototype' ])

function isFeatureEnabled(cfg) {
    return cfg?.features_enabled === true && cfg?.pip_feature === true;
}

function normalizeCorner(corner) {
    return PIP_CORNERS.includes(corner) ? corner : 'bottom-right';
}

function normalizeSizePercent(sizePercent) {
    const num = Number(sizePercent)
    if (!Number.isFinite(num)) return 30;
    return Math.min(MAX_SIZE_PERCENT, Math.max(MIN_SIZE_PERCENT, Math.round(num)));
}

function nextCorner(corner) {
    const idx = PIP_CORNERS.indexOf(normalizeCorner(corner))
    return PIP_CORNERS[(idx + 1) % PIP_CORNERS.length];
}

function computePipBounds(contentWidth, contentHeight, options = {}) {
    const w = Math.max(1, Math.floor(Number(contentWidth) || 0))
    const h = Math.max(1, Math.floor(Number(contentHeight) || 0))
    const corner = normalizeCorner(options.corner)
    const sizePercent = normalizeSizePercent(options.sizePercent)
    const rawMargin = Number(options.margin)
    const requestedMargin = Number.isFinite(rawMargin) ? Math.max(0, Math.floor(rawMargin)) : DEFAULT_MARGIN;

    let pipW = Math.max(1, Math.round((w * sizePercent) / 100))
    let pipH = Math.max(1, Math.round((pipW * 9) / 16))

    // Clamp inside content bounds while preserving 16:9 aspect ratio as closely as possible
    const maxW = Math.max(1, Math.min(w, Math.max(Math.min(160, w), w - requestedMargin * 2)))
    const maxH = Math.max(1, Math.min(h, Math.max(Math.min(90, h), h - requestedMargin * 2)))
    if (pipW > maxW) {
        pipW = maxW;
        pipH = Math.max(1, Math.round((pipW * 9) / 16))
    }
    if (pipH > maxH) {
        pipH = maxH;
        pipW = Math.max(1, Math.round((pipH * 16) / 9))
    }

    pipW = Math.max(1, Math.min(w, pipW))
    pipH = Math.max(1, Math.min(h, pipH))

    const margin = Math.max(0, Math.min(
        requestedMargin,
        Math.floor((w - pipW) / 2),
        Math.floor((h - pipH) / 2)
    ))

    const x = corner.endsWith('left') ? margin : Math.max(0, w - pipW - margin)
    const y = corner.startsWith('top') ? margin : Math.max(0, h - pipH - margin)

    return { x, y, width: pipW, height: pipH };
}

function walkCommands(command, maxNodes = 250) {
    if (!command || typeof command !== 'object') return [];
    const seen = new Set([ command ])
    const queue = [ command ]
    for (let i = 0; i < queue.length && queue.length < maxNodes; i++) {
        const nested = queue[i]?.commandExecutorCommand?.commands
        if (Array.isArray(nested)) {
            for (const child of nested) {
                if (queue.length >= maxNodes) break;
                if (child && typeof child === 'object' && !seen.has(child)) {
                    seen.add(child)
                    queue.push(child)
                }
            }
        }
    }
    return queue;
}

function clonePlainData(value, depth = 0) {
    if (depth > 8 || value === null || value === undefined) return undefined;
    const t = typeof value;
    if (t === 'string' || t === 'number' || t === 'boolean') return value;
    if (Array.isArray(value)) {
        return value.map((v) => clonePlainData(v, depth + 1)).filter((v) => v !== undefined);
    }
    if (t === 'object') {
        const out = {}
        for (const [ k, v ] of Object.entries(value)) {
            if (k === 'clickTrackingParams' || k === 'loggingContext' || UNSAFE_KEYS.has(k)) continue;
            const cloned = clonePlainData(v, depth + 1)
            if (cloned !== undefined) out[k] = cloned;
        }
        return out;
    }
    return undefined;
}

function extractWatchCommand(command) {
    for (const cmd of walkCommands(command)) {
        if (cmd.watchEndpoint?.videoId) {
            // Preserve plain watchEndpoint fields (resume position, playlist context, params)
            const cloned = clonePlainData(cmd.watchEndpoint) || {}
            cloned.videoId = String(cmd.watchEndpoint.videoId)
            if (typeof cloned.startTimeSeconds === 'string' && /^\d+(\.\d+)?$/.test(cloned.startTimeSeconds)) {
                cloned.startTimeSeconds = Number(cloned.startTimeSeconds)
            }
            return { watchEndpoint: cloned };
        }
        if (cmd.reelWatchEndpoint?.videoId) {
            return { watchEndpoint: { videoId: String(cmd.reelWatchEndpoint.videoId) } };
        }
    }
    return null;
}

function isShortsPivotCommand(command) {
    for (const cmd of walkCommands(command)) {
        const reel = cmd.reelWatchEndpoint
        if (!reel) continue;
        if (!reel.videoId || reel.watchEndpointSource === 'REEL_WATCH_ENDPOINT_SOURCE_SHORTS_PIVOT_BAR') {
            return true;
        }
    }
    return false;
}

function isReelWatchCommand(command) {
    for (const cmd of walkCommands(command)) {
        if (cmd.reelWatchEndpoint?.videoId) return true;
    }
    return false;
}

function containsExitAppCommand(node, maxNodes = 250) {
    if (!node || typeof node !== 'object') return false;
    const seen = new Set([ node ])
    const stack = [ node ]
    let visited = 0;
    while (stack.length > 0 && visited < maxNodes) {
        const cur = stack.pop()
        if (!cur || typeof cur !== 'object') continue;
        visited++;
        if (cur.signalAction?.signal === 'EXIT_APP') return true;
        if (cur.identityActionContext?.eventTrigger === 'ACCOUNT_EVENT_TRIGGER_ON_EXIT') return true;
        const children = Array.isArray(cur) ? cur : Object.values(cur)
        for (const item of children) {
            if (item && typeof item === 'object' && !seen.has(item)) {
                seen.add(item)
                stack.push(item)
            }
        }
    }
    return false;
}

function injectReturnToVideoGuideItem(guideJson, label = 'Return to video') {
    if (!guideJson || !Array.isArray(guideJson.items) || guideJson.items.length === 0) return guideJson;

    const sections = guideJson.items.filter((entry) => Array.isArray(entry?.guideSectionRenderer?.items))
    if (sections.length === 0) return guideJson;

    const alreadyPresent = sections.some((section) =>
        section.guideSectionRenderer.items.some((item) =>
            item?.guideEntryRenderer?.navigationEndpoint?.signalAction?.signal === 'VT_PIP_EXPAND'
        )
    )
    if (alreadyPresent) return guideJson;

    const targetSection = sections.find((section) =>
        section.guideSectionRenderer.items.some((item) => {
            const iconType = item?.guideEntryRenderer?.icon?.iconType;
            return iconType === 'WHAT_TO_WATCH' || iconType === 'SEARCH';
        })
    ) || sections[0];

    targetSection.guideSectionRenderer.items.unshift({
        guideEntryRenderer: {
            navigationEndpoint: {
                signalAction: { signal: 'VT_PIP_EXPAND' }
            },
            icon: { iconType: 'PLAY_ARROW' },
            formattedTitle: {
                simpleText: label
            }
        }
    })
    return guideJson;
}

module.exports = {
    PIP_CORNERS,
    PIP_SIZES,
    DEFAULT_MARGIN,
    DEFAULT_IDLE_TEARDOWN_MS,
    isFeatureEnabled,
    normalizeCorner,
    normalizeSizePercent,
    nextCorner,
    computePipBounds,
    walkCommands,
    clonePlainData,
    extractWatchCommand,
    isShortsPivotCommand,
    isReelWatchCommand,
    containsExitAppCommand,
    injectReturnToVideoGuideItem
}
