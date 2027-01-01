function normalize(p) {
    const abs = p.startsWith('/');
    const out = [];
    for (const part of p.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            out.pop();
            continue;
        }
        out.push(part);
    }
    return (abs ? '/' : '') + out.join('/');
}
module.exports = {
    sep: '/',
    normalize,
    join: (...parts) => normalize(parts.join('/')),
    resolve: (...parts) => normalize(parts.join('/')),
    dirname: p => normalize(p).split('/').slice(0, -1).join('/') || '/',
    basename: p => normalize(p).split('/').pop()
};
