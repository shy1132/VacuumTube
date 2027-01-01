# VacuumTube for current versions of macOS, on WebKit

For macOS 15 Sequoia and 26 Tahoe. Like the version for old systems one folder up, a small native app (`main.swift`, AppKit and WKWebView) takes the place of the Electron main process and loads the same modules from `src/preload`. It is written new for today's macOS, so it has none of the workarounds for old systems. Nothing in `src` is changed for it.

What it gains over Electron on a Mac:

- The app is a little over 1 MB, since the browser engine is the one macOS already has.
- Only video formats that the graphics chip decodes are offered to YouTube, as long as there is one. YouTube otherwise picks VP9 or AV1, which many Intel Macs can only decode with the processor. "Hardware Decoding" in the settings switches this off, for example to get 1440p and 4K on a chip that only decodes H.264.
- A native window: title bar in the system's light or dark look, picture in picture, media keys and Control Center, Retina, full screen in its own space.
- Voice search with macOS's own microphone question.
- After a loss of the network it waits and loads by itself, and it recovers when the page's process quits.

## Building

On a Mac with Node.js and Xcode 26:

```sh
cd webkit
npm install
macos/build.sh                  # Intel and Apple silicon
ARCHS=x86_64 macos/build.sh     # one of them
```

This makes `webkit/build/macos/VacuumTube.app`, signed for local use only.

## How it fits together

- `main.swift`: window, toolbar, menus, settings file, and the requests the page may not make itself.
- `../bundle.js <folder> macos`: puts everything for the page into one file. A file in `../page/macos` takes the place of the one with the same name in `../page`; the rest is shared with the version for old systems, so a fix there reaches both. What that version is built from stays the same.
- `../page/macos/shims/codecs.js`: the choice of video formats.

Two settings of WebKit have no public switch on macOS and are set by name: picture in picture, and trusted types, which YouTube's policy asks for and which the Electron version takes out of the header. If a later WebKit drops them, the app goes on without them and says so in its log.

## Keys

The same as in the Electron version, and Cmd+, for the settings, Ctrl+Cmd+F for full screen, Option+Cmd+P for picture in picture, Option+Cmd+T to keep the window on top.

## Where it was tried

It has played real YouTube video on a laptop, a Dell XPS 15 9550 set up as a Mac, with macOS 26.

The rest was tried on two of GitHub's Intel Macs, with macOS 26.7.3 and 15.8.3, built with Xcode 26. On both: start, home, search, settings, light and dark title bar, a small window, an H.264 test film with sound, the play/pause key, picture in picture, the sign-in page, recovery after the page's process was killed, and quitting. Full screen and back on 15.8.3.

GitHub's Macs have no graphics chip that decodes video, so the processor did all of the work and dropped 1 to 5 of 100 pictures of the 720p test film.

Idle on the sign-in page, the app and its web processes took 3 to 4 % of a processor core. With the change in the branch `fix/idle-timers`, which stops looking for controllers on every frame, it was 0.1 to 3 %.

Not tried:

- A real YouTube video on macOS 15.
- Whether a graphics chip does the decoding: there is no log of that from the laptop yet.
- Full screen on macOS 26: it didn't work for any app on GitHub's machine, TextEdit included.
- Voice search and Apple silicon.

## Limits

- Device discovery (DIAL) is left out, and there is no updater.
- The window can't get narrower than 720 points. Below that, WebKit stops shrinking the letters and the page would be cut off.
- Settings, user styles and the log are in `~/Library/Application Support/VacuumTube WebKit`. The first start takes over the settings of the Electron version. The sign-in doesn't come over.
