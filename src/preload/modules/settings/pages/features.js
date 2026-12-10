const { PIP_CORNERS, PIP_SIZES } = require('../../../../pip/helpers')

module.exports = {
    id: 'features',

    title: (locale) => locale.features.title,

    rows: (config, locale) => {
        const pipStrings = locale.features.settings.pip
        const pipSubDisabled = !(config.features_enabled && config.pip_feature)

        return [
            {
                type: 'toggle',
                key: 'music_mode_feature',
                title: locale.features.settings.music_mode.title,
                description: locale.features.settings.music_mode.description,
                dependsOn: 'features_enabled'
            },
            {
                type: 'toggle',
                key: 'remaining_time_feature',
                title: locale.features.settings.remaining_time.title,
                description: locale.features.settings.remaining_time.description,
                dependsOn: 'features_enabled'
            },
            {
                type: 'toggle',
                key: 'ultrawide_feature',
                title: locale.features.settings.ultrawide.title,
                description: locale.features.settings.ultrawide.description,
                dependsOn: 'features_enabled'
            },
            {
                type: 'toggle',
                key: 'pip_feature',
                title: pipStrings.title,
                description: pipStrings.description,
                dependsOn: 'features_enabled'
            },
            {
                type: 'toggle',
                key: 'pip_on_back',
                title: pipStrings.on_back_title,
                description: pipStrings.on_back_description,
                dependsOn: 'pip_feature',
                disabled: pipSubDisabled
            },
            {
                type: 'choice',
                key: 'pip_corner',
                title: pipStrings.corner_title,
                description: pipStrings.corner_description,
                options: PIP_CORNERS,
                format: (value) => pipStrings.corners[value] || value,
                dependsOn: 'pip_feature',
                disabled: pipSubDisabled
            },
            {
                type: 'choice',
                key: 'pip_size',
                title: pipStrings.size_title,
                description: pipStrings.size_description,
                options: PIP_SIZES,
                format: (value) => `${value}%`,
                dependsOn: 'pip_feature',
                disabled: pipSubDisabled
            }
        ];
    }
}
