# VacuumTube on WebKit

VacuumTube for OS X 10.9 Mavericks, 10.10 Yosemite and 10.11 El Capitan, which the Electron version doesn't run on.

For macOS 15 and later there is a version of its own in [`macos`](macos/README.md).

It is a small native app (`main.m`) that takes the place of the Electron main process. It shows Leanback in the Mac's own WebKit view, and loads the same modules from `src/preload` into the page as a user script. Nothing in `src` is changed for it, and nothing in `src` depends on it.

| System | Web engine | What has to be there |
| --- | --- | --- |
| 10.9 | [Aqua WebKit](https://github.com/Wowfunhappy/WebKit) by Wowfunhappy, a current WebKit for Mavericks | installed on the Mac |
| 10.10 | the one Safari brings | Safari 10.1.2, from Software Update |
| 10.11 | the one Safari brings | Safari 11.1.2, from Software Update |

The app says so itself if the engine is missing or too old. `VacuumTube.app/Contents/MacOS/VacuumTube --check` in Terminal prints what it found.

## Building

On any Mac with Node.js and Xcode's command line tools:

```sh
cd webkit
npm install
./build.sh
```

This makes `webkit/build/VacuumTube.app`. `node bundle.js <folder>` makes only the page scripts, on any system.

Aqua WebKit is not in this repository and the build doesn't download it. The app can also carry its own copy in `Contents/Frameworks/AquaWebKit`, and then uses that one on a Mac where it isn't installed.

## How it fits together

- `main.m`: window, menus, settings file, full screen, certificates, and the requests the page may not make itself. It is compiled twice: `VacuumTube` for 10.9, which hands over to `VacuumTube-Safari` on 10.10 and 10.11.
- `bundle.js`: puts everything for the page into one file with esbuild. If a file it depends on in `src` has moved, it stops with an error.
- `page/shims`: what the modules expect from Electron and Node.js (`ipcRenderer`, `fs`, `os`...), done by the native app, and a few fixes for older WebKits.
- `page/overrides`: files that replace the one with the same path in `src/preload` (`config.js`, `util/css.js`, `modules/h5vcc/index.js` and `modules/settings/schema.js`), and one that only exists here, `modules/fix-exit.js`.
- `page/polyfills.js`: what Safari 10 and 11 lack.

New modules in `src/preload/modules` are picked up by themselves.

## What works, and where it was tried

Version 0.6.5 of this app, compiled from this same `main.m`, played video on one 2007 laptop (an Acer Aspire 5920G set up as a Mac: Core 2 Duo, GeForce 8600M GS) on 10.9.5, 10.10.5 and 10.11.6. Its graphics card can't decode H.264, so the processor does it. Other versions of it have played real YouTube videos on that laptop and on a second one, an Acer Aspire 8730G (GeForce 9600M GT), and were mostly stable on 10.9 to 10.11.

Measured on the 5920G, where one processor core is 100 %:

| System | 720p at 30 fps | 1080p at 30 fps |
| --- | --- | --- |
| 10.9.5 | 97 % | not measured |
| 10.11.6 | 61 % | 125 % |

On such a Mac the app starts with "Limit to 30 fps" and "Limit to 720p" switched on. They are ordinary switches on the Playback page.

The build in this folder is put together from the current `src`. It was compiled with Xcode 16.4 and started on an Intel Mac with macOS 15.8 (one of GitHub's), where it opened YouTube's home screen, signed out. No video was played there, because YouTube asks a cloud computer to sign in first. The page scripts were also checked on YouTube's real page in Chromium, including the settings.

Not tried:

- This newest build on 10.9, 10.10 or 10.11 itself.
- 10.9 with Aqua WebKit carried inside the app instead of installed (at least there is no log that shows it).
- macOS 10.12 to 14. Nothing in the app rules them out.

## Limits

- Device discovery (DIAL) is left out.
- No updater, and no signing: the first start needs a right-click and Open.
- Settings, sign-in and log are in `~/Library/Application Support/VacuumTube Legacy`, apart from the normal VacuumTube.

## Licence

MIT, like the rest of VacuumTube. Aqua WebKit has its own licences and is not part of this.
