module.exports = () => {
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
        if (typeof name === 'string' && name.toLowerCase() === 'style' && this.style && typeof this.style.cssText === 'string') {
            this.style.cssText = String(value);
            return;
        }
        return setAttribute.call(this, name, value);
    };
};
