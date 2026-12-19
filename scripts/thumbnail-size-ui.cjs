//Local Electron regression fixture: no YouTube account or network is needed.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, BrowserWindow, ipcMain } = require('electron')

const root = path.join(__dirname, '..')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'vacuumtube-ui-'))
app.setPath('userData', userData)
app.disableHardwareAcceleration()

const fixture = `<!doctype html><html><head><style>
html { font-size: min(1.25vw, 2.222222vh); }
body { margin: 0; background: #111; color: white; overflow: hidden; }
#container { width: 80rem; height: 45rem; position: relative; }
ytlr-tv-browse-renderer { display: block; height: 100%; }
ytlr-section-list-renderer { display: block; width: 100%; padding-top: 6.75rem; }
yt-virtual-list { display: block; position: relative; overflow: hidden; width: 100%; }
.NUDen { position: absolute; width: 100%; height: 100%; }
.shelf { position: absolute; width: 80rem; height: 28.625rem; }
ytlr-horizontal-list-renderer { display: block; height: 100%; overflow: hidden; }
ytlr-tile-renderer { display: block; position: absolute; width: 30rem; height: 25rem; transform: translateX(6.5rem); }
ytlr-tile-renderer div { height: 16.875rem; background: linear-gradient(120deg, #146b85, #28246b); }
#player { position: absolute; inset: 0; pointer-events: none; }
</style></head><body><div id="container">
<ytlr-tv-browse-renderer><ytlr-section-list-renderer>
<yt-virtual-list style="height:38.25rem"><div class="NUDen"><div class="shelf">
<ytlr-horizontal-list-renderer><yt-virtual-list style="width:80rem"><div class="NUDen">
<ytlr-tile-renderer><div></div><p>Video title</p></ytlr-tile-renderer>
</div></yt-virtual-list></ytlr-horizontal-list-renderer>
</div></div></yt-virtual-list>
</ytlr-section-list-renderer></ytlr-tv-browse-renderer><div id="player"></div>
</div></body></html>`

const wait = () => new Promise((resolve) => setTimeout(resolve, 50))

