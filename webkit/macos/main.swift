//VacuumTube for current versions of macOS, on the system's WebKit
//takes the place of the Electron main process: window, menus, settings file and the requests the page may not make itself.
//the page scripts are the same as in the version for old systems (see ../page and ../bundle.js)

import Cocoa
import VideoToolbox
import WebKit

let startURL = URL(string: "https://www.youtube.com/tv")!
let layoutWidth: CGFloat = 1280 //leanback is laid out for at least this many css pixels
let googleHosts = [ "youtube.com", "googlevideo.com", "ytimg.com", "ggpht.com", "google.com", "googleapis.com", "gstatic.com", "doubleclick.net", "googleusercontent.com", "youtube-nocookie.com", "youtu.be" ]

func isGoogle(_ host: String?) -> Bool {
    guard let host = host?.lowercased() else { return false }
    return googleHosts.contains { host == $0 || host.hasSuffix("." + $0) }
}

func json(_ object: Any) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: .fragmentsAllowed) else { return "null" }
    return String(decoding: data, as: UTF8.self)
}

func resource(_ name: String) -> String {
    guard let url = Bundle.main.url(forResource: name, withExtension: nil), let text = try? String(contentsOf: url, encoding: .utf8) else { return "" }
    return text.trimmingCharacters(in: .whitespacesAndNewlines)
}

// MARK: - Files

enum Files {
    static let applicationSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    static let folder = applicationSupport.appending(path: "VacuumTube WebKit")
    static let userstyles = folder.appending(path: "userstyles")
    static let config = folder.appending(path: "config.json")
    static let log = folder.appending(path: "app.log")

    static func prepare() {
        try? FileManager.default.createDirectory(at: userstyles, withIntermediateDirectories: true)
        if let size = try? log.resourceValues(forKeys: [ .fileSizeKey ]).fileSize, size > 500_000 {
            _ = try? FileManager.default.replaceItemAt(folder.appending(path: "app.old.log"), withItemAt: log)
        }
    }
}

let logDate: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"
    return formatter
}()

func log(_ message: String) {
    let line = Data("\(logDate.string(from: Date())) \(message)\n".utf8)
    if let handle = try? FileHandle(forWritingTo: Files.log) {
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: line)
        try? handle.close()
    } else {
        try? line.write(to: Files.log)
    }
}

