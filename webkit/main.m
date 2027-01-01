// VacuumTube for OS X 10.9 Mavericks, on Aqua WebKit.
//
// A single-window app that shows YouTube's TV interface in a WKWebView and loads VacuumTube's features
// (Resources/main.js, built from upstream's preload modules) into the page as a user script.
// This file takes the place of upstream's Electron main process.
//
// Built three ways from this file: for OS X 10.9 with Aqua WebKit installed; with VT_SYSTEM_WEBKIT for OS X 10.10 and
// 10.11, where it uses the WebKit that the installed Safari brings (Safari 10.1.2 or later); and with
// VT_EMBEDDED_WEBKIT as the first executable of the one app for 10.9 to 10.11, which carries Aqua WebKit for 10.9 and
// hands over to the VT_SYSTEM_WEBKIT build beside it on 10.10 and 10.11 (see VTUseEmbeddedWebKit).
//
// Written to compile with the tools Mavericks has (Xcode 5/6 command line tools, 10.9 SDK), so: no nullability,
// generics or @available. It doesn't include any WebKit header: which headers a Mac has for the modern WebKit API
// depends on how WebKit was installed there, and the 10.9 SDK has none. Instead, every WebKit class is looked up
// at runtime (which also lets the app start and explain itself where Aqua WebKit isn't installed), objects are
// held as `id`, and the handful of methods used are declared below. Private WebKit methods are called through
// objc_msgSend after a respondsToSelector check.

#import <Cocoa/Cocoa.h>
#import <CoreAudio/CoreAudio.h>
#import <CoreMedia/CoreMedia.h>
#import <IOKit/IOKitLib.h>
#import <Security/Security.h>
#import <VideoToolbox/VideoToolbox.h>
#import <libproc.h>
#import <mach-o/dyld.h>
#import <sys/utsname.h>
#import <objc/message.h>
#import <sys/proc_info.h>

// The WebKit API this file uses, declared so the compiler knows the method signatures.
// WKWebView, WKWebViewConfiguration, WKUserContentController, WKUserScript, WKScriptMessage, WKNavigationAction, WKFrameInfo.
// A protocol rather than a category, so these names can't be confused with same-named methods elsewhere in Cocoa.
@protocol VTWebKitAPI <NSObject>
- (id)initWithFrame:(NSRect)frame configuration:(id)configuration;
- (id)initWithSource:(NSString *)source injectionTime:(NSInteger)injectionTime forMainFrameOnly:(BOOL)forMainFrameOnly;
- (id<VTWebKitAPI>)userContentController;
- (id)preferences;
- (void)addScriptMessageHandler:(id)handler name:(NSString *)name;
- (void)addUserScript:(id)userScript;
- (void)removeAllUserScripts;
- (void)evaluateJavaScript:(NSString *)script completionHandler:(void (^)(id result, NSError *error))completionHandler;
- (void)setNavigationDelegate:(id)delegate;
- (void)setUIDelegate:(id)delegate;
- (id)loadRequest:(NSURLRequest *)request;
- (id)loadHTMLString:(NSString *)string baseURL:(NSURL *)baseURL;
- (id)body;
- (NSURLRequest *)request;
- (id<VTWebKitAPI>)targetFrame;
- (BOOL)isMainFrame;
@end

enum {
    VTUserScriptInjectionTimeAtDocumentStart = 0, // WKUserScriptInjectionTimeAtDocumentStart
    VTNavigationActionPolicyCancel = 0,           // WKNavigationActionPolicyCancel
    VTNavigationActionPolicyAllow = 1             // WKNavigationActionPolicyAllow
};

static NSString *const VTStartURL = @"https://www.youtube.com/tv";
static NSString *const VTHandlerName = @"vacuumtube";
static const CGFloat VTLayoutWidth = 1280; // the tv interface is laid out for at least this many css pixels

#pragma mark - Paths and logging

static NSString *VTSupportDirectory(void) {
    static NSString *directory = nil;
    if (!directory) {
        NSString *base = [NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES) firstObject];
        directory = [base stringByAppendingPathComponent:@"VacuumTube Legacy"];
        [[NSFileManager defaultManager] createDirectoryAtPath:[directory stringByAppendingPathComponent:@"userstyles"]
                                  withIntermediateDirectories:YES attributes:nil error:NULL];
    }
    return directory;
}

static NSString *VTLogPath(void) {
    return [VTSupportDirectory() stringByAppendingPathComponent:@"app.log"];
}

static void VTLog(NSString *format, ...) {
    va_list arguments;
    va_start(arguments, format);
    NSString *message = [[NSString alloc] initWithFormat:format arguments:arguments];
    va_end(arguments);

    NSLog(@"%@", message);

    static NSDateFormatter *formatter = nil;
    if (!formatter) {
        formatter = [[NSDateFormatter alloc] init];
        [formatter setDateFormat:@"yyyy-MM-dd HH:mm:ss"];
    }

    NSString *line = [NSString stringWithFormat:@"%@ %@\n", [formatter stringFromDate:[NSDate date]], message];
    NSString *path = VTLogPath();
    NSFileHandle *handle = [NSFileHandle fileHandleForWritingAtPath:path];
    if (!handle) {
        [[NSFileManager defaultManager] createFileAtPath:path contents:nil attributes:nil];
        handle = [NSFileHandle fileHandleForWritingAtPath:path];
    }
    [handle seekToEndOfFile];
    [handle writeData:[line dataUsingEncoding:NSUTF8StringEncoding]];
    [handle closeFile];
}

// JSON that is also safe to paste into JavaScript source
static NSString *VTJSONString(id object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:NULL];
    if (!data) return @"null";

    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    // U+2028 and U+2029 are fine in JSON but end a line in JavaScript source
    json = [json stringByReplacingOccurrencesOfString:[NSString stringWithFormat:@"%C", (unichar)0x2028] withString:@"\\u2028"];
    json = [json stringByReplacingOccurrencesOfString:[NSString stringWithFormat:@"%C", (unichar)0x2029] withString:@"\\u2029"];
    return json;
}

static BOOL VTIsGoogleHost(NSString *host) {
    static NSArray *hosts = nil;
    if (!hosts) {
        hosts = @[ @"youtube.com", @"googlevideo.com", @"ytimg.com", @"ggpht.com", @"google.com", @"googleapis.com",
                   @"gstatic.com", @"doubleclick.net", @"googleusercontent.com", @"youtube-nocookie.com", @"youtu.be" ];
    }

    host = [host lowercaseString];
    for (NSString *candidate in hosts) {
        if ([host isEqualToString:candidate] || [host hasSuffix:[@"." stringByAppendingString:candidate]]) return YES;
    }
    return NO;
}

#pragma mark - App

// also acts as the web view's navigation delegate, UI delegate and script message handler (WebKit finds those methods by name)
@interface VTAppDelegate : NSObject <NSApplicationDelegate, NSWindowDelegate, NSURLSessionDelegate>
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) id<VTWebKitAPI> webView;           // WKWebView
@property (nonatomic, strong) id<VTWebKitAPI> contentController; // WKUserContentController
@property (nonatomic, strong) NSDictionary *config;            // what the page last saved, nil until it has
@property (nonatomic, strong) NSMutableDictionary *styleSheets; // id -> _WKUserStyleSheet
@property (nonatomic, copy) NSString *bundleSource;
@property (nonatomic, copy) NSString *version;
@property (nonatomic, copy) NSString *deeplink;
@property (nonatomic, assign) BOOL configDirty;
@property (nonatomic, assign) AudioObjectID watchedOutput;     // the output device whose sample rate is being watched
@property (nonatomic, assign) Float64 watchedRate;
@property (nonatomic, copy) AudioObjectPropertyListenerBlock outputListener;
@property (nonatomic, strong) NSArray *extraRoots;              // SecCertificateRefs from Resources/roots.pem, if there is one
@property (nonatomic, strong) NSURLSession *session;            // for requests the app makes for the page
@property (nonatomic, copy) NSString *polyfillSource;           // system webkit only
@property (nonatomic, strong) NSArray *userAgents;              // system webkit only: identities to try, newest first
@property (nonatomic, assign) NSInteger userAgentIndex;
@property (nonatomic, assign) BOOL bootAnswered;                // whether the current page load has reported its start
@property (nonatomic, assign) BOOL waitingForNetwork;           // showing the offline page, retrying
@property (nonatomic, assign) NSTimeInterval retryDelay;
@property (nonatomic, assign) BOOL keepOnTop;
@property (nonatomic, assign) BOOL videoPlaying;
@property (nonatomic, strong) NSTimer *audioWatchdog;           // checks the output is really playing while a video plays
@property (nonatomic, assign) NSInteger silentChecks;
@property (nonatomic, strong) NSDate *lastAudioRecovery;
@property (nonatomic, assign) BOOL hardwareH264;                // the graphics card decodes h.264
@property (nonatomic, strong) NSDictionary *threadTimes;        // thread -> cpu seconds, of webkit's content process at the last look
@property (nonatomic, assign) pid_t threadTimesProcess;
@property (nonatomic, assign) NSTimeInterval threadTimesTaken;
@end

@implementation VTAppDelegate

#pragma mark Files

- (NSString *)configPath {
    return [VTSupportDirectory() stringByAppendingPathComponent:@"config.json"];
}

- (NSString *)userstylesPath {
    return [VTSupportDirectory() stringByAppendingPathComponent:@"userstyles"];
}

- (NSString *)resource:(NSString *)name {
    NSString *path = [[[NSBundle mainBundle] resourcePath] stringByAppendingPathComponent:name];
    NSString *text = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:NULL];
    return [text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
}

- (void)loadConfig {
    NSData *data = [NSData dataWithContentsOfFile:[self configPath]];
    if (!data) return;

    id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if ([parsed isKindOfClass:[NSDictionary class]]) {
        self.config = parsed;
    } else {
        NSString *backup = [[self configPath] stringByAppendingString:@".old"];
        [[NSFileManager defaultManager] removeItemAtPath:backup error:NULL];
        [[NSFileManager defaultManager] moveItemAtPath:[self configPath] toPath:backup error:NULL];
        VTLog(@"config.json wasn't valid, moved it to config.json.old and starting with defaults");
    }
}

- (void)saveConfigIfNeeded {
    if (!self.configDirty || !self.config) return;
    self.configDirty = NO;

    NSError *error = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:self.config options:NSJSONWritingPrettyPrinted error:&error];
    if (!data || ![data writeToFile:[self configPath] options:NSDataWritingAtomic error:&error]) {
        VTLog(@"failed to write config.json: %@", error);
        self.configDirty = YES;
    }
}

