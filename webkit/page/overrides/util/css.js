var pending = [];
var elements = new Map();
var nonce = null;
function nonceOf(el) {
    return (el && (el.nonce || (el.getAttribute && el.getAttribute('nonce')))) || null;
}
function findNonce() {
    return nonceOf(document.querySelector('style[nonce]:not([data-vacuumtube])'));
}
function insert(id, text) {
    let style = elements.get(id);
    if (!style) {
        style = document.createElement('style');
        style.setAttribute('data-vacuumtube', id);
        elements.set(id, style);
    }
    if (nonce) style.setAttribute('nonce', nonce);
    style.textContent = text;
    if (!style.parentNode) (document.head || document.documentElement).appendChild(style);
}
function flush() {
    while (pending.length) {
        const [id, text] = pending.shift();
        insert(id, text);
    }
}
function watch() {
    nonce = findNonce();
    if (nonce || document.readyState !== 'loading') {
        flush();
        return;
    }
    const observer = new MutationObserver(() => {
        nonce = findNonce();
        if (!nonce) return;
        observer.disconnect();
        flush();
    });
    observer.observe(document, { childList: true, subtree: true });
    document.addEventListener(
        'DOMContentLoaded',
        () => {
            if (nonce) return;
            observer.disconnect();
            nonce = findNonce();
            flush();
        },
        { once: true }
    );
}
var watching = false;
function inject(id, text) {
    id = String(id);
    text = String(text);
    if (!watching) {
        watching = true;
        watch();
    }
    if (nonce || (document.readyState !== 'loading' && document.documentElement)) insert(id, text);
    else pending.push([id, text]);
}
function deleteStyle(id) {
    id = String(id);
    const style = elements.get(id);
    if (style && style.parentNode) style.parentNode.removeChild(style);
    elements.delete(id);
    for (let i = pending.length - 1; i >= 0; i--) if (pending[i][0] === id) pending.splice(i, 1);
}
module.exports = {
    inject,
    delete: deleteStyle
};
