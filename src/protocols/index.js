const electron = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const handlers = []

function register(handler) {
    handlers.push(handler)
}

async function handle(request) {
    for (const handler of handlers) {
        try {
            const response = await handler(request)

            if (response) {
                return response
            }
        } catch (error) {
            console.error('[Protocols] Handler failed:', error)
        }
    }

    return electron.net.fetch(request, {
        bypassCustomProtocolHandlers: true
    })
}

function registerAll() {
    const files = fs.readdirSync(__dirname)
        .filter(file => file.endsWith('.js') && file !== 'index.js')
        .sort()

    for (const file of files) {
        const protocol = require(path.join(__dirname, file))

        if (typeof protocol.register === 'function') {
            protocol.register({ register })
        }
    }
}

function setup() {
    electron.protocol.handle('https', handle)
}

module.exports = {
    registerAll,
    setup
}

