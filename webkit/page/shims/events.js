var listeners = new Map();
module.exports = {
    on: (channel, listener) => {
        if (!listeners.has(channel)) listeners.set(channel, []);
        listeners.get(channel).push(listener);
    },
    emit: (channel, ...args) => {
        for (const listener of listeners.get(channel) || []) {
            try {
                listener({}, ...args);
            } catch (err) {
                console.error(`[legacy] listener for ${channel} failed`, err);
            }
        }
    }
};