- (NSArray *)userstyles {
    NSMutableArray *styles = [NSMutableArray array];
    NSArray *names = [[NSFileManager defaultManager] contentsOfDirectoryAtPath:[self userstylesPath] error:NULL];

    for (NSString *name in [names sortedArrayUsingSelector:@selector(compare:)]) {
        if ([name hasPrefix:@"."] || ![[[name pathExtension] lowercaseString] isEqualToString:@"css"]) continue;

        NSString *path = [[self userstylesPath] stringByAppendingPathComponent:name];
        NSString *css = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:NULL];
        if (!css) css = [NSString stringWithContentsOfFile:path encoding:NSISOLatin1StringEncoding error:NULL];
        if (css) [styles addObject:@{ @"filename": name, @"css": css }];
    }

    return styles;
}

#pragma mark Page scripts

// Runs before anything of the page's: first the data the bundle can't find out for itself, then the bundle.
// Called again whenever the config changes, so a reload starts from what's current.
- (void)installUserScripts {
    NSString *hostname = [[NSHost currentHost] localizedName];
    NSDictionary *launchData = @{
        @"hostname": hostname ? hostname : @"Mac",
        @"deeplink": self.deeplink ? self.deeplink : @"",
        @"userstyles": [self userstyles],
        @"config": self.config ? (id)self.config : (id)[NSNull null],
        @"launcherVersion": self.version ? self.version : @"",
        @"hardware": @{ @"h264": @(self.hardwareH264) },
        @"memoryGB": @((double)[[NSProcessInfo processInfo] physicalMemory] / 1073741824.0)
    };

    NSString *dataSource = [NSString stringWithFormat:@"window.__vtLaunchData = %@;", VTJSONString(launchData)];

    Class scriptClass = NSClassFromString(@"WKUserScript");
    [self.contentController removeAllUserScripts];

    NSMutableArray *sources = [NSMutableArray array];
    if (self.polyfillSource) [sources addObject:self.polyfillSource]; // before the page's own scripts too
    [sources addObject:dataSource];
    [sources addObject:self.bundleSource];

    for (NSString *source in sources) {
        id script = [(id<VTWebKitAPI>)[scriptClass alloc] initWithSource:source
                                          injectionTime:VTUserScriptInjectionTimeAtDocumentStart
                                       forMainFrameOnly:NO];
        [self.contentController addUserScript:script];
    }
}

- (void)sendToPage:(NSString *)type payload:(id)payload {
    NSString *arguments = VTJSONString(@[ type, payload ? payload : [NSNull null] ]);
    NSString *script = [NSString stringWithFormat:@"window.__vacuumtubeDispatch && window.__vacuumtubeDispatch.apply(null, %@); undefined", arguments];
    [self.webView evaluateJavaScript:script completionHandler:nil];
}

#pragma mark Style sheets

// Style sheets the app adds aren't subject to the page's content security policy, unlike <style> elements the page adds.
- (void)injectStyle:(NSString *)identifier text:(NSString *)text {
    [self removeStyle:identifier];

    Class sheetClass = NSClassFromString(@"_WKUserStyleSheet");
    SEL addSelector = NSSelectorFromString(@"_addUserStyleSheet:");

    if (!sheetClass || ![self.contentController respondsToSelector:addSelector]) {
        // no such hook in this WebKit, fall back to an element in the page
        NSString *script = [NSString stringWithFormat:
            @"(function(a) { var s = document.createElement('style'); s.setAttribute('data-vacuumtube', a[0]); s.textContent = a[1];"
            @" (document.head || document.documentElement).appendChild(s); })(%@); undefined", VTJSONString(@[ identifier, text ])];
        [self.webView evaluateJavaScript:script completionHandler:nil];
        return;
    }

    // author level, so the rules compete with youtube's own the way upstream's <style> elements do
    SEL fullInit = NSSelectorFromString(@"initWithSource:forWKWebView:forMainFrameOnly:includeMatchPatternStrings:excludeMatchPatternStrings:baseURL:level:contentWorld:");
    SEL simpleInit = NSSelectorFromString(@"initWithSource:forMainFrameOnly:");

    id sheet = [sheetClass alloc];
    if ([sheet respondsToSelector:fullInit]) {
        sheet = ((id (*)(id, SEL, NSString *, id, BOOL, id, id, id, NSInteger, id))objc_msgSend)(sheet, fullInit, text, nil, NO, nil, nil, nil, (NSInteger)1, nil);
    } else if ([sheet respondsToSelector:simpleInit]) {
        sheet = ((id (*)(id, SEL, NSString *, BOOL))objc_msgSend)(sheet, simpleInit, text, NO);
    } else {
        sheet = nil;
    }

    if (!sheet) {
        VTLog(@"couldn't create a style sheet for %@", identifier);
        return;
    }

    ((void (*)(id, SEL, id))objc_msgSend)(self.contentController, addSelector, sheet);
    [self.styleSheets setObject:sheet forKey:identifier];
}

- (void)removeStyle:(NSString *)identifier {
    id sheet = [self.styleSheets objectForKey:identifier];
    SEL removeSelector = NSSelectorFromString(@"_removeUserStyleSheet:");

    if (sheet && [self.contentController respondsToSelector:removeSelector]) {
        ((void (*)(id, SEL, id))objc_msgSend)(self.contentController, removeSelector, sheet);
    } else if (!sheet) {
        NSString *script = [NSString stringWithFormat:
            @"(function(a) { var list = document.querySelectorAll('style[data-vacuumtube]');"
            @" for (var i = 0; i < list.length; i++) if (list[i].getAttribute('data-vacuumtube') === a[0]) list[i].remove(); })(%@); undefined", VTJSONString(@[ identifier ])];
        [self.webView evaluateJavaScript:script completionHandler:nil];
    }

    [self.styleSheets removeObjectForKey:identifier];
}

- (void)removeAllStyles {
    SEL removeAll = NSSelectorFromString(@"_removeAllUserStyleSheets");
    if ([self.contentController respondsToSelector:removeAll]) {
        ((void (*)(id, SEL))objc_msgSend)(self.contentController, removeAll);
    }
    [self.styleSheets removeAllObjects];
}

#pragma mark Requests made for the page

// Third-party requests (SponsorBlock, DeArrow, Return YouTube Dislike), which the page's policy would block.
- (void)performFetch:(NSDictionary *)request {
    id identifier = [request objectForKey:@"id"];
    NSString *urlString = [request objectForKey:@"url"];
    NSURL *url = [urlString isKindOfClass:[NSString class]] ? [NSURL URLWithString:urlString] : nil;
    NSString *scheme = [[url scheme] lowercaseString];

    if (!identifier || !url || !([scheme isEqualToString:@"https"] || [scheme isEqualToString:@"http"]) || VTIsGoogleHost([url host])) {
        [self sendToPage:@"fetch-result" payload:@{ @"id": identifier ? identifier : @0, @"error": @"request not allowed" }];
        return;
    }

    NSMutableURLRequest *urlRequest = [NSMutableURLRequest requestWithURL:url cachePolicy:NSURLRequestUseProtocolCachePolicy timeoutInterval:20];
    NSString *method = [request objectForKey:@"method"];
    if ([method isKindOfClass:[NSString class]]) [urlRequest setHTTPMethod:method];

    NSDictionary *headers = [request objectForKey:@"headers"];
    if ([headers isKindOfClass:[NSDictionary class]]) {
        for (NSString *name in headers) {
            id value = [headers objectForKey:name];
            if ([name isKindOfClass:[NSString class]] && [value isKindOfClass:[NSString class]]) [urlRequest setValue:value forHTTPHeaderField:name];
        }
    }
    [urlRequest setValue:[NSString stringWithFormat:@"VacuumTube/%@", [self resource:@"upstream-version.txt"]] forHTTPHeaderField:@"User-Agent"];

    NSString *body = [request objectForKey:@"body"];
    if ([body isKindOfClass:[NSString class]]) [urlRequest setHTTPBody:[body dataUsingEncoding:NSUTF8StringEncoding]];

    NSURLSessionDataTask *task = [self.session dataTaskWithRequest:urlRequest completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        NSMutableDictionary *result = [NSMutableDictionary dictionaryWithObject:identifier forKey:@"id"];

        if (error || ![response isKindOfClass:[NSHTTPURLResponse class]]) {
            [result setObject:(error ? [error localizedDescription] : @"no response") forKey:@"error"];
        } else {
            NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
            NSString *text = [[NSString alloc] initWithData:(data ? data : [NSData data]) encoding:NSUTF8StringEncoding];

            NSMutableDictionary *responseHeaders = [NSMutableDictionary dictionary];
            NSDictionary *allHeaders = [http allHeaderFields];
            for (id name in allHeaders) {
                [responseHeaders setObject:[NSString stringWithFormat:@"%@", [allHeaders objectForKey:name]] forKey:[NSString stringWithFormat:@"%@", name]];
            }

            [result setObject:@([http statusCode]) forKey:@"status"];
            [result setObject:[NSHTTPURLResponse localizedStringForStatusCode:[http statusCode]] forKey:@"statusText"];
            [result setObject:(text ? text : @"") forKey:@"body"];
            [result setObject:responseHeaders forKey:@"headers"];
        }

        dispatch_async(dispatch_get_main_queue(), ^{
            if ([result objectForKey:@"error"]) VTLog(@"request to %@ failed: %@", [url host], [result objectForKey:@"error"]);
            [self sendToPage:@"fetch-result" payload:result];
        });
    }];
    [task resume];
}

- (void)openExternally:(NSURL *)url {
    NSString *scheme = [[url scheme] lowercaseString];
    if ([scheme isEqualToString:@"https"] || [scheme isEqualToString:@"http"]) [[NSWorkspace sharedWorkspace] openURL:url];
}

#pragma mark Messages from the page

