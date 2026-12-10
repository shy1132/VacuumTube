//youtube sends the subscriptions feed already split into rows of 3 videos, so when the ui is scaled down there's empty space next to each row.
//this regroups the rows so they hold as many videos as fit at the current scale (4 at 75%, 6 at 50%)

const xhrModifiers = require('../util/xhrModifiers')
const configManager = require('../config')

const youtubeRowSize = 3 //what youtube sends for the unscaled ui

let heldBack = [] //videos left over at the end of a response, put in front of the next one so rows in the middle of the feed stay full

//sizes measured in a 1920 wide window (youtube's rem follows the window size, so the ratio holds for any size):
//a row starts at 156px and tiles are 528px wide at 100%, the 36px gap between them doesn't scale
const rowWidth = 1920 - 156
const tileWidth = 528
const tileGap = 36

function rowSize() {
    const scale = configManager.get().scale / 100
    return Math.max(1, Math.floor((rowWidth + tileGap) / (tileWidth * scale + tileGap) + 1e-9));
}

function browseId(json) {
    for (const service of json.responseContext?.serviceTrackingParams || []) {
        for (const param of service.params || []) {
            if (param.key === 'browse_id') return param.value;
        }
    }

    return null;
}

//a plain row of videos, as opposed to shelves with a header (like shorts) which scroll sideways and are left alone
function videoRow(item) {
    const shelf = item.shelfRenderer
    return shelf && !shelf.headerRenderer && Array.isArray(shelf.content?.horizontalListRenderer?.items) ? shelf : null;
}

//the videos of all rows are one stream in feed order (newest first), it's poured into the rows' places with the new row size.
//shelves with a header stay where they are, rows that end up empty are dropped
function regroup(contents, size, hasMore) {
    if (!contents.some(videoRow)) return contents; //nothing to put videos in, anything held back keeps waiting

    const videos = heldBack.concat(contents.flatMap((item) => videoRow(item)?.content.horizontalListRenderer.items || []))
    heldBack = []

    let rowCount = Math.ceil(videos.length / size)
    if (hasMore && videos.length % size !== 0) { //more of the feed is coming: the partial last row waits for it, so rows in the middle of the feed stay full
        rowCount = Math.floor(videos.length / size)
        heldBack = videos.slice(rowCount * size)
    }

    const makeRow = (template, index) => {
        const row = structuredClone(template)
        const list = videoRow(row).content.horizontalListRenderer
        list.items = videos.slice(index * size, (index + 1) * size)
        list.visibleItemCount = size
        list.collapsedItemCount = size
        return row;
    }

    const result = []
    let made = 0
    let lastTemplate = null
    let lastRowAt = -1
    for (const item of contents) {
        if (!videoRow(item)) {
            result.push(item)
            continue;
        }

        lastTemplate = item
        if (made < rowCount) {
            result.push(makeRow(item, made++))
            lastRowAt = result.length
        }
    }

    //a bigger scale means smaller rows, so there can be more of them than places: they go after the last row
    const extra = []
    while (lastTemplate && made < rowCount) extra.push(makeRow(lastTemplate, made++))
    result.splice(lastRowAt === -1 ? result.length : lastRowAt, 0, ...extra)

    return result;
}

//the section list of the feed, either in the first response (under the "all" tab) or as a continuation
function findSectionList(json) {
    if (json.continuationContents?.sectionListContinuation) return json.continuationContents.sectionListContinuation;

    let found = null
    ;(function walk(node) {
        if (found || !node || typeof node !== 'object') return;
        if (node.sectionListRenderer?.contents?.some(videoRow)) {
            found = node.sectionListRenderer
            return;
        }
        for (const key in node) walk(node[key])
    })(json.contents)

    return found;
}

module.exports = () => {
    const size = rowSize()
    if (size === youtubeRowSize) return;

    xhrModifiers.addResponseModifier(async (url, text) => {
        if (!url.startsWith('/youtubei/v1/browse')) return;

        const json = JSON.parse(text)
        if (browseId(json) !== 'FEsubscriptions') return;

        const list = findSectionList(json)
        if (!list) return;

        if (!json.continuationContents) heldBack = [] //a fresh feed, anything held back belonged to the old one

        const hasMore = Array.isArray(list.continuations) && list.continuations.length > 0
        list.contents = regroup(list.contents, size, hasMore)

        return JSON.stringify(json);
    })
}
