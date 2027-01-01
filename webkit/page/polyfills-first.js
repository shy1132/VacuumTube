if (typeof window.PromiseRejectionEvent !== 'function') {
    window.PromiseRejectionEvent = function PromiseRejectionEvent(type, init) {
        const event = document.createEvent('Event');
        event.initEvent(type, false, true);
        event.promise = init && init.promise;
        event.reason = init && init.reason;
        return event;
    };
}
