//force limited-memory if low_memory_mode is enabled

const configManager = require('../config')
const configOverrides = require('../util/configOverrides')

module.exports = () => {
    let config = configManager.get()

    if (config.low_memory_mode) {
        configOverrides.overrideEnv('env_isLimitedMemory', 'true')
    } else {
        configOverrides.removeEnv('env_isLimitedMemory')
    }
}