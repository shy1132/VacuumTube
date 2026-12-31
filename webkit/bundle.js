//puts src/preload and the shims into the page scripts the app loads: main.js for aqua webkit, main-safari.js and polyfills.js for the webkit safari brings
//usage: node bundle.js <output folder> [macos]
//with "macos" only main.js, for macos 15 and later: a file in page/macos takes the place of the one with the same name in page

const fs = require('fs')
const path = require('path')
const tls = require('tls')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const preload = path.join(root, 'src/preload')
const page = path.join(__dirname, 'page')
const macos = process.argv[3] === 'macos'
const places = macos ? [ path.join(page, 'macos'), page ] : [ page ]
const out = path.resolve(process.argv[2] || path.join(__dirname, 'build'))
const overrides = places.map(p => path.join(p, 'overrides'))
const { version } = require('../package.json')

const GOOGLE_HOSTS = [ 'youtube.com', 'googlevideo.com', 'ytimg.com', 'ggpht.com', 'google.com', 'googleapis.com', 'gstatic.com', 'doubleclick.net', 'googleusercontent.com', 'youtube-nocookie.com' ]
const UA_METADATA = {
    brands: [ { brand: 'VacuumTube', version: '27' } ], fullVersionList: [ { brand: 'VacuumTube', version: '27.lts.3' } ], fullVersion: '27.lts.3',
    platform: 'Starboard', platformVersion: '', architecture: 'x86', model: '', mobile: false, bitness: '64', wow64: false
}

//css these webkits don't know yet
const INSET = 'top: 0; right: 0; bottom: 0; left: 0;' //safari 14.1
const SAFARI_SETTINGS = [
    [ 'width: min(1100px, 90vw);', 'width: 90vw;\n    max-width: 1100px;' ], //safari 11.1
    [ 'height: min(760px, 86vh);', 'height: 86vh;\n    max-height: 760px;' ],
    [ '    gap: 24px 20px;', '    grid-gap: 24px 20px;\n    gap: 24px 20px;' ], //safari 12
    [ 'width: fit-content;', 'width: -webkit-fit-content;\n    width: fit-content;' ]
]
const FLEX_GAPS = [ //safari 14.1, see shims/flex-gap.js
    [ '.vt-settings-header', 'right', 24 ], [ '.vt-tabbar', 'right', 8 ], [ '.vt-view-header', 'right', 16 ], [ '.vt-row', 'right', 16 ],
    [ '.vt-row-info', 'bottom', 3 ], [ '.vt-translate', 'right', 6 ], [ '.vt-back', 'right', 8 ]
]

function css(file, text, system) {
    if (macos) return text;
    text = text.replaceAll('inset: 0;', INSET)

    //a sidebar row is exactly as wide as icon + gap + label, so an icon that comes out a fraction of a pixel wider pushes the label under it
    if (file === '/src/preload/style.css') text += '\n\nytlr-avatar-lockup yt-icon {\n    width: 1em;\n}\n'

    if (system && file === '/src/preload/modules/settings/style.css') {
        for (let [ from, to ] of SAFARI_SETTINGS) {
            if (!text.includes(from)) throw new Error(`settings/style.css no longer has "${from.trim()}"`)
            text = text.replace(from, to)
        }
        for (let [ selector, side, size ] of FLEX_GAPS) text += `\n\nhtml.vt-nogap ${selector} > :not(:last-child) { margin-${side}: ${size}px }`
    }

    return text;
}

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : path.join(dir, e.name));
}

//the files that src/preload reads with fs, for shims/fs.js
function embeddedFiles(system) {
    let files = {}
    let wanted = [ ...walk(preload).filter(f => !f.endsWith('.js')), ...walk(path.join(root, 'locale')).filter(f => f.endsWith('.json')), path.join(root, 'assets/icon.png') ]

    for (let file of wanted) {
        let key = '/' + path.relative(root, file).split(path.sep).join('/')
        if (key.endsWith('.png')) files[key] = { base64: fs.readFileSync(file).toString('base64') }
        else files[key] = { text: key.endsWith('.css') ? css(key, fs.readFileSync(file, 'utf-8'), system) : fs.readFileSync(file, 'utf-8') }
    }

    return files;
}

function configDefaults() {
    let defaults = fs.readFileSync(path.join(root, 'src/config.js'), 'utf-8').match(/const defaults = (\{[\s\S]*?\n\})/)
    if (!defaults) throw new Error('src/config.js no longer has its defaults where they were')
    return `const crypto = globalThis.crypto;\nmodule.exports = ${defaults[1]};`;
}

//everything src/preload/index.js would load, plus the modules only this version has
function modules() {
    let names = new Set()
    for (let dir of [ preload, ...overrides ].map(d => path.join(d, 'modules')).filter(d => fs.existsSync(d))) {
        for (let entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory()) names.add(entry.name + '/index.js')
            else if (entry.name.endsWith('.js')) names.add(entry.name)
        }
    }
    names = [ ...names ].filter(n => [ preload, ...overrides ].some(d => fs.existsSync(path.join(d, 'modules', n)))).sort()
    return `module.exports = [\n${names.map(n => `    [ '/src/preload/modules/${n}', () => require('preload/modules/${n}') ]`).join(',\n')}\n]`;
}

function find(...bases) {
    return bases.flatMap(base => [ base, base + '.js', path.join(base, 'index.js') ]).find(f => fs.existsSync(f) && fs.statSync(f).isFile());
}

