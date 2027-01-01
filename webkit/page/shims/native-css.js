var bridge = require('shims/bridge-client');
function inject(id, text) {
    bridge.send('css-inject', { id: String(id), text: String(text) });
}
function deleteStyle(id) {
    bridge.send('css-delete', { id: String(id) });
}
module.exports = {
    inject,
    delete: deleteStyle
};