- (void)userContentController:(id)userContentController didReceiveScriptMessage:(id<VTWebKitAPI>)message {
    NSDictionary *body = [message body];
    if (![body isKindOfClass:[NSDictionary class]]) return;

    NSString *type = [body objectForKey:@"type"];
    id payload = [body objectForKey:@"payload"];
    if (![type isKindOfClass:[NSString class]]) return;
    if (payload == [NSNull null]) payload = nil;

    if ([type isEqualToString:@"save-config"]) {
        if (![payload isKindOfClass:[NSDictionary class]]) return;
        self.config = payload;
        self.configDirty = YES;
        // settings like volume change in bursts, so writing and refreshing the page scripts waits for a quiet moment
        [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(configSettled) object:nil];
        [self performSelector:@selector(configSettled) withObject:nil afterDelay:0.5];
    } else if ([type isEqualToString:@"set-fullscreen"]) {
        BOOL wanted = [payload respondsToSelector:@selector(boolValue)] && [payload boolValue];
        BOOL current = ([self.window styleMask] & NSFullScreenWindowMask) != 0;
        if (wanted != current) [self.window toggleFullScreen:nil];
    } else if ([type isEqualToString:@"set-on-top"]) {
        [self applyKeepOnTop:[payload respondsToSelector:@selector(boolValue)] && [payload boolValue]];
    } else if ([type isEqualToString:@"css-inject"]) {
        NSString *identifier = [payload isKindOfClass:[NSDictionary class]] ? [payload objectForKey:@"id"] : nil;
        NSString *text = [payload isKindOfClass:[NSDictionary class]] ? [payload objectForKey:@"text"] : nil;
        if ([identifier isKindOfClass:[NSString class]] && [text isKindOfClass:[NSString class]]) [self injectStyle:identifier text:text];
    } else if ([type isEqualToString:@"css-delete"]) {
        NSString *identifier = [payload isKindOfClass:[NSDictionary class]] ? [payload objectForKey:@"id"] : nil;
        if ([identifier isKindOfClass:[NSString class]]) [self removeStyle:identifier];
    } else if ([type isEqualToString:@"fetch"]) {
        if ([payload isKindOfClass:[NSDictionary class]]) [self performFetch:payload];
    } else if ([type isEqualToString:@"open-external"]) {
        if ([payload isKindOfClass:[NSString class]]) [self openExternally:[NSURL URLWithString:payload]];
    } else if ([type isEqualToString:@"open-userstyles-folder"]) {
        [[NSWorkspace sharedWorkspace] openFile:[self userstylesPath]];
    } else if ([type isEqualToString:@"reload"]) {
        [self reloadPage:nil];
    } else if ([type isEqualToString:@"now-playing"]) {
        NSString *title = [payload isKindOfClass:[NSDictionary class]] ? [payload objectForKey:@"title"] : nil;
        [self.window setTitle:([title isKindOfClass:[NSString class]] && [title length] > 0) ? title : @"VacuumTube"];
        id playing = [payload isKindOfClass:[NSDictionary class]] ? [payload objectForKey:@"playing"] : nil;
        [self videoPlayingChanged:[playing respondsToSelector:@selector(boolValue)] && [playing boolValue]];
    } else if ([type isEqualToString:@"boot-status"]) {
        if ([payload isKindOfClass:[NSDictionary class]]) [self bootStatus:[[payload objectForKey:@"ok"] boolValue] reason:[payload objectForKey:@"reason"]];
    } else if ([type isEqualToString:@"log"]) {
        if (![payload isKindOfClass:[NSString class]]) return;
        if ([payload hasPrefix:@"playback:"]) VTLog(@"page %@, %@", payload, [self webContentCPU]);
        else VTLog(@"page %@", payload);
    }
}

- (void)configSettled {
    [self saveConfigIfNeeded];
    [self installUserScripts];
}

#pragma mark Actions

- (void)reloadPage:(id)sender {
    self.waitingForNetwork = NO;
    [self saveConfigIfNeeded];
    [self installUserScripts];
    [self.webView loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:VTStartURL]]];
}

- (void)logPlayback:(id)sender {
    [self sendToPage:@"report-playback" payload:nil];
}

- (void)showLog:(id)sender {
    [[NSWorkspace sharedWorkspace] openFile:VTLogPath()];
}

- (void)showDataFolder:(id)sender {
    [[NSWorkspace sharedWorkspace] openFile:VTSupportDirectory()];
}

#pragma mark Window size and level

// Below 1280 points wide the tv interface's layout comes apart, so smaller windows show it at 1280 css pixels, scaled down.
// WebKit's page zoom does that where it has one; the page then reports 1280 css pixels across. Where it doesn't (or the
// page still reports less), the page scales itself with a css transform instead (shims/layout.js).
- (void)applyPageZoom {
    CGFloat width = NSWidth([(NSView *)self.webView bounds]);
    CGFloat zoom = width > 0 && width < VTLayoutWidth ? width / VTLayoutWidth : 1.0;

    // View > Small Window Layout > Scale: leave webkit's zoom out of it, the page scales itself
    if ([[NSUserDefaults standardUserDefaults] boolForKey:@"VTScaleLayout"]) {
        [self setWebKitZoom:1.0];
        [self sendToPage:@"layout-zoom" payload:@{ @"zoom": @1 }];
        [self sendToPage:@"layout-scale" payload:@{ @"scale": @(zoom) }];
        return;
    }

    BOOL zoomed = [self setWebKitZoom:zoom];
    if (zoomed) [self sendToPage:@"layout-zoom" payload:@{ @"zoom": @(zoom) }];
    [self finishPageZoom:zoom zoomed:zoomed];
}

- (BOOL)setWebKitZoom:(CGFloat)zoom {
    BOOL zoomed = NO;
    if ([(NSObject *)self.webView respondsToSelector:NSSelectorFromString(@"setPageZoom:")]) {
        ((void (*)(id, SEL, CGFloat))objc_msgSend)(self.webView, NSSelectorFromString(@"setPageZoom:"), zoom);
        zoomed = YES;
    } else if ([(NSObject *)self.webView respondsToSelector:NSSelectorFromString(@"_setPageZoomFactor:")]) {
        ((void (*)(id, SEL, double))objc_msgSend)(self.webView, NSSelectorFromString(@"_setPageZoomFactor:"), (double)zoom);
        zoomed = YES;
    }
    return zoomed;
}

- (void)finishPageZoom:(CGFloat)zoom zoomed:(BOOL)zoomed {
    if (!zoomed) {
        [self sendToPage:@"layout-scale" payload:@{ @"scale": @(zoom) }];
        return;
    }
    if (zoom >= 1.0) {
        [self sendToPage:@"layout-scale" payload:@{ @"scale": @1 }];
        return;
    }

    // check that the zoom took
    __weak VTAppDelegate *weakSelf = self;
    [self.webView evaluateJavaScript:@"window.__vtRealInnerWidth ? window.__vtRealInnerWidth() : window.innerWidth" completionHandler:^(id result, NSError *error) {
        if (![result isKindOfClass:[NSNumber class]]) return;
        if ([result doubleValue] < VTLayoutWidth - 2) {
            [weakSelf sendToPage:@"layout-scale" payload:@{ @"scale": @(zoom) }];
        } else {
            [weakSelf sendToPage:@"layout-scale" payload:@{ @"scale": @1 }];
        }
    }];
}

- (void)setLayoutMode:(NSMenuItem *)sender {
    BOOL scale = [sender tag] == 1;
    [[NSUserDefaults standardUserDefaults] setBool:scale forKey:@"VTScaleLayout"];
    VTLog(@"small window layout: %@", scale ? @"scale" : @"zoom");
    [self applyPageZoom];
}

- (void)windowDidResize:(NSNotification *)notification {
    [self applyPageZoom];
}

- (void)applyKeepOnTop:(BOOL)onTop {
    self.keepOnTop = onTop;
    [self.window setLevel:(onTop ? NSFloatingWindowLevel : NSNormalWindowLevel)];
    // on top also means on every desktop, like a picture-in-picture window
    NSWindowCollectionBehavior behavior = NSWindowCollectionBehaviorFullScreenPrimary;
    if (onTop) behavior |= NSWindowCollectionBehaviorCanJoinAllSpaces;
    [self.window setCollectionBehavior:behavior];
}

// Window > Keep on Top, the same setting as in VacuumTube's settings
- (void)toggleKeepOnTop:(id)sender {
    BOOL onTop = !self.keepOnTop;
    [self applyKeepOnTop:onTop];

    NSMutableDictionary *updated = [NSMutableDictionary dictionaryWithDictionary:(self.config ? self.config : @{})];
    [updated setObject:@(onTop) forKey:@"keep_on_top"];
    self.config = updated;
    self.configDirty = YES;
    [self configSettled];
    [self sendToPage:@"config-patch" payload:@{ @"keep_on_top": @(onTop) }];
}

- (BOOL)validateMenuItem:(NSMenuItem *)item {
    if ([item action] == @selector(toggleKeepOnTop:)) [item setState:(self.keepOnTop ? NSOnState : NSOffState)];
    if ([item action] == @selector(setLayoutMode:)) {
        BOOL scale = [[NSUserDefaults standardUserDefaults] boolForKey:@"VTScaleLayout"];
        [item setState:(([item tag] == 1) == scale ? NSOnState : NSOffState)];
    }
    return YES;
}

#pragma mark Sound output

// Core Audio calls can block while a Bluetooth device comes or goes, so they all happen on this queue, never on the main thread.
static dispatch_queue_t VTAudioQueue(void) {
    static dispatch_queue_t queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ queue = dispatch_queue_create("rocks.shy.vacuumtube.audio", DISPATCH_QUEUE_SERIAL); });
    return queue;
}

static NSString *VTDeviceName(AudioObjectID device) {
    CFStringRef name = NULL;
    UInt32 size = sizeof(name);
    AudioObjectPropertyAddress address = { kAudioObjectPropertyName, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMaster };
    if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &name) != noErr || !name) return @"unknown device";
    return (__bridge_transfer NSString *)name;
}

static AudioObjectID VTDefaultOutput(void) {
    AudioObjectID device = kAudioObjectUnknown;
    UInt32 size = sizeof(device);
    AudioObjectPropertyAddress address = { kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMaster };
    AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, NULL, &size, &device);
    return device;
}

static Float64 VTNominalRate(AudioObjectID device) {
    Float64 rate = 0;
    UInt32 size = sizeof(rate);
    AudioObjectPropertyAddress address = { kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMaster };
    AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &rate);
    return rate;
}

// WebKit's audio output picks its device when a video loads and keeps it, so a change of output (AirPods connecting
// or dropping out, another device chosen in the Sound menu, AirPods switching to their headset mode) is passed to the
// page, which reloads the video at the same second.
- (void)startWatchingSoundOutput {
    __weak VTAppDelegate *weakSelf = self;
    // runs on VTAudioQueue
    self.outputListener = ^(UInt32 count, const AudioObjectPropertyAddress *addresses) {
        [weakSelf soundOutputMayHaveChanged];
    };

    dispatch_async(VTAudioQueue(), ^{
        VTAppDelegate *strongSelf = weakSelf;
        if (!strongSelf) return;
        AudioObjectPropertyAddress defaultOutput = { kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMaster };
        AudioObjectAddPropertyListenerBlock(kAudioObjectSystemObject, &defaultOutput, VTAudioQueue(), strongSelf.outputListener);

        AudioObjectID device = VTDefaultOutput();
        Float64 rate = VTNominalRate(device);
        NSString *name = VTDeviceName(device);
        strongSelf.watchedOutput = device;
        strongSelf.watchedRate = rate;
        [strongSelf watchDevice:device add:YES];
        dispatch_async(dispatch_get_main_queue(), ^{ VTLog(@"sound output: %@ at %.0f Hz", name, rate); });
    });
}

