//what the app hands over before the page starts
const data = window.__vtLaunchData || {};
delete window.__vtLaunchData;

module.exports = {
    hostname: data.hostname || '',
    deeplink: data.deeplink || null,
    userstyles: data.userstyles || [],
    config: data.config || null,
    launcherVersion: data.launcherVersion || '',
    hardware: data.hardware || {} //which kinds of video the graphics chip decodes
};
