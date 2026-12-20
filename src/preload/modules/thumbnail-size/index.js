//Scale complete browsing shelves, retaining Leanback's virtual list and focus handling.
const fs = require('fs')
const path = require('path')
const { ipcRenderer } = require('electron')
const configManager = require('../../config')
const css = require('../../util/css')
const thumbnailSize = require('../../../thumbnail-size')
const createLists = require('./lists')

const stylesheet = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf-8')

module.exports = () => {
    let current;
    let observer;
    let frame = null;
    const sections = new Set()
    const selector = 'ytlr-tv-browse-renderer ytlr-section-list-renderer';
    const lists = createLists(() => current / 100, scheduleLists)

    function scheduleLists() {
        if (current === thumbnailSize.DEFAULT || frame !== null) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            for (const section of sections) lists.update(section)
            lists.prune()
        })
    }
    window.addEventListener('resize', scheduleLists)

    //Keep the height Leanback assigns to each vertical viewport before zoom.
    //Channel headers and other browsing pages need different amounts of space.
    const updateViewport = (section) => {
        if (section.parentElement.closest('ytlr-section-list-renderer')) return;
        const viewport = section.querySelector(':scope > yt-virtual-list')
        const height = viewport?.style.height;
        if (!height || height.includes('%')) {
            section.removeAttribute('data-vt-thumbnail-size')
            section.style.removeProperty('--vt-thumbnail-viewport-height')
            sections.delete(section)
            return;
        }

        sections.add(section)
        section.setAttribute('data-vt-thumbnail-size', '')
        if (section.style.getPropertyValue('--vt-thumbnail-viewport-height') !== height) {
            section.style.setProperty('--vt-thumbnail-viewport-height', height)
        }
    }

    const scan = (node) => {
        if (node.matches?.(selector)) updateViewport(node)
        node.querySelectorAll?.(selector).forEach(updateViewport)
    }

    const update = (config) => {
        const size = thumbnailSize.normalize(config.thumbnail_size)
        if (size === current) return;
        current = size;

        if (size === thumbnailSize.DEFAULT) {
            if (frame !== null) cancelAnimationFrame(frame)
            frame = null;
            lists.clear()
            observer?.disconnect()
            observer = null;
            for (const section of sections) {
                section.removeAttribute('data-vt-thumbnail-size')
                section.style.removeProperty('--vt-thumbnail-viewport-height')
            }
            sections.clear()
            css.delete('thumbnail-size')
        } else {
            if (!observer) {
                observer = new MutationObserver((mutations) => {
                    let refreshLists = false;
                    for (const mutation of mutations) {
                        if (mutation.type === 'attributes') {
                            const section = mutation.target.parentElement;
                            if (mutation.target.matches('yt-virtual-list') && section?.matches(selector)) updateViewport(section)
                            if (mutation.target.closest?.(selector)) refreshLists = true;
                        } else {
                            if (mutation.target.matches?.(selector)) updateViewport(mutation.target)
                            mutation.addedNodes.forEach(scan)
                            refreshLists = true;
                        }
                    }
                    if (refreshLists) scheduleLists()
                    for (const section of sections) {
                        if (!section.isConnected) sections.delete(section)
                    }
                })
                observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: [ 'style' ] })
                scan(document)
            }
            css.inject('thumbnail-size', stylesheet.replaceAll('SCALE', String(size / 100)))
            scheduleLists()
        }
    }

    update(configManager.get())
    ipcRenderer.on('config-update', (event, config) => update(config))
}