// on VTAudioQueue
- (void)watchDevice:(AudioObjectID)device add:(BOOL)add {
    if (device == kAudioObjectUnknown) return;

    AudioObjectPropertyAddress rate = { kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMaster };
    AudioObjectPropertyAddress alive = { kAudioDevicePropertyDeviceIsAlive, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMaster };
    if (add) {
        AudioObjectAddPropertyListenerBlock(device, &rate, VTAudioQueue(), self.outputListener);
        AudioObjectAddPropertyListenerBlock(device, &alive, VTAudioQueue(), self.outputListener);
    } else {
        AudioObjectRemovePropertyListenerBlock(device, &rate, VTAudioQueue(), self.outputListener);
        AudioObjectRemovePropertyListenerBlock(device, &alive, VTAudioQueue(), self.outputListener);
    }
}

// on VTAudioQueue
- (void)soundOutputMayHaveChanged {
    AudioObjectID device = VTDefaultOutput();
    Float64 rate = VTNominalRate(device);
    if (device == self.watchedOutput && rate == self.watchedRate) return; // a notification that changed nothing

    if (device != self.watchedOutput) {
        [self watchDevice:self.watchedOutput add:NO];
        [self watchDevice:device add:YES];
    }
    self.watchedOutput = device;
    self.watchedRate = rate;
    NSString *name = VTDeviceName(device);

    dispatch_async(dispatch_get_main_queue(), ^{
        VTLog(@"sound output changed: %@ at %.0f Hz", name, rate);
        // a bluetooth device settles over a second or so and changes several times while it does, so wait for it
        [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(moveAudioToCurrentOutput:) object:nil];
        [self performSelector:@selector(moveAudioToCurrentOutput:) withObject:@{ @"name": name, @"rate": @(rate) } afterDelay:1.5];
    });
}

- (void)moveAudioToCurrentOutput:(NSDictionary *)info {
    self.lastAudioRecovery = [NSDate date];
    [self sendToPage:@"audio-output-changed" payload:info];
}

#pragma mark Audio watchdog

// WebKit's audio output on 10.9 stops and restarts the output device on every seek (a SponsorBlock skip is one), and on a
// Bluetooth headset the restart sometimes fails: the video plays on in silence. While a video plays, the app asks Core
// Audio every two seconds whether anything is playing to the output device. Two silent answers in a row mean the
// audio has died, and the video is reloaded at the same second, which starts the output afresh.
- (void)videoPlayingChanged:(BOOL)playing {
    if (playing == self.videoPlaying) return;
    self.videoPlaying = playing;
    self.silentChecks = 0;

    [self.audioWatchdog invalidate];
    self.audioWatchdog = playing ? [NSTimer scheduledTimerWithTimeInterval:2 target:self selector:@selector(checkAudio:) userInfo:nil repeats:YES] : nil;
}

- (void)checkAudio:(NSTimer *)timer {
    if (self.lastAudioRecovery && -[self.lastAudioRecovery timeIntervalSinceNow] < 12) return; // give a reload time to start

    __weak VTAppDelegate *weakSelf = self;
    dispatch_async(VTAudioQueue(), ^{
        AudioObjectID device = VTDefaultOutput();
        UInt32 running = 1;
        UInt32 size = sizeof(running);
        AudioObjectPropertyAddress address = { kAudioDevicePropertyDeviceIsRunningSomewhere, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMaster };
        OSStatus status = AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &running);
        NSString *name = VTDeviceName(device);

        dispatch_async(dispatch_get_main_queue(), ^{
            VTAppDelegate *strongSelf = weakSelf;
            if (!strongSelf || !strongSelf.videoPlaying) return;
            if (status != noErr || running) {
                strongSelf.silentChecks = 0;
                return;
            }
            strongSelf.silentChecks += 1;
            if (strongSelf.silentChecks < 2) return;

            strongSelf.silentChecks = 0;
            strongSelf.lastAudioRecovery = [NSDate date];
            VTLog(@"nothing is playing to %@ while the video plays, restarting the audio", name);
            [strongSelf sendToPage:@"audio-output-changed" payload:@{ @"name": name, @"reason": @"audio stopped" }];
        });
    });
}

#pragma mark Diagnostics

// CPU use of WebKit's content processes (where decoding happens), for the playback lines in the log.
- (NSString *)webContentCPU {
    NSTask *task = [[NSTask alloc] init];
    [task setLaunchPath:@"/bin/ps"];
    [task setArguments:@[ @"-A", @"-o", @"%cpu=,comm=" ]];
    NSPipe *pipe = [NSPipe pipe];
    [task setStandardOutput:pipe];
    [task setStandardError:[NSFileHandle fileHandleWithNullDevice]];

    @try {
        [task launch];
    } @catch (NSException *exception) {
        return @"cpu unknown";
    }
    NSData *data = [[pipe fileHandleForReading] readDataToEndOfFile];
    [task waitUntilExit];

    double content = 0, all = 0;
    NSMutableArray *busiest = [NSMutableArray array]; // [cpu, name]
    NSString *output = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    for (NSString *line in [output componentsSeparatedByString:@"\n"]) {
        NSString *trimmed = [line stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
        NSRange space = [trimmed rangeOfString:@" "];
        if (space.location == NSNotFound) continue;
        double cpu = [trimmed doubleValue];
        all += cpu;
        NSString *name = [[trimmed substringFromIndex:space.location + 1] lastPathComponent];
        if ([name rangeOfString:@"WebContent"].location != NSNotFound || [name rangeOfString:@"WebProcess"].location != NSNotFound) content += cpu;
        if (cpu >= 1) [busiest addObject:@[ @(cpu), name ]];
    }
    // where the time goes: decoding and drawing video can happen outside webkit's content process
    [busiest sortUsingComparator:^NSComparisonResult(NSArray *a, NSArray *b) { return [b[0] compare:a[0]]; }];
    NSMutableArray *top = [NSMutableArray array];
    for (NSArray *entry in [busiest subarrayWithRange:NSMakeRange(0, MIN((NSUInteger)4, [busiest count]))]) {
        [top addObject:[NSString stringWithFormat:@"%@ %.0f%%", entry[1], [entry[0] doubleValue]]];
    }
    NSString *threads = [self contentThreads];
    NSString *graphics = VTGraphicsLoad();
    return [NSString stringWithFormat:@"web content cpu %.0f%% (all processes %.0f%%, %lu cores; busiest: %@)%@%@", content, all,
        (unsigned long)[[NSProcessInfo processInfo] activeProcessorCount], [top componentsJoinedByString:@", "],
        threads ? [@"; threads: " stringByAppendingString:threads] : @"", graphics ? [@"; graphics: " stringByAppendingString:graphics] : @""];
}

// Where the content process's time went since the last look, by thread name: the decoder's threads name the decoder
// (av:h264 is FFmpeg on the processor, dav1d is AV1 on the processor), and the main thread is the page's own work.
- (NSString *)contentThreads {
    SEL identifier = NSSelectorFromString(@"_webProcessIdentifier");
    if (![self.webView respondsToSelector:identifier]) return nil;
    pid_t process = ((pid_t (*)(id, SEL))objc_msgSend)(self.webView, identifier);
    if (process <= 0) return nil;

    uint64_t threads[512];
    int bytes = proc_pidinfo(process, PROC_PIDLISTTHREADS, 0, threads, sizeof(threads));
    if (bytes <= 0) return nil;

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];
    NSTimeInterval elapsed = now - self.threadTimesTaken;
    BOOL comparable = self.threadTimes && self.threadTimesProcess == process && elapsed > 1;
    NSMutableDictionary *times = [NSMutableDictionary dictionary];
    NSMutableDictionary *percentByName = [NSMutableDictionary dictionary];
    NSMutableDictionary *countByName = [NSMutableDictionary dictionary];
    for (int index = 0; index < bytes / (int)sizeof(uint64_t); index++) {
        struct proc_threadinfo info;
        if (proc_pidinfo(process, PROC_PIDTHREADINFO, threads[index], &info, sizeof(info)) != (int)sizeof(info)) continue;
        double seconds = (double)(info.pth_user_time + info.pth_system_time) / 1e9;
        NSNumber *key = @(threads[index]);
        [times setObject:@(seconds) forKey:key];
        NSNumber *before = [self.threadTimes objectForKey:key];
        if (!comparable || !before) continue;
        double percent = 100.0 * (seconds - [before doubleValue]) / elapsed;
        if (percent < 1) continue;
        info.pth_name[sizeof(info.pth_name) - 1] = 0;
        NSString *name = info.pth_name[0] ? [NSString stringWithUTF8String:info.pth_name] : nil;
        if (!name) name = index == 0 ? @"main thread" : @"unnamed";
        [percentByName setObject:@([[percentByName objectForKey:name] doubleValue] + percent) forKey:name];
        [countByName setObject:@([[countByName objectForKey:name] integerValue] + 1) forKey:name];
    }
    self.threadTimes = times;
    self.threadTimesProcess = process;
    self.threadTimesTaken = now;
    if ([percentByName count] == 0) return nil;

    NSArray *names = [percentByName keysSortedByValueUsingComparator:^NSComparisonResult(NSNumber *a, NSNumber *b) { return [b compare:a]; }];
    NSMutableArray *parts = [NSMutableArray array];
    for (NSString *name in [names subarrayWithRange:NSMakeRange(0, MIN((NSUInteger)8, [names count]))]) {
        NSInteger count = [[countByName objectForKey:name] integerValue];
        [parts addObject:[NSString stringWithFormat:@"%@%@ %.0f%%", name, count > 1 ? [NSString stringWithFormat:@" x%ld", (long)count] : @"", [[percentByName objectForKey:name] doubleValue]]];
    }
    return [NSString stringWithFormat:@"%@ over %.0fs", [parts componentsJoinedByString:@", "], elapsed];
}

#pragma mark Identity (system webkit)

