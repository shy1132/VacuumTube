//hardcode enable_bedrock_networking to true because xhrModifiers depends on it
//...in the future, we should probably just support modifiers for fetch

const configOverrides = require('../util/configOverrides')

module.exports = () => {
    configOverrides.environmentOverrides.push({
        flags: {
            enable_bedrock_networking: true
        }
    })
}