var launchData = require('shims/launch-data');
module.exports = {
    hostname: () => launchData.hostname || 'Mac',
    platform: () => 'darwin'
};