- (NSString *)currentUserAgent {
    NSString *year = [NSString stringWithFormat:@"%ld", (long)[[[NSCalendar currentCalendar] components:NSYearCalendarUnit fromDate:[NSDate date]] year]];
    NSString *template = [self resource:@"user-agent.txt"];
    if ([self.userAgents count] > 0) template = [self.userAgents objectAtIndex:(NSUInteger)MIN(MAX(self.userAgentIndex, 0), (NSInteger)[self.userAgents count] - 1)];
    return [template stringByReplacingOccurrencesOfString:@"@YEAR@" withString:year];
}

- (void)applyUserAgent {
    NSString *userAgent = [self currentUserAgent];
    for (NSString *name in @[ @"setCustomUserAgent:", @"_setCustomUserAgent:" ]) {
        SEL selector = NSSelectorFromString(name);
        if ([(NSObject *)self.webView respondsToSelector:selector]) {
            ((void (*)(id, SEL, id))objc_msgSend)(self.webView, selector, userAgent);
            return;
        }
    }
    VTLog(@"this WebKit can't set a user agent, youtube will show its regular site");
}

// The page reports whether youtube's tv interface started with the current identity.
- (void)bootStatus:(BOOL)ok reason:(NSString *)reason {
    if (self.bootAnswered) return;
    self.bootAnswered = YES;

    if (ok) {
        VTLog(@"the tv interface started with identity %ld of %lu", (long)self.userAgentIndex + 1, (unsigned long)MAX([self.userAgents count], 1));
        if ([self.userAgents count] > 0) [[NSUserDefaults standardUserDefaults] setInteger:self.userAgentIndex forKey:@"VTUserAgentIndex"];
        return;
    }

    VTLog(@"the tv interface didn't start with identity %ld: %@", (long)self.userAgentIndex + 1, reason);
    if (self.userAgentIndex + 1 < (NSInteger)[self.userAgents count]) {
        [self switchUserAgentTo:self.userAgentIndex + 1];
    } else if ([self.userAgents count] > 0) {
        NSAlert *alert = [[NSAlert alloc] init];
        [alert setMessageText:@"YouTube's TV interface didn't start"];
        [alert setInformativeText:[NSString stringWithFormat:@"VacuumTube tried every identity it has on this version of OS X.\n\n%@\n\nPlease send the log (VacuumTube menu > Show Log).", reason ? reason : @""]];
        [alert addButtonWithTitle:@"OK"];
        [alert runModal];
    }
}

- (void)switchUserAgentTo:(NSInteger)index {
    self.userAgentIndex = index;
    [[NSUserDefaults standardUserDefaults] setInteger:index forKey:@"VTUserAgentIndex"];
    VTLog(@"trying identity %ld: %@", (long)index + 1, [self currentUserAgent]);
    [self applyUserAgent];
    [self reloadPage:nil];
}

- (void)nextIdentity:(id)sender {
    if ([self.userAgents count] == 0) return;
    [self switchUserAgentTo:(self.userAgentIndex + 1) % (NSInteger)[self.userAgents count]];
}

- (void)resetIdentity:(id)sender {
    [self switchUserAgentTo:0];
}

// The WebKit this process loaded: the bundle the WKWebView class came from. On 10.10 and 10.11 that is Safari's copy in
// /System/Library/StagedFrameworks when Safari has been updated, otherwise the system's own.
static NSBundle *VTWebKitBundle(void) {
    Class webView = NSClassFromString(@"WKWebView");
    NSBundle *bundle = webView ? [NSBundle bundleForClass:webView] : nil;
    return bundle ? bundle : [NSBundle bundleWithIdentifier:@"com.apple.WebKit"];
}

// The WebKit version that came with the installed Safari, e.g. 603 for Safari 10.1 (CFBundleVersion 10603.3.8).
static NSInteger VTWebKitMajorVersion(void) {
    NSString *version = [VTWebKitBundle() objectForInfoDictionaryKey:@"CFBundleVersion"];
    NSInteger first = [[[version componentsSeparatedByString:@"."] firstObject] integerValue];
    return first % 1000;
}

static void VTProbeOutput(void *context, void *frameContext, OSStatus status, VTDecodeInfoFlags flags, CVImageBufferRef image, CMTime time, CMTime duration) {
}

// Whether this Mac's graphics card decodes H.264 for VideoToolbox. Asked the way WebKit's own decoder asks (GStreamer's
// vtdec_hw, as patched for Aqua WebKit): a hardware-only session for a bare H.264 description, where only an answer
// naming the decoder missing counts as no.
static BOOL VTHardwareH264(OSStatus *answer) {
    OSStatus status = -1;
    CMVideoFormatDescriptionRef description = NULL;
    if (CMVideoFormatDescriptionCreate(kCFAllocatorDefault, kCMVideoCodecType_H264, 1920, 1080, NULL, &description) == noErr && description) {
        NSDictionary *specification = @{
            (__bridge NSString *)kVTVideoDecoderSpecification_EnableHardwareAcceleratedVideoDecoder: @YES,
            (__bridge NSString *)kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder: @YES
        };
        VTDecompressionOutputCallbackRecord callback = { VTProbeOutput, NULL };
        VTDecompressionSessionRef session = NULL;
        status = VTDecompressionSessionCreate(kCFAllocatorDefault, description, (__bridge CFDictionaryRef)specification, NULL, &callback, &session);
        if (session) {
            VTDecompressionSessionInvalidate(session);
            CFRelease(session);
        }
        CFRelease(description);
    }
    if (answer) *answer = status;
    return status != -1 && status != -12906 && status != -8973; // kVTCouldNotFindVideoDecoderErr, and 10.9's older value for it
}

// The graphics cards' names, from the I/O registry.
static NSString *VTGraphicsCards(void) {
    NSMutableArray *names = [NSMutableArray array];
    io_iterator_t iterator = 0;
    if (IOServiceGetMatchingServices(kIOMasterPortDefault, IOServiceMatching("IOPCIDevice"), &iterator) != KERN_SUCCESS) return @"unknown";
    io_object_t device;
    while ((device = IOIteratorNext(iterator))) {
        NSData *class = CFBridgingRelease(IORegistryEntryCreateCFProperty(device, CFSTR("class-code"), kCFAllocatorDefault, 0));
        NSData *model = CFBridgingRelease(IORegistryEntryCreateCFProperty(device, CFSTR("model"), kCFAllocatorDefault, 0));
        IOObjectRelease(device);
        if (![class isKindOfClass:[NSData class]] || [class length] < 3 || ((const uint8_t *)[class bytes])[2] != 0x03) continue; // display controllers
        if (![model isKindOfClass:[NSData class]] || [model length] == 0) continue;
        NSString *name = [[NSString alloc] initWithBytes:[model bytes] length:strnlen([model bytes], [model length]) encoding:NSUTF8StringEncoding];
        if ([name length] > 0) [names addObject:name];
    }
    IOObjectRelease(iterator);
    return [names count] > 0 ? [names componentsJoinedByString:@", "] : @"unknown";
}

// What the graphics drivers report about their own load. Which figures there are depends on the driver.
static NSString *VTGraphicsLoad(void) {
    NSMutableArray *figures = [NSMutableArray array];
    io_iterator_t iterator = 0;
    if (IOServiceGetMatchingServices(kIOMasterPortDefault, IOServiceMatching("IOAccelerator"), &iterator) != KERN_SUCCESS) return nil;
    io_object_t accelerator;
    while ((accelerator = IOIteratorNext(iterator))) {
        NSDictionary *statistics = CFBridgingRelease(IORegistryEntryCreateCFProperty(accelerator, CFSTR("PerformanceStatistics"), kCFAllocatorDefault, 0));
        IOObjectRelease(accelerator);
        if (![statistics isKindOfClass:[NSDictionary class]]) continue;
        for (NSString *key in [[statistics allKeys] sortedArrayUsingSelector:@selector(compare:)]) {
            if ([key rangeOfString:@"tilization"].location == NSNotFound && ![key isEqualToString:@"vramUsedBytes"] && ![key isEqualToString:@"vramFreeBytes"]) continue;
            [figures addObject:[NSString stringWithFormat:@"%@ %@", key, [statistics objectForKey:key]]];
        }
    }
    IOObjectRelease(iterator);
    return [figures count] > 0 ? [figures componentsJoinedByString:@", "] : nil;
}

#pragma mark Certificates

// These systems trust only the root certificates they shipped with, and some sites now use newer ones (Let's Encrypt's
// ISRG roots, for one). Connections are checked as usual, with Mozilla's current roots trusted alongside the system's.
- (void)loadExtraRoots {
    NSString *pem = [NSString stringWithContentsOfFile:[[[NSBundle mainBundle] resourcePath] stringByAppendingPathComponent:@"roots.pem"]
                                              encoding:NSUTF8StringEncoding error:NULL];
    if (!pem) return;

    NSMutableArray *roots = [NSMutableArray array];
    NSArray *blocks = [pem componentsSeparatedByString:@"-----BEGIN CERTIFICATE-----"];
    for (NSString *block in blocks) {
        NSRange end = [block rangeOfString:@"-----END CERTIFICATE-----"];
        if (end.location == NSNotFound) continue;
        NSData *der = [[NSData alloc] initWithBase64EncodedString:[block substringToIndex:end.location] options:NSDataBase64DecodingIgnoreUnknownCharacters];
        if (!der) continue;
        SecCertificateRef certificate = SecCertificateCreateWithData(NULL, (__bridge CFDataRef)der);
        if (certificate) [roots addObject:(__bridge_transfer id)certificate];
    }
    self.extraRoots = roots;
    VTLog(@"loaded %lu extra root certificates", (unsigned long)[roots count]);
}

- (BOOL)trustWithExtraRoots:(SecTrustRef)trust {
    if (!trust || [self.extraRoots count] == 0) return NO;
    SecTrustSetAnchorCertificates(trust, (__bridge CFArrayRef)self.extraRoots);
    SecTrustSetAnchorCertificatesOnly(trust, false); // the system's roots still count
    SecTrustResultType result = kSecTrustResultInvalid;
    if (SecTrustEvaluate(trust, &result) != errSecSuccess) return NO;
    return result == kSecTrustResultUnspecified || result == kSecTrustResultProceed;
}

- (void)answerChallenge:(NSURLAuthenticationChallenge *)challenge completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))completionHandler {
    NSURLProtectionSpace *space = [challenge protectionSpace];
    if ([[space authenticationMethod] isEqualToString:NSURLAuthenticationMethodServerTrust] && [self.extraRoots count] > 0) {
        SecTrustRef trust = [space serverTrust];
        if ([self trustWithExtraRoots:trust]) {
            completionHandler(NSURLSessionAuthChallengeUseCredential, [NSURLCredential credentialForTrust:trust]);
            return;
        }
    }
    completionHandler(NSURLSessionAuthChallengePerformDefaultHandling, nil);
}

