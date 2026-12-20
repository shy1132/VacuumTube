//builds the dom for a category or a page, and is the only place that defines the row types
//an interactive row has the vt-focusable class, a data-nav-id, and a vtActivate function

const configManager = require('../../config')
const { el } = require('../../util/functions')

function rowId(row) {
    return row.id || row.key || (row.page && `link-${row.page}`) || row.title;
}

function resolve(value, ...args) {
    return typeof value === 'function' ? value(...args) : value;
}

function focusable(navId, className, children, activate) {
    const node = el('div', { className: `vt-focusable ${className}`, dataNavId: navId }, children)
    node.vtActivate = activate;
    return node;
}

function info(title, description) {
    return el('div', { className: 'vt-row-info' }, [
        el('span', { className: 'vt-row-title', textContent: title || '' }),
        description ? el('span', { className: 'vt-row-description', textContent: description }) : null
    ]);
}

/*
the row types a schema or page can use:
    toggle  - { key } for a config key, or { id, title, get(config), set(value, config) } for anything else
              also takes { page, summary?(config) }, which adds a link to a page of extra options below it while the toggle is on
    choice  - { key, options, format?(value) } picks one of options (config values) for a config key, on a page of its own
              shows the current value formatted with format, and takes its title and description from the locale like a toggle
    range   - { key, min, max, step, format?(value) } a slider; Left/Right adjusts while Up/Down moves focus
              pointer drags update the label, and commit on release so rendering doesn't interrupt the drag
    link    - { page, title, summary?(config) } opens a page that has no on/off of its own
    button  - { title, run() } runs an action, which may be async
    option  - { title, selected, select() } one of a choice's options, used by its page
    notice  - { text, title?, tone? } a callout, tone is info (default), success, warning or error
    info    - { title, value } a label with a read-only value
    text    - { text } a line of text, either a string or (config) => string

and the fields any row takes:
    dependsOn - config key, the row is greyed out and cannot be activated while that key is off
    disabled  - greys the row out the same way
    hide      - leaves the row out, for platform specific settings
    onChange  - toggles only, runs after the value changes
    title, description - override the text taken from the locale
*/
const rowTypes = {
    range(row, context) {
        const strings = context.locale[row.key]
        const title = row.title ?? strings?.title;
        const format = row.format || String;
        const value = context.config[row.key]
        const label = el('span', { className: 'vt-row-value', textContent: format(value) })
        const slider = el('input', {
            type: 'range', className: 'vt-range', min: row.min, max: row.max,
            step: row.step, value, tabindex: '-1', 'aria-label': title,
            'aria-valuetext': format(value)
        })
        const node = focusable(`row:${rowId(row)}`, 'vt-row vt-row-range', [
            info(title, row.description ?? strings?.description),
            el('div', { className: 'vt-range-control' }, [ slider, label ])
        ], () => {})

        const set = (value) => {
            const next = Math.max(row.min, Math.min(row.max, value))
            if (next !== context.config[row.key]) configManager.set({ [row.key]: next })
        }

        slider.addEventListener('input', () => {
            label.textContent = format(Number(slider.value));
            slider.setAttribute('aria-valuetext', label.textContent)
        })
        slider.addEventListener('change', () => set(Number(slider.value)))
        node.vtAdjust = (direction) => set(context.config[row.key] + direction * row.step);
        return node;
    },

    toggle(row, context) {
        const on = row.get ? !!row.get(context.config) : !!context.config[row.key]
        const strings = context.locale[row.key] //a toggle's title and description default to the locale entry for its config key

        return focusable(`row:${rowId(row)}`, 'vt-row', [
            info(row.title ?? strings?.title, row.description ?? strings?.description),
            el('div', { className: `vt-toggle${on ? ' vt-toggle-on' : ''}` }, [
                el('div', { className: 'vt-toggle-thumb' })
            ])
        ], () => {
            if (row.set) {
                row.set(!on, context.config)
            } else {
                configManager.set({ [row.key]: !on })
            }

            row.onChange?.(!on)
        });
    },

    choice(row, context) {
        const strings = context.locale[row.key]
        const value = context.config[row.key]

        return focusable(`row:${rowId(row)}`, 'vt-row vt-row-link', [
            info(row.title ?? strings?.title, row.description ?? strings?.description),
            el('span', { className: 'vt-row-value', textContent: row.format ? row.format(value) : String(value ?? '') }),
            el('span', { className: 'vt-chevron', textContent: '›' })
        ], () => context.openChoice(row));
    },

    option(row) {
        return focusable(`row:${rowId(row)}`, 'vt-row', [
            info(row.title, row.description),
            row.selected ? el('span', { className: 'vt-check', textContent: '✓' }) : null
        ], () => row.select());
    },

    link(row, context) {
        return focusable(`row:${rowId(row)}`, 'vt-row vt-row-link', [
            info(row.title, row.description),
            el('span', { className: 'vt-row-value', textContent: resolve(row.summary, context.config) || '' }),
            el('span', { className: 'vt-chevron', textContent: '›' })
        ], () => context.openPage(row.page));
    },

    button(row) {
        return focusable(`row:${rowId(row)}`, 'vt-row vt-row-button', [
            info(row.title, row.description)
        ], () => row.run());
    },

    notice(row, context) {
        return el('div', { className: `vt-notice vt-notice-${row.tone || 'info'}` }, [
            info(row.title, resolve(row.text, context.config))
        ]);
    },

    info(row, context) {
        return el('div', { className: 'vt-row vt-row-static' }, [
            info(row.title, row.description),
            el('span', { className: 'vt-row-value', textContent: resolve(row.value, context.config) ?? '' })
        ]);
    },

    text(row, context) {
        return el('div', { className: 'vt-text', textContent: resolve(row.text, context.config) });
    }
}