app.whenReady().then(async () => {
    const config = require('../src/config')
    config.init({ device_discoverability: false, auto_update: false })
    const win = new BrowserWindow({
        show: false, width: 1355, height: 764, useContentSize: true,
        webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false }
    })
    ipcMain.on('get-config', (event) => { event.returnValue = config.get() })
    ipcMain.on('set-config', (event, update) => {
        config.update(update)
        event.returnValue = config.get();
        win.webContents.send('config-update', config.get())
    })
    ipcMain.on('can-auto-update', (event) => { event.returnValue = false })
    const run = (code) => win.webContents.executeJavaScript(code)
    const key = async (value) => {
        await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(value)}, bubbles: true }))`)
        await wait()
    }
    const setSize = async (value) => {
        await run(`require(${JSON.stringify(path.join(root, 'src/preload/config'))}).set({ thumbnail_size: ${value} })`)
        await wait()
    }
    const measure = () => run(`(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
        return { tile: rect('ytlr-tile-renderer'), shelf: rect('.shelf'),
            viewport: rect('ytlr-section-list-renderer > yt-virtual-list'),
            container: rect('#container'), player: rect('#player') };
    })()`)

    await win.loadURL(`data:text/html;base64,${Buffer.from(fixture).toString('base64')}`)
    await run(`window.ytcfg = { data_: { HL: 'en', INNERTUBE_CLIENT_NAME: 'TVHTML5' } };
        require(${JSON.stringify(path.join(root, 'src/preload/modules/thumbnail-size'))})();
        window.initializeSettings = require(${JSON.stringify(path.join(root, 'src/preload/modules/settings'))});
        //Leanback's global pointer handling can cancel native form controls.
        window.foreignPointerEvents = 0;
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
            window.addEventListener(type, (event) => {
                window.foreignPointerEvents++;
                event.preventDefault();
            }, true);
        }
        initializeSettings()`)
    await run('window.vtOpenSettingsOverlay()')
    await new Promise((resolve) => setTimeout(resolve, 120))
    await run(`document.querySelector('[data-nav-id="tab:appearance"]').click()`)
    await wait()
    assert.equal(await run(`document.querySelector('input[type="range"]').value`), '100')
    assert.equal(await run(`document.querySelector('input[type="range"]').getAttribute('aria-label')`), 'Thumbnail size')
    assert.equal(await run(`getComputedStyle(document.querySelector('.vt-focused')).borderBottomLeftRadius`), '0px')

    //Dispatch browser pointer input, rather than assigning the range's value.
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    await run('foreignPointerEvents = 0')
    const pointer = (type, x, y) => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type, x, y, button: type === 'mouseMoved' ? 'none' : 'left',
        buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1
    })
    const sliderRect = await run(`document.querySelector('input[type="range"]').getBoundingClientRect().toJSON()`)
    const y = sliderRect.y + sliderRect.height / 2;
    const x = sliderRect.x + 8 + (sliderRect.width - 16) * 0.3;
    await pointer('mousePressed', sliderRect.right - 8, y)
    await pointer('mouseMoved', x, y)
    await wait()
    assert.equal(await run(`document.querySelector('input[type="range"]').value`), '65', 'real pointer drag moves the thumb')
    assert.equal(config.get().thumbnail_size, 100, 'pointer drag does not save before release')
    await pointer('mouseReleased', x, y)
    await wait()
    assert.equal(config.get().thumbnail_size, 65, 'pointer release saves the new value')
    assert.equal(await run('foreignPointerEvents'), 0, 'slider input does not reach Leanback')
    await pointer('mousePressed', x, y)
    await pointer('mouseMoved', sliderRect.left - 100, y)
    await pointer('mouseReleased', sliderRect.left - 100, y)
    await wait()
    assert.equal(config.get().thumbnail_size, 50, 'dragging outside the track clamps to the minimum')
    await pointer('mousePressed', sliderRect.left + 8, y)
    await pointer('mouseMoved', sliderRect.right + 100, y)
    await pointer('mouseReleased', sliderRect.right + 100, y)
    await wait()
    assert.equal(config.get().thumbnail_size, 100, 'pointer capture retains a drag outside the track')
    assert.equal(await run('foreignPointerEvents'), 0)
    win.webContents.debugger.detach()
    await setSize(100)

    //A drag must not save/re-render the input until it is released.
    await run(`window.dragSlider = document.querySelector('input[type="range"]');
        dragSlider.value = '65'; dragSlider.dispatchEvent(new Event('input', { bubbles: true }))`)
    assert.equal(config.get().thumbnail_size, 100)
    assert.equal(await run(`dragSlider.isConnected && dragSlider.getAttribute('aria-valuetext') === '65%'`), true)
    await run(`dragSlider.dispatchEvent(new Event('change', { bubbles: true }))`)
    await wait()
    assert.equal(config.get().thumbnail_size, 65)
    await run(`document.querySelector('[data-nav-id="row:thumbnail_size"]').click()`)
    assert.equal(await run(`getComputedStyle(document.querySelector('.vt-focused')).borderTopLeftRadius`), '0px')
    await key('ArrowLeft')
    assert.equal(config.get().thumbnail_size, 60)
    await key('ArrowRight')
    assert.equal(config.get().thumbnail_size, 65)
    assert.equal(await run(`document.querySelector('.vt-focused').dataset.navId`), 'row:thumbnail_size')
    await key('ArrowDown')
    assert.equal(await run(`document.querySelector('.vt-focused').dataset.navId`), 'row:link-guide_tabs')
    await key('ArrowUp')
    await run(`require(${JSON.stringify(path.join(root, 'src/preload/util/controller'))}).emit('down', { code: 32782 })`)
    await wait()
    assert.equal(config.get().thumbnail_size, 60)
    await setSize(50)
    await key('ArrowLeft')
    assert.equal(config.get().thumbnail_size, 50)
    await setSize(100)
    await key('ArrowRight')
    assert.equal(config.get().thumbnail_size, 100)
    console.log('PASS slider label, drag commit, keyboard, controller, focus and bounds')

    if (process.env.VACUUMTUBE_TEST_OUTPUT) {
        fs.mkdirSync(process.env.VACUUMTUBE_TEST_OUTPUT, { recursive: true })
        fs.writeFileSync(path.join(process.env.VACUUMTUBE_TEST_OUTPUT, 'thumbnail-slider.png'), (await win.webContents.capturePage()).toPNG())
    }
    await key('Escape')

    for (const [ width, height ] of [ [ 1355, 764 ], [ 1920, 1080 ], [ 2560, 1440 ], [ 3440, 1440 ] ]) {
        win.setContentSize(width, height)
        await wait()
        await setSize(100)
        const original = await measure()
        for (const percent of [ 50, 65, 75, 95 ]) {
            await setSize(percent)
            const scaled = await measure()
            assert.ok(Math.abs(scaled.tile.width - original.tile.width * percent / 100) < 1)
            assert.ok(Math.abs(scaled.tile.left - original.tile.left) < 1, 'guide gutter is preserved')
            assert.ok(Math.abs(scaled.shelf.right - original.container.right) < 1, 'shelves fill the container')
            assert.ok(Math.abs(scaled.viewport.height - original.viewport.height) < 1, 'viewport does not collapse')
            assert.ok(Math.abs(scaled.player.width - original.player.width) < 1, 'player is unscaled')
        }
        await setSize(100)
        assert.equal(await run(`document.querySelectorAll('[data-vt-thumbnail-size]').length`), 0)
        assert.equal(await run(`document.getElementById('vt-thumbnail-size') === null`), true)
        console.log(`PASS ${width}x${height}: 50/65/75/95%, clipping, gutter, player and 100% reset`)
    }

    //A different page header changes Leanback's intended viewport height.
    await setSize(65)
    await run(`document.querySelector('ytlr-section-list-renderer > yt-virtual-list').style.height = '30rem'`)
    await wait()
    const rem = await run(`parseFloat(getComputedStyle(document.documentElement).fontSize)`)
    assert.ok(Math.abs((await measure()).viewport.height - 30 * rem) < 1)
    console.log('PASS viewport follows native header/height changes')
    config.save()
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'config.json'))).thumbnail_size, 65)
    win.destroy()
    app.exit(0)
}).catch((error) => {
    console.error(error)
    app.exit(1)
})