// for the web view's own connections (WKNavigationDelegate)
- (void)webView:(id)webView didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))completionHandler {
    [self answerChallenge:challenge completionHandler:completionHandler];
}

// for the requests the app makes for the page
- (void)URLSession:(NSURLSession *)session didReceiveChallenge:(NSURLAuthenticationChallenge *)challenge completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))completionHandler {
    [self answerChallenge:challenge completionHandler:completionHandler];
}

#pragma mark Navigation

- (void)webView:(id)webView decidePolicyForNavigationAction:(id<VTWebKitAPI>)navigationAction decisionHandler:(void (^)(NSInteger))decisionHandler {
    NSURL *url = [[navigationAction request] URL];
    NSString *scheme = [[url scheme] lowercaseString];
    BOOL mainFrame = [navigationAction targetFrame] && [[navigationAction targetFrame] isMainFrame];

    // the window only ever shows youtube/google pages (sign-in included), anything else goes to the default browser
    if (mainFrame && ([scheme isEqualToString:@"https"] || [scheme isEqualToString:@"http"]) && !VTIsGoogleHost([url host])) {
        [self openExternally:url];
        decisionHandler(VTNavigationActionPolicyCancel);
        return;
    }

    decisionHandler(VTNavigationActionPolicyAllow);
}

- (id)webView:(id)webView createWebViewWithConfiguration:(id)configuration forNavigationAction:(id<VTWebKitAPI>)navigationAction windowFeatures:(id)windowFeatures {
    [self openExternally:[[navigationAction request] URL]]; // window.open and target=_blank
    return nil;
}

- (void)webView:(id)webView didStartProvisionalNavigation:(id)navigation {
    self.bootAnswered = NO;
    [self removeAllStyles]; // the new page asks again for the ones it wants
}

- (void)webView:(id)webView didFinishNavigation:(id)navigation {
    NSURL *url = (NSURL *)[(NSObject *)webView valueForKey:@"URL"];
    if ([[url host] length] > 0) self.waitingForNetwork = NO; // a real page, not the waiting page
    [self applyPageZoom]; // a new page needs telling how it's shown
    VTLog(@"loaded %@", [url absoluteString]);
}

static BOOL VTIsNetworkError(NSError *error) {
    if (![[error domain] isEqualToString:NSURLErrorDomain]) return NO;
    switch ([error code]) {
        case NSURLErrorNotConnectedToInternet:
        case NSURLErrorCannotFindHost:
        case NSURLErrorCannotConnectToHost:
        case NSURLErrorNetworkConnectionLost:
        case NSURLErrorTimedOut:
        case NSURLErrorDNSLookupFailed:
        case NSURLErrorInternationalRoamingOff:
        case NSURLErrorDataNotAllowed:
            return YES;
        default:
            return NO;
    }
}

- (void)reportFailure:(NSError *)error {
    if ([error code] == NSURLErrorCancelled) return;
    VTLog(@"failed to load: %@ (%ld)", [error localizedDescription], (long)[error code]);

    // no network (after waking, on a new wi-fi network...): wait for it quietly instead of an alert per attempt
    if (VTIsNetworkError(error)) {
        [self waitForNetwork];
        return;
    }

    NSAlert *alert = [[NSAlert alloc] init];
    [alert setMessageText:@"VacuumTube couldn't load YouTube"];
    [alert setInformativeText:[NSString stringWithFormat:@"%@\n\nIf other sites fail the same way in Safari, check the Mac's network and secure connection settings.", [error localizedDescription]]];
    [alert addButtonWithTitle:@"Try Again"];
    [alert addButtonWithTitle:@"Quit"];
    if ([alert runModal] == NSAlertFirstButtonReturn) [self reloadPage:nil];
    else [NSApp terminate:nil];
}

- (void)waitForNetwork {
    if (!self.waitingForNetwork) {
        self.waitingForNetwork = YES;
        self.retryDelay = 3;
        NSString *page = @"<!doctype html><html><head><meta charset='utf-8'><style>html,body{margin:0;height:100%;background:#282828;color:#ddd;"
            @"font:16px 'Lucida Grande','Helvetica Neue',sans-serif;display:flex;align-items:center;justify-content:center;text-align:center}"
            @"p{margin:.4em}small{color:#999}</style></head><body><div><p>Waiting for the network</p><small>VacuumTube will load YouTube as soon as it can.</small></div></body></html>";
        [self.webView loadHTMLString:page baseURL:nil];
    } else {
        self.retryDelay = MIN(self.retryDelay * 2, 60);
    }

    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(retryAfterNetworkError) object:nil];
    [self performSelector:@selector(retryAfterNetworkError) withObject:nil afterDelay:self.retryDelay];
}

- (void)retryAfterNetworkError {
    if (!self.waitingForNetwork) return;
    VTLog(@"retrying");
    [self.webView loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:VTStartURL] cachePolicy:NSURLRequestUseProtocolCachePolicy timeoutInterval:20]];
}

- (void)systemDidWake:(NSNotification *)notification {
    VTLog(@"woke from sleep");
    if (self.waitingForNetwork) {
        [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(retryAfterNetworkError) object:nil];
        self.retryDelay = 3;
        [self performSelector:@selector(retryAfterNetworkError) withObject:nil afterDelay:3];
    }
}

- (void)webView:(id)webView didFailProvisionalNavigation:(id)navigation withError:(NSError *)error {
    [self reportFailure:error];
}

- (void)webView:(id)webView didFailNavigation:(id)navigation withError:(NSError *)error {
    [self reportFailure:error];
}

- (void)webViewWebContentProcessDidTerminate:(id)webView {
    VTLog(@"the web content process quit unexpectedly, reloading");
    [self reloadPage:nil];
}

// voice search: allow the microphone for the page (OS X asks the user itself where it has such a prompt)
- (void)webView:(id)webView requestMediaCapturePermissionForOrigin:(id)origin initiatedByFrame:(id)frame type:(NSInteger)type decisionHandler:(void (^)(NSInteger))decisionHandler {
    decisionHandler(1); // WKPermissionDecisionGrant
}

#pragma mark Window

- (void)setFullscreenInConfig:(BOOL)fullscreen {
    NSMutableDictionary *updated = [NSMutableDictionary dictionaryWithDictionary:(self.config ? self.config : @{})];
    [updated setObject:@(fullscreen) forKey:@"fullscreen"];
    self.config = updated;
    self.configDirty = YES;
    [self configSettled];
    [self sendToPage:@"config-patch" payload:@{ @"fullscreen": @(fullscreen) }];
}

- (void)windowDidEnterFullScreen:(NSNotification *)notification {
    [self setFullscreenInConfig:YES];
}

- (void)windowDidExitFullScreen:(NSNotification *)notification {
    [self setFullscreenInConfig:NO];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    return YES;
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    [self saveConfigIfNeeded];
}

- (NSMenuItem *)addItem:(NSString *)title action:(SEL)action key:(NSString *)key to:(NSMenu *)menu {
    NSMenuItem *item = [menu addItemWithTitle:title action:action keyEquivalent:key];
    return item;
}

- (void)buildMenus {
    NSMenu *bar = [[NSMenu alloc] initWithTitle:@""];

    NSMenu *app = [[NSMenu alloc] initWithTitle:@"VacuumTube"];
    [self addItem:@"About VacuumTube" action:@selector(orderFrontStandardAboutPanel:) key:@"" to:app];
    [app addItem:[NSMenuItem separatorItem]];
    [[self addItem:@"Show Data Folder" action:@selector(showDataFolder:) key:@"" to:app] setTarget:self];
    [[self addItem:@"Show Log" action:@selector(showLog:) key:@"" to:app] setTarget:self];
    [app addItem:[NSMenuItem separatorItem]];
    [self addItem:@"Hide VacuumTube" action:@selector(hide:) key:@"h" to:app];
    [self addItem:@"Quit VacuumTube" action:@selector(terminate:) key:@"q" to:app];

    NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
    [self addItem:@"Undo" action:NSSelectorFromString(@"undo:") key:@"z" to:edit];
    [edit addItem:[NSMenuItem separatorItem]];
    [self addItem:@"Cut" action:@selector(cut:) key:@"x" to:edit];
    [self addItem:@"Copy" action:@selector(copy:) key:@"c" to:edit];
    [self addItem:@"Paste" action:@selector(paste:) key:@"v" to:edit];
    [self addItem:@"Select All" action:@selector(selectAll:) key:@"a" to:edit];

    NSMenu *view = [[NSMenu alloc] initWithTitle:@"View"];
    [[self addItem:@"Reload" action:@selector(reloadPage:) key:@"r" to:view] setTarget:self];
    NSMenuItem *fullscreen = [self addItem:@"Enter Full Screen" action:@selector(toggleFullScreen:) key:@"f" to:view];
    [fullscreen setKeyEquivalentModifierMask:(NSCommandKeyMask | NSControlKeyMask)];
    [view addItem:[NSMenuItem separatorItem]];
    [[self addItem:@"Write Playback Stats to Log" action:@selector(logPlayback:) key:@"" to:view] setTarget:self];
    [view addItem:[NSMenuItem separatorItem]];
    NSMenuItem *layout = [[NSMenuItem alloc] initWithTitle:@"Small Window Layout" action:NULL keyEquivalent:@""];
    NSMenu *layoutMenu = [[NSMenu alloc] initWithTitle:@"Small Window Layout"];
    NSMenuItem *zoomItem = [self addItem:@"Zoom" action:@selector(setLayoutMode:) key:@"" to:layoutMenu];
    [zoomItem setTag:0];
    [zoomItem setTarget:self];
    NSMenuItem *scaleItem = [self addItem:@"Scale" action:@selector(setLayoutMode:) key:@"" to:layoutMenu];
    [scaleItem setTag:1];
    [scaleItem setTarget:self];
    [layout setSubmenu:layoutMenu];
    [view addItem:layout];
#if VT_SYSTEM_WEBKIT
    [view addItem:[NSMenuItem separatorItem]];
    [[self addItem:@"Try Next YouTube Identity" action:@selector(nextIdentity:) key:@"" to:view] setTarget:self];
    [[self addItem:@"Reset YouTube Identity" action:@selector(resetIdentity:) key:@"" to:view] setTarget:self];
#endif

    NSMenu *windowMenu = [[NSMenu alloc] initWithTitle:@"Window"];
    [self addItem:@"Minimize" action:@selector(performMiniaturize:) key:@"m" to:windowMenu];
    NSMenuItem *onTop = [self addItem:@"Keep on Top" action:@selector(toggleKeepOnTop:) key:@"t" to:windowMenu];
    [onTop setKeyEquivalentModifierMask:(NSCommandKeyMask | NSAlternateKeyMask)];
    [onTop setTarget:self];
    [self addItem:@"Close" action:@selector(performClose:) key:@"w" to:windowMenu];

    for (NSMenu *menu in @[ app, edit, view, windowMenu ]) {
        NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:[menu title] action:NULL keyEquivalent:@""];
        [item setSubmenu:menu];
        [bar addItem:item];
    }

    [NSApp setMainMenu:bar];
    [NSApp setWindowsMenu:windowMenu];
}