function shim(name) {
    return find(...places.map(p => path.join(p, 'shims', name)));
}

//electron and node modules become shims, and a file in overrides/ takes the place of the one with the same path in src/preload
function plugin(system) {
    const shims = { electron: 'electron', fs: 'fs', path: 'path', os: 'os', events: 'node-events' }
    const generated = { 'config-defaults': configDefaults, 'embedded-files': () => `module.exports = ${JSON.stringify(embeddedFiles(system))}`, modules }

    return {
        name: 'vacuumtube',
        setup(build) {
            build.onResolve({ filter: /.*/ }, (args) => {
                if (args.kind === 'entry-point') return;
                if (shims[args.path]) return { path: shim(shims[args.path]) };

                let [ , place, rest ] = args.path.match(/^(shims|generated|preload|original)\/(.+)$/) || []
                if (place === 'shims') return { path: shim(rest) };
                if (place === 'generated') return { path: rest, namespace: 'generated' };
                if (place === 'original') return { path: find(path.join(preload, rest)) };

                let from = [ ...overrides, preload ].find(d => args.importer.startsWith(d + path.sep))
                if (!place && !(from && args.path.startsWith('.'))) return;

                let inside = place ? rest : path.relative(from, path.resolve(args.resolveDir, args.path))
                if (inside === path.join('util', 'css') && !system) return { path: path.join(page, 'shims/native-css.js') }; //aqua webkit takes user style sheets from the app
                let found = find(...[ ...overrides, preload ].map(d => path.join(d, inside)))
                return found ? { path: found } : { errors: [ { text: `can't find ${inside} in overrides or src/preload` } ] };
            })

            build.onLoad({ filter: /.*/, namespace: 'generated' }, (args) => ({ contents: generated[args.path](), resolveDir: page }))

            build.onLoad({ filter: /\.js$/ }, (args) => {
                if (!args.path.startsWith(preload + path.sep)) return;

                let text = css(null, fs.readFileSync(args.path, 'utf-8'), system)
                let folder = '/' + path.relative(root, path.dirname(args.path)).split(path.sep).join('/')
                let before = ''
                if (text.includes('fetch(')) before += "const { fetch } = require('shims/native-fetch');"
                if (text.includes('__dirname')) before += `const __dirname = ${JSON.stringify(folder)};`
                return { contents: before + text };
            })
        }
    };
}

async function main() {
    fs.mkdirSync(out, { recursive: true })

    for (let system of macos ? [ true ] : [ false, true ]) {
        await esbuild.build({
            entryPoints: [ path.join(places[0], 'entry.js') ],
            outfile: path.join(out, system && !macos ? 'main-safari.js' : 'main.js'),
            bundle: true, format: 'iife', charset: 'utf8', legalComments: 'none', logLevel: 'warning',
            target: macos ? 'safari18' : system ? 'safari10.1' : 'es2020',
            supported: { 'const-and-let': true }, //esbuild is careful because of a bug in old safari versions with loops, which nothing here runs into
            define: {
                __SYSTEM_WEBKIT__: String(system),
                __VERSION__: JSON.stringify(version + '-webkit'),
                __VT_GOOGLE_HOSTS__: JSON.stringify(GOOGLE_HOSTS),
                __VT_UA_METADATA__: JSON.stringify(UA_METADATA),
                'process.platform': '"darwin"',
                'process.arch': '"x64"'
            },
            plugins: [ plugin(system) ]
        })
    }

    if (macos) {
        fs.writeFileSync(path.join(out, 'Info.plist'), fs.readFileSync(path.join(__dirname, 'macos/Info.plist'), 'utf-8').replaceAll('@VERSION@', version))
        fs.writeFileSync(path.join(out, 'user-agent.txt'), fs.readFileSync(path.join(__dirname, 'resources/user-agent.txt'), 'utf-8').replaceAll('@VERSION@', version))
        return;
    }

    await esbuild.build({
        entryPoints: [ path.join(page, 'polyfills.js') ],
        outfile: path.join(out, 'polyfills.js'),
        bundle: true, format: 'iife', charset: 'utf8', logLevel: 'warning', target: 'safari10.1', supported: { 'const-and-let': true }
    })

    fs.writeFileSync(path.join(out, 'roots.pem'), tls.rootCertificates.join('\n') + '\n') //mozilla's root certificates, as node has them

    let polyfills = [ 'core-js', '@juggle/resize-observer', 'intersection-observer', 'abortcontroller-polyfill' ].map(name => {
        let dir = path.join(__dirname, 'node_modules', name)
        let license = fs.readdirSync(dir).find(f => /^licen[sc]e/i.test(f))
        return `${name}\n\n${license ? fs.readFileSync(path.join(dir, license), 'utf-8').trim() : require(path.join(dir, 'package.json')).license}\n`;
    })
    fs.writeFileSync(path.join(out, 'LICENSE-polyfills.txt'), polyfills.join('\n\n'))

    for (let file of fs.readdirSync(path.join(__dirname, 'resources'))) {
        fs.writeFileSync(path.join(out, file), fs.readFileSync(path.join(__dirname, 'resources', file), 'utf-8').replaceAll('@VERSION@', version))
    }
}

main().catch((err) => {
    console.error(err.message || err)
    process.exit(1)
})
