var EventEmitter = class {
    constructor() {
        this._listeners = new Map();
    }
    on(name, listener) {
        if (!this._listeners.has(name)) this._listeners.set(name, []);
        this._listeners.get(name).push(listener);
        return this;
    }
    addListener(name, listener) {
        return this.on(name, listener);
    }
    once(name, listener) {
        const wrapper = (...args) => {
            this.off(name, wrapper);
            listener.apply(this, args);
        };
        wrapper.listener = listener;
        return this.on(name, wrapper);
    }
    off(name, listener) {
        const list = this._listeners.get(name);
        if (!list) return this;
        const index = list.findIndex(l => l === listener || l.listener === listener);
        if (index !== -1) list.splice(index, 1);
        return this;
    }
    removeListener(name, listener) {
        return this.off(name, listener);
    }
    removeAllListeners(name) {
        if (name === undefined) this._listeners.clear();
        else this._listeners.delete(name);
        return this;
    }
    emit(name, ...args) {
        const list = this._listeners.get(name);
        if (!list || list.length === 0) return false;
        for (const listener of [...list]) listener.apply(this, args);
        return true;
    }
    listenerCount(name) {
        return this._listeners.get(name)?.length || 0;
    }
};
module.exports = EventEmitter;
module.exports.EventEmitter = EventEmitter;