#pragma mark Launch

- (void)fatal:(NSString *)title detail:(NSString *)detail {
    VTLog(@"%@: %@", title, detail);
    NSAlert *alert = [[NSAlert alloc] init];
    [alert setMessageText:title];
    [alert setInformativeText:detail];
    [alert addButtonWithTitle:@"Quit"];
    [alert runModal];
    [NSApp terminate:nil];
}

// Turns off one of WebKit's switchable features by its key, when this WebKit has it.
- (void)disableFeature:(NSString *)key inPreferences:(id)preferences {
    Class preferencesClass = NSClassFromString(@"WKPreferences");
    SEL listSelector = NSSelectorFromString(@"_features");
    SEL setSelector = NSSelectorFromString(@"_setEnabled:forFeature:");
    if (![preferencesClass respondsToSelector:listSelector] || ![preferences respondsToSelector:setSelector]) {
        VTLog(@"this WebKit has no feature switches, leaving %@ alone", key);
        return;
    }

    NSArray *features = ((id (*)(id, SEL))objc_msgSend)(preferencesClass, listSelector);
    for (id feature in features) {
        NSString *featureKey = [(NSObject *)feature valueForKey:@"key"];
        if ([featureKey isEqualToString:key]) {
            ((void (*)(id, SEL, BOOL, id))objc_msgSend)(preferences, setSelector, NO, feature);
            VTLog(@"turned off %@", key);
            return;
        }
    }

    VTLog(@"feature %@ not found in this WebKit", key);
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    self.version = [self resource:@"version.txt"];
    self.styleSheets = [NSMutableDictionary dictionary];
    VTLog(@"VacuumTube %@ starting on OS X %@", self.version, [[NSProcessInfo processInfo] operatingSystemVersionString]);

    [self buildMenus];

    Class webViewClass = NSClassFromString(@"WKWebView");
    Class configurationClass = NSClassFromString(@"WKWebViewConfiguration");
#if VT_SYSTEM_WEBKIT
    if (!webViewClass || !configurationClass || !NSClassFromString(@"WKUserScript")) {
        [self fatal:@"VacuumTube needs OS X 10.10 or later" detail:@"This version of VacuumTube uses the WebKit that comes with OS X 10.10 and later. On 10.9, use the Aqua WebKit version."];
        return;
    }
    NSInteger webKitVersion = VTWebKitMajorVersion();
    VTLog(@"WebKit %ld from %@", (long)webKitVersion, [VTWebKitBundle() bundlePath]);
    if (webKitVersion > 0 && webKitVersion < 603) {
        [self fatal:@"VacuumTube needs a newer Safari"
             detail:@"YouTube's TV interface needs the WebKit that comes with Safari 10.1.2 or later. Install the latest Safari from Software Update (Safari 10.1.2 on OS X 10.10, Safari 11.1.2 on OS X 10.11), then open VacuumTube again."];
        return;
    }

    self.polyfillSource = [NSString stringWithContentsOfFile:[[[NSBundle mainBundle] resourcePath] stringByAppendingPathComponent:@"polyfills.js"]
                                                    encoding:NSUTF8StringEncoding error:NULL];
    NSMutableArray *agents = [NSMutableArray array];
    for (NSString *line in [[self resource:@"user-agents.txt"] componentsSeparatedByString:@"\n"]) {
        NSString *trimmed = [line stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
        if ([trimmed length] > 0) [agents addObject:trimmed];
    }
    self.userAgents = agents;
    self.userAgentIndex = MIN([[NSUserDefaults standardUserDefaults] integerForKey:@"VTUserAgentIndex"], (NSInteger)[agents count] - 1);
    if (self.userAgentIndex < 0) self.userAgentIndex = 0;
#else
    if (!webViewClass || !configurationClass || !NSClassFromString(@"WKUserScript")) {
#if VT_EMBEDDED_WEBKIT
        [self fatal:@"VacuumTube couldn't start its WebKit"
             detail:@"VacuumTube carries Aqua WebKit inside the app, and it didn't load on this Mac. Please send app.log from ~/Library/Application Support/VacuumTube Legacy, and any VacuumTube crash report from ~/Library/Logs/DiagnosticReports."];
#else
        [self fatal:@"VacuumTube needs Aqua WebKit"
             detail:@"The WebKit on this Mac is too old to show YouTube. Install Aqua WebKit from mavericksforever.com, then open VacuumTube again."];
#endif
        return;
    }
    VTLog(@"WebKit %ld from %@", (long)VTWebKitMajorVersion(), [VTWebKitBundle() bundlePath]);
#endif

    OSStatus hardwareAnswer = 0;
    self.hardwareH264 = VTHardwareH264(&hardwareAnswer);
    VTLog(@"graphics: %@; hardware H.264 decoding: %@ (VideoToolbox answered %d); memory: %.0f GB, %lu cores", VTGraphicsCards(), self.hardwareH264 ? @"yes" : @"no", (int)hardwareAnswer,
        (double)[[NSProcessInfo processInfo] physicalMemory] / 1073741824.0, (unsigned long)[[NSProcessInfo processInfo] activeProcessorCount]);

    [self loadExtraRoots];
    self.session = [NSURLSession sessionWithConfiguration:[NSURLSessionConfiguration defaultSessionConfiguration] delegate:self delegateQueue:nil];

    NSString *bundlePath = [[[NSBundle mainBundle] resourcePath] stringByAppendingPathComponent:@"main.js"];
#if VT_SYSTEM_WEBKIT
    // in the one app for 10.9 to 10.11, main.js is the Aqua WebKit build's and this build's page code is beside it
    NSString *ownBundlePath = [[[NSBundle mainBundle] resourcePath] stringByAppendingPathComponent:@"main-safari.js"];
    if ([[NSFileManager defaultManager] fileExistsAtPath:ownBundlePath]) bundlePath = ownBundlePath;
#endif
    self.bundleSource = [NSString stringWithContentsOfFile:bundlePath encoding:NSUTF8StringEncoding error:NULL];
    if ([self.bundleSource length] == 0) {
        [self fatal:@"VacuumTube is incomplete" detail:@"main.js is missing from the app's Resources folder."];
        return;
    }

    // a youtube link passed on the command line opens that video
    for (NSString *argument in [[[NSProcessInfo processInfo] arguments] subarrayWithRange:NSMakeRange(1, [[[NSProcessInfo processInfo] arguments] count] - 1)]) {
        if (![argument hasPrefix:@"-"] && ([argument rangeOfString:@"youtu"].location != NSNotFound)) {
            self.deeplink = [argument hasPrefix:@"http"] ? argument : [@"https://" stringByAppendingString:argument];
            break;
        }
    }

    [self loadConfig];

    id<VTWebKitAPI> configuration = [[configurationClass alloc] init];
    self.contentController = [configuration userContentController];
    [self.contentController addScriptMessageHandler:self name:VTHandlerName];

    id preferences = [configuration preferences];
    // youtube's policy turns on trusted types, which breaks code the tv app itself relies on (upstream strips it from the header)
    [self disableFeature:@"TrustedTypesEnabled" inPreferences:preferences];

    SEL developerExtras = NSSelectorFromString(@"_setDeveloperExtrasEnabled:");
    if ([preferences respondsToSelector:developerExtras]) {
        ((void (*)(id, SEL, BOOL))objc_msgSend)(preferences, developerExtras, YES); // right-click > Inspect Element
    }

    // videos start without a click, like on a tv
    SEL userAction = NSSelectorFromString(@"setMediaTypesRequiringUserActionForPlayback:");
    if ([configuration respondsToSelector:userAction]) {
        ((void (*)(id, SEL, NSUInteger))objc_msgSend)(configuration, userAction, (NSUInteger)0);
    }

    [self installUserScripts];

    NSRect frame = NSMakeRect(0, 0, 1200, 675);
    self.webView = [(id<VTWebKitAPI>)[webViewClass alloc] initWithFrame:frame configuration:configuration];
    if (![self.webView isKindOfClass:[NSView class]]) {
        [self fatal:@"VacuumTube couldn't start" detail:@"WebKit didn't create a web view."];
        return;
    }
    [self.webView setNavigationDelegate:self];
    [self.webView setUIDelegate:self];
    [(NSView *)self.webView setAutoresizingMask:(NSViewWidthSizable | NSViewHeightSizable)];

    // youtube only serves the tv interface to a tv app's user agent
    [self applyUserAgent];

    NSUInteger style = NSTitledWindowMask | NSClosableWindowMask | NSMiniaturizableWindowMask | NSResizableWindowMask;
    self.window = [[NSWindow alloc] initWithContentRect:frame styleMask:style backing:NSBackingStoreBuffered defer:NO];
    [self.window setTitle:@"VacuumTube"];
    [self.window setReleasedWhenClosed:NO];
    [self.window setDelegate:self];
    [self.window setBackgroundColor:[NSColor colorWithCalibratedRed:0.157 green:0.157 blue:0.157 alpha:1.0]];
    [self.window setContentAspectRatio:NSMakeSize(16, 9)];
    [self.window setContentMinSize:NSMakeSize(384, 216)]; // small enough to keep in a corner
    [self.window setCollectionBehavior:NSWindowCollectionBehaviorFullScreenPrimary];
    [self.window setContentView:(NSView *)self.webView];
    [self.window center];
    [self.window setFrameAutosaveName:@"VacuumTubeMain"];
    id onTop = [self.config objectForKey:@"keep_on_top"];
    [self applyKeepOnTop:[onTop respondsToSelector:@selector(boolValue)] && [onTop boolValue]];
    [self applyPageZoom];
    [self.window makeKeyAndOrderFront:nil];
    [self.window makeFirstResponder:(NSView *)self.webView];
    [NSApp activateIgnoringOtherApps:YES];

    [self.webView loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:VTStartURL]]];
    [self startWatchingSoundOutput];
    [[[NSWorkspace sharedWorkspace] notificationCenter] addObserver:self selector:@selector(systemDidWake:) name:NSWorkspaceDidWakeNotification object:nil];

    id fullscreen = [self.config objectForKey:@"fullscreen"];
    BOOL forced = [[[NSProcessInfo processInfo] arguments] containsObject:@"--fullscreen"];
    if (forced || ([fullscreen respondsToSelector:@selector(boolValue)] && [fullscreen boolValue])) {
        [self.window performSelector:@selector(toggleFullScreen:) withObject:nil afterDelay:0.5];
    }
}

