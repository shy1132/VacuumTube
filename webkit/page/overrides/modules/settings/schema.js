//the settings pages of src/preload, with this version's own three switches added to the video quality section
const schema = require('original/modules/settings/schema');

const own = [
    {
        type: 'toggle',
        key: 'legacy_max_30fps',
        title: 'Limit to 30 fps',
        description: 'Hides 60 fps streams, for graphics cards that cannot decode video. Switched on by itself for those, and when playback falls behind'
    },
    {
        type: 'toggle',
        key: 'legacy_max_720p',
        title: 'Limit to 720p',
        description: 'Hides streams above 720p, for graphics cards that cannot decode video. Switched on by itself for those, and when playback falls behind'
    },
    {
        type: 'toggle',
        key: 'legacy_prefer_hardware',
        title: 'Prefer GPU video decoding',
        description: 'Where the graphics card can decode H.264, plays only H.264, so the card decodes instead of the processor. Takes effect on the next video'
    }
];

module.exports = locale => {
    const pages = schema(locale);
    for (const page of pages) {
        for (const section of page.sections) {
            if (section.id !== 'quality') continue;
            const before = section.rows.findIndex(row => row.key === 'hardware_decoding');
            section.rows.splice(before < 0 ? section.rows.length : before, 0, ...own);
        }
    }
    return pages;
};
