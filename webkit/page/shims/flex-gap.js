//safari 14.1 brought gap for flexbox. without it, html gets a class that the fallback margins bundle.js adds listen to
module.exports = () => {
    function check() {
        if (!document.body) return setTimeout(check, 50);
        const box = document.createElement('div');
        box.style.cssText = 'display:flex;flex-direction:column;gap:1px;position:absolute;visibility:hidden';
        box.appendChild(document.createElement('div'));
        box.appendChild(document.createElement('div'));
        document.body.appendChild(box);
        if (box.scrollHeight !== 1) document.documentElement.classList.add('vt-nogap');
        document.body.removeChild(box);
    }
    check();
};