@end

#if VT_EMBEDDED_WEBKIT
// A file only an installed Aqua WebKit puts in the system.
static NSString * const VTSystemAquaWebKitMarker = @"/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Frameworks/libpolyfill_classes.dylib";
#endif

// "VacuumTube --check" in Terminal: says what the app found on this Mac, without opening a window.
static int VTCheck(void) {
    NSString *version = [NSString stringWithContentsOfFile:[[[NSBundle mainBundle] resourcePath] stringByAppendingPathComponent:@"version.txt"] encoding:NSUTF8StringEncoding error:NULL];
    printf("VacuumTube %s\n", [[version stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] UTF8String] ?: "?");
    printf("OS X %s\n", [[[NSProcessInfo processInfo] operatingSystemVersionString] UTF8String]);
    NSBundle *webKit = VTWebKitBundle();
    printf("WebKit %ld (%s) from %s\n", (long)VTWebKitMajorVersion(), [[webKit objectForInfoDictionaryKey:@"CFBundleVersion"] UTF8String] ?: "?", [[webKit bundlePath] UTF8String] ?: "not found");
    printf("Safari's staged WebKit: %s\n", [[NSFileManager defaultManager] fileExistsAtPath:@"/System/Library/StagedFrameworks/Safari/WebKit.framework"] ? "present" : "not present");
    for (NSString *name in @[ @"WKWebView", @"WKWebViewConfiguration", @"WKUserScript", @"WKUserContentController", @"_WKUserStyleSheet" ]) {
        printf("%s: %s\n", [name UTF8String], NSClassFromString(name) ? "found" : "MISSING");
    }
    OSStatus answer = 0;
    BOOL hardware = VTHardwareH264(&answer);
    printf("Graphics: %s\n", [VTGraphicsCards() UTF8String]);
    printf("Memory: %.0f GB, %lu cores\n", (double)[[NSProcessInfo processInfo] physicalMemory] / 1073741824.0, (unsigned long)[[NSProcessInfo processInfo] activeProcessorCount]);
    printf("Hardware H.264 decoding: %s (VideoToolbox answered %d)\n", hardware ? "yes" : "no", (int)answer);
    printf("Graphics load figures: %s\n", [VTGraphicsLoad() UTF8String] ?: "none reported");
#if VT_SYSTEM_WEBKIT
    BOOL usable = NSClassFromString(@"WKWebView") && VTWebKitMajorVersion() >= 603;
    printf("%s\n", usable ? "This Mac can run VacuumTube." : "This Mac's WebKit is too old: install the latest Safari from Software Update.");
#elif VT_EMBEDDED_WEBKIT
    BOOL installed = [[NSFileManager defaultManager] fileExistsAtPath:VTSystemAquaWebKitMarker];
    printf("Aqua WebKit in the system: %s\n", installed ? "installed, and used instead of the copy inside the app" : "not installed, so the copy inside the app is used");
    BOOL usable = NSClassFromString(@"WKWebView") && VTWebKitMajorVersion() >= 625;
    printf("%s\n", usable ? "This Mac can run VacuumTube." : installed ? "The Aqua WebKit installed in the system is too old: install the current one." : "The WebKit inside the app did not load; the one above is the system's.");
#else
    BOOL usable = NSClassFromString(@"WKWebView") != Nil;
    printf("%s\n", usable ? "This Mac can run VacuumTube." : "Aqua WebKit isn't installed.");
#endif
    return usable ? 0 : 1;
}

#if VT_EMBEDDED_WEBKIT
// This build is the first executable of the one app for 10.9 to 10.11.
//
// On 10.10 and 10.11 it hands over to the executable beside it, the build that uses Safari's WebKit: Aqua WebKit is
// built for 10.9 and crashed at start on 10.11.
//
// On 10.9 it uses Aqua WebKit (Wowfunhappy's WebKit for 10.9, with its own network and media libraries), which the app
// carries. Its frameworks are built to live in /System/Library/Frameworks, so the process is started again with dyld
// told where they are instead:
// - DYLD_VERSIONED_FRAMEWORK_PATH makes dyld use the app's WebKit, WebCore, WebKitLegacy and JavaScriptCore in place of
//   the system's older ones (the way Safari picks up its updates). It only replaces a framework the system has;
// - DYLD_FALLBACK_FRAMEWORK_PATH covers the one it doesn't have on 10.9, WebKitLegacy;
// - DYLD_FALLBACK_LIBRARY_PATH is where dyld looks for a library that isn't at its recorded path, which is every
//   library Aqua WebKit brings along, since their recorded paths only exist on a Mac it was installed on;
// - the __XPC_ copies reach WebKit's own processes (web content, networking, GPU), which the system starts.
static void VTUseEmbeddedWebKit(const char *argv[]) {
    if (getenv("VT_EMBEDDED_WEBKIT")) return; // already started this way

    struct utsname system;
    int darwin = uname(&system) == 0 ? atoi(system.release) : 0;
    if (darwin >= 14) {
        NSString *safariBuild = [[[[NSBundle mainBundle] executablePath] stringByDeletingLastPathComponent] stringByAppendingPathComponent:@"VacuumTube-Safari"];
        execv([safariBuild fileSystemRepresentation], (char * const *)argv);
        VTLog(@"couldn't start %@ (%s), trying the WebKit inside the app", safariBuild, strerror(errno));
    }

    // Where Aqua WebKit is installed in the system, that copy is used as it is, like the 10.9-only build does: its
    // libraries exist at the recorded paths, so dyld would take those and mix them with the frameworks from the app.
    if ([[NSFileManager defaultManager] fileExistsAtPath:VTSystemAquaWebKitMarker]) {
        VTLog(@"Aqua WebKit is installed in the system; using it instead of the copy inside the app");
        return;
    }

    NSString *frameworks = [[[[NSBundle mainBundle] bundlePath] stringByAppendingPathComponent:@"Contents/Frameworks/AquaWebKit/Frameworks"] stringByResolvingSymlinksInPath];
    if (![[NSFileManager defaultManager] fileExistsAtPath:[frameworks stringByAppendingPathComponent:@"WebKit.framework/WebKit"]]) {
        VTLog(@"the WebKit that belongs inside the app is missing at %@", frameworks);
        return;
    }
    if ([frameworks rangeOfString:@":"].location != NSNotFound) {
        VTLog(@"the app is in a folder with a colon in its name, which the library search paths can't express: %@", frameworks);
        return;
    }

    NSString *nested = [frameworks stringByAppendingPathComponent:@"WebKit.framework/Versions/A/Frameworks"];
    NSString *libraries = [nested stringByAppendingPathComponent:@"WebCore.framework/Versions/A/Frameworks"];
    NSString *versioned = [@[ frameworks, nested ] componentsJoinedByString:@":"];
    NSString *fallbackFrameworks = [@[ frameworks, nested,
        [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Frameworks"], @"/Library/Frameworks", @"/Network/Library/Frameworks", @"/System/Library/Frameworks" // dyld's own defaults
    ] componentsJoinedByString:@":"];
    NSMutableArray *fallback = [NSMutableArray arrayWithArray:@[
        [frameworks stringByAppendingPathComponent:@"JavaScriptCore.framework/Versions/A/Frameworks"],
        libraries,
        [libraries stringByAppendingPathComponent:@"gstreamer/lib"],
        [libraries stringByAppendingPathComponent:@"gstreamer/lib/gstreamer-1.0"],
        [NSHomeDirectory() stringByAppendingPathComponent:@"lib"], @"/usr/local/lib", @"/lib", @"/usr/lib" // dyld's own defaults
    ]];
    // 10.11 removed a private function that Aqua WebKit's compatibility library calls; ElCapitan/ holds a copy of that
    // library that calls its public twin (which 10.9 lacks), and comes first there so that copy is the one found
    if (darwin >= 15) [fallback insertObject:[frameworks stringByAppendingPathComponent:@"ElCapitan"] atIndex:0];
    NSString *fallbackLibraries = [fallback componentsJoinedByString:@":"];

    setenv("DYLD_VERSIONED_FRAMEWORK_PATH", [versioned fileSystemRepresentation], 1);
    setenv("DYLD_FALLBACK_FRAMEWORK_PATH", [fallbackFrameworks fileSystemRepresentation], 1);
    setenv("DYLD_FALLBACK_LIBRARY_PATH", [fallbackLibraries fileSystemRepresentation], 1);
    setenv("__XPC_DYLD_VERSIONED_FRAMEWORK_PATH", [versioned fileSystemRepresentation], 1);
    setenv("__XPC_DYLD_FALLBACK_FRAMEWORK_PATH", [fallbackFrameworks fileSystemRepresentation], 1);
    setenv("__XPC_DYLD_FALLBACK_LIBRARY_PATH", [fallbackLibraries fileSystemRepresentation], 1);
    setenv("VT_EMBEDDED_WEBKIT", "1", 1);

    char path[PATH_MAX];
    uint32_t size = sizeof(path);
    if (_NSGetExecutablePath(path, &size) != 0) return;
    VTLog(@"starting again with the WebKit inside the app (%@)", frameworks);
    execv(path, (char * const *)argv);
    VTLog(@"couldn't start again: %s", strerror(errno));
}
#endif

int main(int argc, const char *argv[]) {
    @autoreleasepool {
#if VT_EMBEDDED_WEBKIT
        VTUseEmbeddedWebKit(argv);
#endif
        for (int index = 1; index < argc; index++) {
            if (strcmp(argv[index], "--check") == 0) return VTCheck();
        }
        static VTAppDelegate *delegate = nil; // NSApplication doesn't retain its delegate
        NSApplication *application = [NSApplication sharedApplication];
        delegate = [[VTAppDelegate alloc] init];
        [application setDelegate:delegate];
        [application setActivationPolicy:NSApplicationActivationPolicyRegular];
        [application run];
    }
    return 0;
}
