var bridge = require('shims/bridge-client');
module.exports = () => {
    if (window !== window.top) return;
    let reported = false;
    const syntaxErrors = [];
    const report = (ok, reason) => {
        if (reported) return;
        reported = true;
        bridge.send('boot-status', { ok, reason: reason || '' });
    };
    window.addEventListener(
        'error',
        event => {
            const message = String((event && event.message) || '');
            const isSyntax =
                (event && event.error && event.error.name === 'SyntaxError') ||
                /SyntaxError|Unexpected (token|identifier|keyword|string)|Invalid regular expression|Invalid character/.test(message);
            if (!isSyntax) return;
            syntaxErrors.push(`${message} (${(event.filename || '').split('?')[0].split('/').pop()}:${event.lineno || 0})`);
            setTimeout(() => {
                if (!started()) report(false, syntaxErrors.join('; ').slice(0, 400));
            }, 4e3);
        },
        true
    );
    function started() {
        const all = document.getElementsByTagName('*');
        for (let i = 0; i < all.length; i++) {
            if (all[i].tagName.indexOf('YTLR-') === 0) return true;
        }
        return false;
    }
    const began = Date.now();
    const timer = setInterval(() => {
        if (reported) return clearInterval(timer);
        if (started()) {
            clearInterval(timer);
            report(true);
        } else if (Date.now() - began > 45e3) {
            clearInterval(timer);
            report(false, syntaxErrors.length ? syntaxErrors.join('; ').slice(0, 400) : 'the interface did not appear within 45 seconds');
        }
    }, 1500);
};
