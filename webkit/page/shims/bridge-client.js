//the page side of the bridge to the app (webkit.messageHandlers.vacuumtube one way, __vacuumtubeDispatch the other)
var listeners = new Map();
function dispatch(type, payload) {
    for (const listener of listeners.get(type) || []) {
        try {
            listener(payload);
        } catch (err) {
            console.error('[legacy] bridge listener failed', err);
        }
    }
}
var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.vacuumtube;
function send(type, payload) {
    try {
        handler.postMessage({ type, payload: payload === undefined ? null : payload });
    } catch (err) {
        console.error('[legacy] failed to reach the app', type, err);
    }
}
Object.defineProperty(window, '__vacuumtubeDispatch', { value: dispatch, enumerable: false, configurable: false, writable: false });
module.exports = {
    send,
    on: (type, listener) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(listener);
    }
};
