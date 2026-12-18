/*
which app has the input focus in Steam's Game Mode, read from gamescope.

In Game Mode the VacuumTube window doesn't reliably get a blur event when another app or the Steam UI
comes to the front, so the window focus cannot tell whether VacuumTube is in front. gamescope publishes the
focused app on the root window of its main Xwayland (GAMESCOPE_FOCUSED_APP = Steam app id, 769 for
the Steam UI / overlay); Steam gives every launched app its id in $SteamAppId. This module speaks
just enough X11 (setup, InternAtom, GetProperty) over gamescope's abstract X socket, which the
flatpak can reach because it shares the host network namespace.

API: start(onChange) -> calls onChange(state) when it changes; state() -> true (we are focused),
false (another app or the Steam overlay is focused), null (unknown: not in Game Mode / unreadable).
*/

const net = require('net')

const POLL_MS = 150;
const RETRY_MS = 3000;
const ATOM_NAME = 'GAMESCOPE_FOCUSED_APP';

const myAppId = Number(process.env.SteamAppId || 0)
const inGameMode = process.env.SteamGamepadUI === '1' && myAppId > 0;

let current = null;
let lastApp = null;
let listener = () => {}

function pad4(n) {
    return (4 - (n % 4)) % 4;
}

// one X11 connection to an abstract socket; resolves { request, close, root }
function connect(display) {
    return new Promise((resolve, reject) => {
        const sock = net.createConnection({ path: `\0/tmp/.X11-unix/X${display}` })
        let buf = Buffer.alloc(0)
        let setupDone = false;
        let seq = 0;
        const pending = new Map() // seq -> { resolve, reject }
        const timer = setTimeout(() => fail(new Error('setup timeout')), 2000)

        function fail(err) {
            clearTimeout(timer)
            for (const p of pending.values()) p.reject(err)
            pending.clear()
            sock.destroy()
            if (!setupDone) reject(err)
        }

        sock.on('error', fail)
        sock.on('close', () => fail(new Error('closed')))
        sock.on('connect', () => {
            // little-endian, protocol 11.0, no authorization (gamescope's Xwayland does not ask for it)
            const req = Buffer.alloc(12)
            req[0] = 0x6c;
            req.writeUInt16LE(11, 2)
            sock.write(req)
        })

        sock.on('data', (data) => {
            buf = Buffer.concat([ buf, data ])
            if (!setupDone) {
                if (buf.length < 8) return;
                const total = 8 + buf.readUInt16LE(6) * 4;
                if (buf.length < total) return;
                if (buf[0] !== 1) return fail(new Error('X setup refused'))
                const vendorLen = buf.readUInt16LE(24)
                const numFormats = buf[29]
                const screens = 40 + vendorLen + pad4(vendorLen) + numFormats * 8;
                const root = buf.readUInt32LE(screens)
                buf = buf.subarray(total)
                setupDone = true;
                clearTimeout(timer)
                resolve({ request, close: () => sock.destroy(), root })
            }
            while (buf.length >= 32) {
                const kind = buf[0]
                const len = kind === 1 ? 32 + buf.readUInt32LE(4) * 4 : 32;
                if (buf.length < len) break;
                const msg = buf.subarray(0, len)
                buf = buf.subarray(len)
                if (kind > 1) continue; // event: not interested
                const s = msg.readUInt16LE(2)
                const p = pending.get(s)
                if (!p) continue;
                pending.delete(s)
                if (kind === 0) p.reject(new Error(`X error ${msg[1]}`))
                else p.resolve(msg)
            }
        })

        function request(data) {
            seq = (seq + 1) & 0xffff;
            return new Promise((res, rej) => {
                pending.set(seq, { resolve: res, reject: rej })
                sock.write(data)
            })
        }
    })
}

function internAtom(conn, name) {
    const n = Buffer.from(name, 'latin1')
    const req = Buffer.alloc(8 + n.length + pad4(n.length))
    req[0] = 16; // InternAtom
    req[1] = 1;  // only if exists
    req.writeUInt16LE(req.length / 4, 2)
    req.writeUInt16LE(n.length, 4)
    n.copy(req, 8)
    return conn.request(req).then((r) => r.readUInt32LE(8))
}

function getCardinal(conn, window, atom) {
    const req = Buffer.alloc(24)
    req[0] = 20; // GetProperty
    req.writeUInt16LE(6, 2)
    req.writeUInt32LE(window, 4)
    req.writeUInt32LE(atom, 8)
    req.writeUInt32LE(0, 12) // any type
    req.writeUInt32LE(0, 16)
    req.writeUInt32LE(4, 20)
    return conn.request(req).then((r) => (r[1] === 32 && r.readUInt32LE(16) > 0 ? r.readUInt32LE(32) : null))
}

function set(value) {
    if (value === current) return;
    current = value;
    try { listener(value) } catch {}
}

async function findGamescope() {
    for (let display = 0; display < 4; display++) {
        let conn;
        try {
            conn = await connect(display)
            const atom = await internAtom(conn, ATOM_NAME)
            if (atom && (await getCardinal(conn, conn.root, atom)) !== null) return { conn, atom }
        } catch {}
        if (conn) conn.close()
    }
    return null;
}

async function run() {
    const found = await findGamescope()
    if (!found) {
        set(null)
        setTimeout(run, RETRY_MS)
        return;
    }
    const { conn, atom } = found;
    const tick = async () => {
        try {
            const app = await getCardinal(conn, conn.root, atom)
            lastApp = app;
            set(app === null ? null : app === myAppId)
            setTimeout(tick, POLL_MS)
        } catch {
            conn.close()
            set(null)
            setTimeout(run, RETRY_MS)
        }
    }
    tick()
}

module.exports = {
    available: inGameMode,
    appId: myAppId,
    state: () => current,
    focusedApp: () => lastApp,
    start(onChange) {
        listener = onChange;
        if (inGameMode) run()
    }
}
