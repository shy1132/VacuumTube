var path = require('shims/path');
var files = require('generated/embedded-files');
function lookup(p) {
    const file = files[path.normalize(String(p))];
    if (!file) {
        const err = new Error(`ENOENT: no such file in VacuumTube Legacy bundle, open '${p}'`);
        err.code = 'ENOENT';
        throw err;
    }
    return file;
}
function readFileSync(p, encoding) {
    const file = lookup(p);
    if (encoding) {
        if (file.text === undefined) throw new Error(`${p} is embedded as binary`);
        return file.text;
    }
    return {
        toString: enc => {
            if (enc === 'base64') return file.base64 !== undefined ? file.base64 : btoa(unescape(encodeURIComponent(file.text)));
            return file.text;
        }
    };
}
function readdirSync(dir) {
    const prefix = path.normalize(String(dir)).replace(/\/$/, '') + '/';
    const names = new Set();
    for (const key of Object.keys(files)) {
        if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split('/')[0]);
    }
    return [...names];
}
module.exports = {
    readFileSync,
    readdirSync,
    existsSync: p => !!files[path.normalize(String(p))],
    promises: {
        readFile: async (p, encoding) => readFileSync(p, encoding),
        readdir: async dir => readdirSync(dir)
    }
};
