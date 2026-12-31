//the settings pages of src/preload, without the switches that can't do anything here
const schema = require('original/modules/settings/schema');

module.exports = locale => {
    const pages = schema(locale);
    for (const page of pages) for (const section of page.sections || []) section.rows = section.rows.filter(row => row.key !== 'no_window_decorations');
    return pages;
};
