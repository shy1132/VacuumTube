var bridge = require('shims/bridge-client');
var googleHosts = __VT_GOOGLE_HOSTS__;
var addonHosts = ['sponsor.ajay.app', 'dearrow.ajay.app', 'dearrow-thumb.ajay.app', 'returnyoutubedislikeapi.com'];
var realFetch = window.fetch.bind(window);
var pending = new Map();
var nextId = 1;
function isGoogleHost(host) {
    return googleHosts.some(h => host === h || host.endsWith('.' + h));
}
bridge.on('fetch-result', result => {
    const entry = result && pending.get(result.id);
    if (!entry) return;
    pending.delete(result.id);
    if (result.error) {
        entry.reject(new TypeError(result.error));
        return;
    }
    const body = typeof result.body === 'string' ? result.body : '';
    const headers = new Headers();
    for (const name of Object.keys(result.headers || {})) {
        try {
            headers.set(name, String(result.headers[name]));
        } catch {}
    }
    entry.resolve({
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        statusText: result.statusText || '',
        url: entry.url,
        headers,
        text: async () => body,
        json: async () => JSON.parse(body)
    });
});
function nativeFetch(input, init) {
    let url;
    try {
        url = new URL(typeof input === 'string' ? input : (input && input.url) || String(input), location.href);
    } catch {
        return realFetch(input, init);
    }
    if (!/^https?:$/.test(url.protocol) || isGoogleHost(url.hostname)) return realFetch(input, init);
    if (url.protocol !== 'https:' || !addonHosts.includes(url.hostname)) return Promise.reject(new TypeError('VacuumTube: fetch to ' + url.hostname + ' is not allowed'));
    const init_ = init || {};
    const headers = {};
    try {
        new Headers(init_.headers || {}).forEach((value, name) => {
            headers[name] = value;
        });
    } catch {}
    return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject, url: url.href });
        bridge.send('fetch', {
            id,
            url: url.href,
            method: String(init_.method || 'GET').toUpperCase(),
            headers,
            body: typeof init_.body === 'string' ? init_.body : null
        });
        setTimeout(() => {
            if (!pending.has(id)) return;
            pending.delete(id);
            reject(new TypeError('request timed out'));
        }, 3e4);
    });
}
module.exports = { fetch: nativeFetch };