// MARK: - App

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, NSToolbarDelegate, NSMenuItemValidation, NSToolbarItemValidation, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    var window: NSWindow!
    var webView: WKWebView!
    let pageScripts = WKUserContentController()

    let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
    let bundleSource = resource("main.js")
    lazy var hardware: [String: Bool] = {
        VTRegisterSupplementalVideoDecoderIfAvailable(kCMVideoCodecType_VP9)
        return [
            "h264": VTIsHardwareDecodeSupported(kCMVideoCodecType_H264),
            "vp9": VTIsHardwareDecodeSupported(kCMVideoCodecType_VP9),
            "av1": VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1)
        ]
    }()

    var config: [String: Any]?
    var configTimer: Timer?
    var deeplink = ""
    var keepOnTop = false
    var retryTimer: Timer? //set while the waiting page is shown
    var retryDelay: TimeInterval = 3

    // MARK: Launch

    func applicationDidFinishLaunching(_ notification: Notification) {
        Files.prepare()
        log("VacuumTube \(version) on macOS \(ProcessInfo.processInfo.operatingSystemVersionString), WebKit \(Bundle(for: WKWebView.self).object(forInfoDictionaryKey: "CFBundleVersion") ?? "?")")
        log("video decoded by the graphics chip: \(hardware.keys.sorted().map { "\($0) \(hardware[$0]! ? "yes" : "no")" }.joined(separator: ", "))")

        if let link = CommandLine.arguments.dropFirst().first(where: { !$0.hasPrefix("-") && $0.contains("youtu") }) {
            deeplink = link.hasPrefix("http") ? link : "https://" + link
        }

        loadConfig()
        buildMenus()
        buildWindow()
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(webView)
        NSApp.activate()
        webView.load(URLRequest(url: startURL))

        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self, self.retryTimer != nil else { return }
            self.retryDelay = 3
            self.retryLater()
        }

        if CommandLine.arguments.contains("--fullscreen") || config?["fullscreen"] as? Bool == true {
            DispatchQueue.main.async { self.window.toggleFullScreen(nil) }
        }
    }

    func buildWindow() {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController = pageScripts
        configuration.mediaTypesRequiringUserActionForPlayback = [] //videos start without a click, like on a tv
        pageScripts.add(self, name: "vacuumtube")
        installPageScripts()

        //neither of these has a public switch on macos
        let preferences = configuration.preferences
        if preferences.responds(to: Selector(("_setAllowsPictureInPictureMediaPlayback:"))) {
            preferences.setValue(true, forKey: "allowsPictureInPictureMediaPlayback")
        }
        disableFeature("TrustedTypesEnabled", in: preferences) //youtube's policy asks for trusted types, which breaks code leanback itself relies on. the electron version strips it from the header

        let frame = NSRect(x: 0, y: 0, width: 1280, height: 720)
        webView = WKWebView(frame: frame, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.underPageBackgroundColor = .black
        webView.isInspectable = true
        webView.customUserAgent = resource("user-agent.txt").replacingOccurrences(of: "@YEAR@", with: String(Calendar(identifier: .gregorian).component(.year, from: Date())))

        window = NSWindow(contentRect: frame, styleMask: [ .titled, .closable, .miniaturizable, .resizable ], backing: .buffered, defer: false)
        window.title = "VacuumTube"
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentView = webView
        window.contentAspectRatio = NSSize(width: 16, height: 9)
        window.contentMinSize = NSSize(width: 720, height: 405) //narrower, webkit stops shrinking the letters (its smallest is 9 px) and the page gets cut off
        window.tabbingMode = .disallowed

        let toolbar = NSToolbar(identifier: "main")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        window.toolbar = toolbar
        window.toolbarStyle = .unifiedCompact
        window.setContentSize(frame.size) //the toolbar made it taller

        applyKeepOnTop(config?["keep_on_top"] as? Bool == true)
        window.center()
        window.setFrameAutosaveName("main")
        applyZoom()
    }

    func disableFeature(_ key: String, in preferences: WKPreferences) {
        let list = Selector(("_features")), set = Selector(("_setEnabled:forFeature:"))
        guard WKPreferences.responds(to: list), preferences.responds(to: set),
            let features = (WKPreferences.self as AnyObject).perform(list)?.takeUnretainedValue() as? [NSObject],
            let feature = features.first(where: { $0.value(forKey: "key") as? String == key })
        else { return log("this WebKit has no switch for \(key)") }

        typealias Setter = @convention(c) (AnyObject, Selector, ObjCBool, AnyObject) -> Void
        unsafeBitCast(preferences.method(for: set), to: Setter.self)(preferences, set, false, feature)
    }

    // MARK: Settings

    func loadConfig() {
        //the first start takes over the settings of the electron version
        for file in [ Files.config, Files.applicationSupport.appending(path: "VacuumTube/config.json") ] {
            guard let data = try? Data(contentsOf: file) else { continue }
            config = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            if config != nil { return }
            log("\(file.lastPathComponent) isn't valid")
            if file == Files.config { try? FileManager.default.copyItem(at: file, to: file.appendingPathExtension("old")) }
        }
    }

    //settings like volume change in bursts, so writing waits for a quiet moment
    func configChanged() {
        configTimer?.invalidate()
        configTimer = .scheduledTimer(withTimeInterval: 0.5, repeats: false) { [weak self] _ in self?.saveConfig() }
    }

    func saveConfig() {
        guard configTimer != nil, let config else { return }
        configTimer?.invalidate()
        configTimer = nil
        do {
            try JSONSerialization.data(withJSONObject: config, options: [ .prettyPrinted, .sortedKeys ]).write(to: Files.config, options: .atomic)
        } catch {
            log("couldn't save the settings: \(error.localizedDescription)")
        }
        installPageScripts() //a reload starts from what's current
    }

    func changeConfig(_ key: String, _ value: Bool) {
        config = (config ?? [:]).merging([ key: value ]) { $1 }
        configChanged()
        send("config-patch", [ key: value ])
    }

    // MARK: Page

    func installPageScripts() {
        let styles = ((try? FileManager.default.contentsOfDirectory(at: Files.userstyles, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension.lowercased() == "css" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
            .compactMap { url in (try? String(contentsOf: url, encoding: .utf8)).map { [ "filename": url.lastPathComponent, "css": $0 ] } }

        let launchData: [String: Any] = [
            "hostname": Host.current().localizedName ?? "Mac",
            "deeplink": deeplink,
            "userstyles": styles,
            "config": config ?? NSNull(),
            "launcherVersion": version,
            "hardware": hardware,
            "memoryGB": Double(ProcessInfo.processInfo.physicalMemory) / 1_073_741_824
        ]

        pageScripts.removeAllUserScripts()
        for source in [ "window.__vtLaunchData = \(json(launchData));", bundleSource ] {
            pageScripts.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        }
    }

    func send(_ type: String, _ payload: Any = NSNull()) {
        webView?.evaluateJavaScript("window.__vacuumtubeDispatch?.(...\(json([ type, payload ]))); undefined")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard isGoogle(message.frameInfo.securityOrigin.host), let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        let payload = body["payload"]

        switch type {
        case "save-config":
            guard let new = payload as? [String: Any] else { return }
            config = new
            configChanged()
        case "set-fullscreen":
            if payload as? Bool != window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }
        case "set-on-top":
            applyKeepOnTop(payload as? Bool == true)
        case "fetch":
            if let request = payload as? [String: Any] { fetch(request) }
        case "open-external":
            if let text = payload as? String, let url = URL(string: text) { openExternally(url) }
        case "open-userstyles-folder":
            NSWorkspace.shared.open(Files.userstyles)
        case "reload":
            reloadPage(nil)
        case "now-playing":
            let title = (payload as? [String: Any])?["title"] as? String ?? ""
            window.title = title.isEmpty ? "VacuumTube" : title
        case "boot-status":
            guard let status = payload as? [String: Any] else { return }
            log(status["ok"] as? Bool == true ? "the tv interface started" : "the tv interface didn't start: \(status["reason"] ?? "")")
        case "log":
            log("page \(payload ?? "")")
        default:
            break
        }
    }

    //third party requests (sponsorblock, dearrow, return youtube dislike), which the page's policy would block
    func fetch(_ request: [String: Any]) {
        guard let id = request["id"] else { return }
        guard let url = URL(string: request["url"] as? String ?? ""), url.scheme == "https", !isGoogle(url.host()) else {
            return send("fetch-result", [ "id": id, "error": "request not allowed" ])
        }

        var urlRequest = URLRequest(url: url, timeoutInterval: 20)
        urlRequest.httpMethod = request["method"] as? String ?? "GET"
        for (name, value) in request["headers"] as? [String: String] ?? [:] { urlRequest.setValue(value, forHTTPHeaderField: name) }
        urlRequest.setValue("VacuumTube/\(version)", forHTTPHeaderField: "User-Agent")
        urlRequest.httpBody = (request["body"] as? String).map { Data($0.utf8) }

        URLSession.shared.dataTask(with: urlRequest) { data, response, error in
            var result: [String: Any] = [ "id": id ]
            if let response = response as? HTTPURLResponse {
                result["status"] = response.statusCode
                result["statusText"] = HTTPURLResponse.localizedString(forStatusCode: response.statusCode)
                result["headers"] = Dictionary(uniqueKeysWithValues: response.allHeaderFields.map { ("\($0)", "\($1)") })
                result["body"] = String(decoding: data ?? Data(), as: UTF8.self)
            } else {
                result["error"] = error?.localizedDescription ?? "no response"
            }
            DispatchQueue.main.async { self.send("fetch-result", result) }
        }.resume()
    }

    func openExternally(_ url: URL) {
        if [ "https", "http" ].contains(url.scheme?.lowercased()) { NSWorkspace.shared.open(url) }
    }

    // MARK: Navigation

    //the window only ever shows youtube/google pages (sign-in included), anything else goes to the default browser
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, action.targetFrame?.isMainFrame == true, [ "https", "http" ].contains(url.scheme?.lowercased()), !isGoogle(url.host()) else {
            return decisionHandler(.allow)
        }
        openExternally(url)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { openExternally(url) } //window.open and target=_blank
        return nil
    }

    func webViewDidClose(_ webView: WKWebView) { NSApp.terminate(nil) } //"exit" in leanback

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if isGoogle(webView.url?.host()) { stopWaiting() }
        applyZoom()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        log("the page's process quit, reloading")
        reloadPage(nil)
    }

    //voice search. macos asks the user itself the first time
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(type == .microphone && isGoogle(origin.host) ? .grant : .deny)
    }

    //no network (after waking, on a new wi-fi network...): waits for it instead of giving up
    func failed(_ error: Error) {
        let code = (error as NSError).code
        if code == NSURLErrorCancelled || (error as NSError).domain == "WebKitErrorDomain" { return }
        log("couldn't load the page: \(error.localizedDescription) (\(code))")

        if retryTimer == nil {
            webView.loadHTMLString("""
                <!doctype html><meta charset="utf-8"><style>
                html, body { margin: 0; height: 100%; background: #0f0f0f; color: #f1f1f1; font: 17px system-ui; }
                body { display: grid; place-content: center; text-align: center; gap: 6px; cursor: default; user-select: none; } small { color: #aaa; }
                </style><div>Waiting for the network</div><small>YouTube loads as soon as it can be reached.</small>
                """, baseURL: nil)
        } else {
            retryDelay = min(retryDelay * 2, 60)
        }
        retryLater()
    }

    func retryLater() {
        retryTimer?.invalidate()
        retryTimer = .scheduledTimer(withTimeInterval: retryDelay, repeats: false) { [weak self] _ in self?.webView.load(URLRequest(url: startURL, timeoutInterval: 20)) }
    }

    func stopWaiting() {
        retryTimer?.invalidate()
        retryTimer = nil
        retryDelay = 3
    }

    // MARK: Window

    //narrower windows show the layout scaled down
    func applyZoom() {
        let zoom = min(1, max(webView.bounds.width, 1) / layoutWidth)
        if webView.pageZoom != zoom { webView.pageZoom = zoom }
    }

    func windowDidResize(_ notification: Notification) { applyZoom() }
    func windowDidEnterFullScreen(_ notification: Notification) { changeConfig("fullscreen", true) }
    func windowDidExitFullScreen(_ notification: Notification) { changeConfig("fullscreen", false) }

    func window(_ window: NSWindow, willUseFullScreenPresentationOptions proposedOptions: NSApplication.PresentationOptions = []) -> NSApplication.PresentationOptions {
        [ .fullScreen, .autoHideToolbar, .autoHideMenuBar, .autoHideDock ]
    }

    func applyKeepOnTop(_ onTop: Bool) {
        keepOnTop = onTop
        window.level = onTop ? .floating : .normal
        window.collectionBehavior = onTop ? [ .fullScreenPrimary, .canJoinAllSpaces ] : .fullScreenPrimary
        window.toolbar?.validateVisibleItems()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { saveConfig() }

    // MARK: Actions

    @objc func reloadPage(_ sender: Any?) {
        stopWaiting()
        saveConfig()
        installPageScripts()
        webView.load(URLRequest(url: startURL))
    }

    @objc func toggleSettings(_ sender: Any?) { send("toggle-settings") }
    @objc func togglePictureInPicture(_ sender: Any?) { send("toggle-picture-in-picture") }
    @objc func toggleKeepOnTop(_ sender: Any?) {
        applyKeepOnTop(!keepOnTop)
        changeConfig("keep_on_top", keepOnTop)
    }
    @objc func showDataFolder(_ sender: Any?) { NSWorkspace.shared.open(Files.folder) }
    @objc func showLog(_ sender: Any?) { NSWorkspace.shared.open(Files.log) }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(toggleKeepOnTop) { item.state = keepOnTop ? .on : .off }
        return true
    }

    func validateToolbarItem(_ item: NSToolbarItem) -> Bool {
        if item.action == #selector(toggleKeepOnTop) {
            item.image = NSImage(systemSymbolName: keepOnTop ? "pin.fill" : "pin", accessibilityDescription: item.label)
            item.toolTip = keepOnTop ? "Stop keeping the window on top" : "Keep the window on top"
        }
        return true
    }

    // MARK: Toolbar and menus

    static let pictureInPicture = NSToolbarItem.Identifier("pictureInPicture"), onTop = NSToolbarItem.Identifier("keepOnTop")

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { [ .flexibleSpace, App.pictureInPicture, App.onTop ] }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarDefaultItemIdentifiers(toolbar) }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier, willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        let item = NSToolbarItem(itemIdentifier: identifier)
        item.target = self
        item.isBordered = true
        if identifier == App.pictureInPicture {
            item.label = "Picture in Picture"
            item.toolTip = "Show the video in a small window"
            item.image = NSImage(systemSymbolName: "pip.enter", accessibilityDescription: item.label)
            item.action = #selector(togglePictureInPicture)
        } else {
            item.label = "Keep on Top"
            item.image = NSImage(systemSymbolName: "pin", accessibilityDescription: item.label)
            item.action = #selector(toggleKeepOnTop)
        }
        return item
    }

    func buildMenus() {
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            item.submenu = NSMenu(title: title)
            item.submenu!.items = items
            return item
        }
        func item(_ title: String, _ action: Selector, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command, own: Bool = false) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            if own { item.target = self }
            return item
        }

        let windowMenu = menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize), "m"),
            item("Zoom", #selector(NSWindow.performZoom)),
            item("Keep on Top", #selector(toggleKeepOnTop), "t", [ .command, .option ], own: true),
            .separator(),
            item("Close", #selector(NSWindow.performClose), "w")
        ])
        NSApp.mainMenu = NSMenu(title: "")
        NSApp.mainMenu!.items = [
            menu("VacuumTube", [
                item("About VacuumTube", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
                .separator(),
                item("Settings…", #selector(toggleSettings), ",", own: true),
                item("Show Data Folder", #selector(showDataFolder), own: true),
                item("Show Log", #selector(showLog), own: true),
                .separator(),
                item("Hide VacuumTube", #selector(NSApplication.hide), "h"),
                item("Hide Others", #selector(NSApplication.hideOtherApplications), "h", [ .command, .option ]),
                item("Show All", #selector(NSApplication.unhideAllApplications)),
                .separator(),
                item("Quit VacuumTube", #selector(NSApplication.terminate), "q")
            ]),
            menu("Edit", [
                item("Undo", Selector(("undo:")), "z"),
                item("Redo", Selector(("redo:")), "z", [ .command, .shift ]),
                .separator(),
                item("Cut", #selector(NSText.cut), "x"),
                item("Copy", #selector(NSText.copy), "c"),
                item("Paste", #selector(NSText.paste), "v"),
                item("Select All", #selector(NSText.selectAll), "a")
            ]),
            menu("View", [
                item("Reload", #selector(reloadPage), "r", own: true),
                item("Picture in Picture", #selector(togglePictureInPicture), "p", [ .command, .option ], own: true),
                .separator(),
                item("Enter Full Screen", #selector(NSWindow.toggleFullScreen), "f", [ .command, .control ])
            ]),
            windowMenu
        ]
        NSApp.windowsMenu = windowMenu.submenu
    }
}

let app = App()
NSApplication.shared.delegate = app
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.run()
