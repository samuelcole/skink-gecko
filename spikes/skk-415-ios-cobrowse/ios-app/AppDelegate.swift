// A small app that reads, points at and presses something on a test page. CHECKS=1 runs Checks.swift instead.

import UIKit
import WebKit

final class SpikeViewController: UIViewController, WKNavigationDelegate {
    var webView: WKWebView!
    var nav: CoreNavDelegate!
    var bridge: CoreBridge!
    var navContinuation: CheckedContinuation<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        bridge = CoreBridge()
        let config = makeConfiguration(bridge: bridge)
        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(webView)

        nav = CoreNavDelegate()
        webView.navigationDelegate = nav

        Task { @MainActor in
            await self.runSpike()
        }
    }

    func load(_ urlString: String) async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            var resumed = false
            nav.onFinish = {
                guard !resumed else { return }
                resumed = true
                cont.resume()
            }
            webView.load(URLRequest(url: URL(string: urlString)!))
        }
    }

    @MainActor
    func runSpike() async {
        NSLog("SPIKE: starting iOS Simulator cobrowse spike")
        await load("http://127.0.0.1:8415/index.html")

        // READ
        let readResult = await evalJS(WebpaneJS.readStructure, in: webView)
        NSLog("SPIKE: READ -> %@", readResult.description)

        // POINT
        let pointJS = """
        (function() {
            document.getElementById('intro').scrollIntoView({block: 'center'});
            var target = document.getElementById('selection-text');
            target.style.outline = '3px solid orange';
            target.style.backgroundColor = '#ffef99';
            var rect = target.getBoundingClientRect();
            return JSON.stringify({scrolledToY: window.scrollY, rect: {top: rect.top, left: rect.left}});
        })();
        """
        let pointResult = await evalJS(pointJS, frame: nil, world: skinkIsolatedWorld, in: webView)
        NSLog("SPIKE: POINT -> %@", pointResult.description)

        // PRESS: a click made by script, which the page can tell from a person's.
        let snapshotResult = await evalJS(WebpaneJS.snapshot, frame: nil, world: skinkIsolatedWorld, in: webView)
        NSLog("SPIKE: snapshot (for refs) -> %@", snapshotResult.description)
        var readBtnRef: String?
        if case .ok(let v) = snapshotResult, let s = v as? String, let data = s.data(using: .utf8),
           let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
            readBtnRef = arr.first(where: { ($0["id"] as? String) == "readBtn" })?["ref"] as? String
        }
        if let ref = readBtnRef {
            let pressResult = await evalJS(WebpaneJS.lookCheckClick(ref: ref), frame: nil, world: skinkIsolatedWorld, in: webView)
            NSLog("SPIKE: PRESS (untrusted JS click, ref=%@) -> %@", ref, pressResult.description)
        } else {
            NSLog("SPIKE: PRESS -> SKIPPED, no ref found for readBtn")
        }

        NSLog("SPIKE: DONE")
    }
}

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        return true
    }

    // This SDK requires scene-based lifecycle even for a throwaway single-window app — an
    // AppDelegate-only app (no UIApplicationSceneManifest / no UISceneDelegate) fails to launch
    // on this simulator with "UIScene life cycle is required for apps built with this SDK."
    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = ProcessInfo.processInfo.environment["CHECKS"] == "1" ? ChecksViewController() : SpikeViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
}