//builds the link shown below a toggle that has a page, while the toggle is on
function subLink(row, context) {
    const page = context.pages[row.page]
    const node = rowTypes.link({ page: row.page, title: resolve(page.title, context.locale), summary: row.summary }, context)
    node.classList.add('vt-row-sub')
    return node;
}

function renderRow(row, context) {
    const node = rowTypes[row.type](row, context)
    const active = (!row.dependsOn || context.config[row.dependsOn]) && !row.disabled;

    if (!active) {
        node.classList.add('vt-inactive')
        node.vtActivate = null;
        node.vtAdjust = null;
        node.querySelectorAll('input').forEach((input) => { input.disabled = true })
    }

    if (row.type === 'toggle' && row.page && active && context.config[row.key]) {
        return [ node, subLink(row, context) ];
    }

    return [ node ];
}

//removes hidden rows and falsy entries, so pages can use `condition && row`
function visibleRows(rows) { 
    return (rows || []).filter((row) => row && !row.hide);
}

function card(rows, context) {
    return el('div', { className: 'vt-card' }, visibleRows(rows).flatMap((row) => renderRow(row, context)));
}

function viewHeader({ title, description, count, badge, icon }) {
    return el('div', { className: 'vt-view-header' }, [
        icon ? el('img', { className: 'vt-view-icon', src: icon, alt: '' }) : null,
        el('div', { className: 'vt-view-heading' }, [
            el('h2', { className: 'vt-view-title', textContent: title || '' }),
            description ? el('p', { className: 'vt-view-description', textContent: description }) : null
        ]),
        count ? el('span', { className: 'vt-view-count', textContent: count }) : null,
        badge ? el('span', { className: 'vt-view-badge', textContent: badge }) : null
    ]);
}

function countFocusable(rows) {
    return visibleRows(rows).filter((row) => [ 'toggle', 'choice', 'range', 'link', 'button' ].includes(row.type)).length;
}

//shown under every category if the language file is missing strings
function translateLink(context) {
    const label = context.locale.generic.translate.replace('{language}', context.translation.name)

    return focusable('translate', 'vt-translate', [
        el('span', { textContent: label }),
        el('span', { className: 'vt-chevron', textContent: '›' })
    ], context.openTranslation);
}

function renderCategory(category, context) {
    const sections = category.sections.filter((section) => !section.hide && visibleRows(section.rows).length)
    const count = sections.reduce((n, section) => n + countFocusable(section.rows), 0)
    const meta = context.locale.categories[category.id] || {}

    return el('div', { className: 'vt-view' }, [
        viewHeader({
            title: meta.title,
            description: meta.description,
            count: context.locale.generic.option_count.replace('{count}', count)
        }),
        el('div', { className: 'vt-section-grid' }, sections.map((section) =>
            el('section', { className: 'vt-section' }, [
                el('h3', { className: 'vt-section-title', textContent: context.locale.sections[section.id] || '' }),
                card(section.rows, context)
            ])
        )),
        context.translation.complete ? null : translateLink(context)
    ]);
}

//sections comes from page.sections(), or from page.rows() wrapped as a single section
//parentTitle is the view the back button returns to, shown in the breadcrumb
function renderPage(page, sections, parentTitle, context) {
    const title = resolve(page.title, context.locale)

    return el('div', { className: 'vt-view vt-view-page' }, [
        focusable('back', 'vt-back', [
            el('span', { className: 'vt-chevron', textContent: '‹' }),
            el('span', { textContent: `${parentTitle} / ${resolve(page.crumb, context.locale) || title}` })
        ], () => context.goBack()),
        viewHeader({
            title,
            description: resolve(page.description, context.locale),
            badge: resolve(page.badge, context.locale),
            icon: page.icon
        }),
        ...sections.filter((section) => section && visibleRows(section.rows).length).map((section) =>
            el('section', { className: 'vt-section' }, [
                section.title ? el('h3', { className: 'vt-section-title', textContent: section.title }) : null,
                card(section.rows, context)
            ])
        )
    ]);
}

module.exports = {
    renderCategory,
    renderPage
}
