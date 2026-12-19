//Keep Leanback's virtual viewport in sync with the CSS-scaled viewport.
//CSS alone widens the row but does not make the virtualizer draw/load more items.
module.exports = (getScale, notify) => {
    const records = new Map()

    function restore(record) {
        const { instance, descriptor, raw, getProps } = record;
        if (Object.getOwnPropertyDescriptor(instance, 'props')?.get !== getProps) return;
        Object.defineProperty(instance, 'props', { ...descriptor, value: raw })
        if (record.element.isConnected) instance.Ha()
    }

    function attach(element) {
        const instance = element.__instance;
        const descriptor = instance && Object.getOwnPropertyDescriptor(instance, 'props');
        if (!descriptor?.configurable || !descriptor.writable || typeof instance.Ha !== 'function') return;

        const record = { element, instance, descriptor, raw: descriptor.value, width: null, requested: new Set() };
        const wrap = (props) => new Proxy(props, {
            get(target, key, receiver) {
                return key === 'width' && record.width !== null ? record.width : Reflect.get(target, key, receiver);
            }
        })
        record.proxy = wrap(record.raw);
        record.getProps = () => record.proxy;
        Object.defineProperty(instance, 'props', {
            configurable: true, enumerable: descriptor.enumerable,
            get: record.getProps,
            set(props) {
                if (props === record.proxy) return;
                record.raw = props;
                record.proxy = wrap(props);
                notify()
            }
        })
        records.set(element, record)
        return record;
    }

    function fill(record) {
        const { element } = record;
        const rect = element.getBoundingClientRect()
        if (rect.bottom <= 0 || rect.top >= innerHeight) return; //only prefetch visible rows
        const viewport = element.querySelector('yt-virtual-list')?.__instance?.props;
        const items = record.raw.data?.items;
        if (viewport?.layout !== 'horizontal' || typeof viewport.getSize !== 'function' || !items?.length) return;

        let extent = viewport.Ea ?? viewport.Da ?? 0;
        try {
            for (let index = 0; index < items.length; index++) {
                extent += viewport.getSize(items[index], index);
                if (index) extent += viewport.spacing || 0;
            }
        } catch { return; }
        if (!Number.isFinite(extent) || extent >= record.width) return;

        const continuation = element.querySelector('yt-continuation[idomkey="next-continuation"]')?.__instance;
        const token = continuation?.props?.data?.continuation;
        if (!token || continuation.pending || typeof continuation.oa !== 'function' || record.requested.has(token)) return;
        record.requested.add(token)
        //Use the native continuation loader, preserving order, tracking and scroll state.
        continuation.props = { ...continuation.props, tg: true };
        continuation.oa()
    }

    function update(section) {
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
        const scale = getScale()
        for (const element of section.querySelectorAll('ytlr-horizontal-list-renderer')) {
            const record = records.get(element) || attach(element);
            if (!record) continue;
            const width = element.getBoundingClientRect().width / (rem * scale);
            if (!Number.isFinite(width) || width <= 0) continue;
            if (record.width === null || Math.abs(record.width - width) > 0.01) {
                record.width = width;
                record.instance.Ha()
                notify()
            } else {
                fill(record)
            }
        }
    }

    return {
        update,
        prune() {
            for (const [ element, record ] of records) {
                if (!element.isConnected) {
                    restore(record)
                    records.delete(element)
                }
            }
        },
        clear() {
            for (const record of records.values()) restore(record)
            records.clear()
        }
    };
}
