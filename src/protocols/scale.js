const electron = require('electron')
const config = require('../config.js')

const largeImageWidth = '30rem'
const largeImageHeight = '16.875rem'
const smallImageWidth = '22rem'
const smallImageHeight = '12.375rem'
const horizontalGap = '26rem'
const shelfHeight = '21.625rem' //height of a video shelf, the rows of the subscriptions page are spaced from it
const shelfGap = { large: 3, small: 2 } //space between shelves in rem, youtube's value is picked by the same condition as the variable below

async function scaleModifier(request) {
    const isBase = request.url.endsWith('m=base')
    const isMain = request.url.endsWith('m=main')

    if (!isBase && !isMain) {
        return null
    }

    const scale = config.get().scale / 100

    if (scale === 1) {
        return null
    }

    try {
        const response = await electron.net.fetch(request, {
            bypassCustomProtocolHandlers: true
        })

        let modifiedJs = await response.text()

        if (isBase) {
            //the shelf gap is a variable in the base bundle, so it's replaced by its definition
            modifiedJs = modifiedJs.replaceAll(
                '_.qA=Lk?"2rem":"3rem"',
                `_.qA=Lk?"${shelfGap.small * scale}rem":"${shelfGap.large * scale}rem"`
            )
            modifiedJs = modifiedJs
                .replaceAll(largeImageWidth, smallImageWidth)
                .replaceAll(largeImageHeight, smallImageHeight)
                .replaceAll(
                    smallImageWidth,
                    `${parseFloat(smallImageWidth) * scale}rem`
                )
                .replaceAll(
                    smallImageHeight,
                    `${parseFloat(smallImageHeight) * scale}rem`
                )
        }

        if (isMain) {
            modifiedJs = modifiedJs.replaceAll(
                horizontalGap,
                `${parseFloat(horizontalGap) * scale}rem`
            )
            modifiedJs = modifiedJs.replaceAll(
                shelfHeight,
                `${parseFloat(shelfHeight) * scale}rem`
            )
        }

        const headers = new Headers(response.headers)
        headers.delete('content-length')
        headers.delete('content-encoding')

        return new Response(modifiedJs, {
            status: response.status,
            statusText: response.statusText,
            headers
        })
    } catch (error) {
        console.error('[Scale] Failed to modify JS:', error)
        return null
    }
}

function register(protocols) {
    protocols.register(scaleModifier)
}

module.exports = { register }