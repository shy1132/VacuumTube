//with enable_touch_support on (see touch-support.js), leanback uses the first key press after a click or tap just to switch back to keyboard control, so the first letter typed into search got lost
//sending a harmless key (shift) right before that letter lets leanback use that one up instead

module.exports = () => {
    const SHIFT = 16;

    let pointerUsed = false;

    window.addEventListener('pointerdown', () => {
        pointerUsed = true;
    }, true)

    window.addEventListener('keydown', (e) => {
        if (!pointerUsed || !e.isTrusted || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key.length !== 1) return; //only letters, digits and signs
        if (!document.body?.classList.contains('WEB_PAGE_TYPE_SEARCH')) return;

        pointerUsed = false;

        let event = new Event('keydown', { bubbles: true, cancelable: true })
        event.keyCode = SHIFT;
        (e.target || document).dispatchEvent(event)
    }, true)
}
