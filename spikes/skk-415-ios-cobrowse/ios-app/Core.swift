// The web view setup and page scripts shared by both screens of this experiment.

import Foundation
import WebKit

public enum JSResult {
    case ok(Any?)
    case err(String)

    public var description: String {
        switch self {
        case .ok(let v):
            if let v = v { return String(describing: v) }
            return "null"
        case .err(let e):
            return "ERROR: \(e)"
        }
    }
}

@MainActor
public func evalJS(_ js: String, in webView: WKWebView) async -> JSResult {
    await withCheckedContinuation { (cont: CheckedContinuation<JSResult, Never>) in
        webView.evaluateJavaScript(js) { result, error in
            if let error = error {
                cont.resume(returning: .err("\(error)"))
            } else {
                cont.resume(returning: .ok(result))
            }
        }
    }
}

@MainActor
public func evalJS(_ js: String, frame: WKFrameInfo?, world: WKContentWorld, in webView: WKWebView) async -> JSResult {
    await withCheckedContinuation { (cont: CheckedContinuation<JSResult, Never>) in
        webView.evaluateJavaScript(js, in: frame, in: world) { result in
            switch result {
            case .success(let v):
                cont.resume(returning: .ok(v))
            case .failure(let e):
                cont.resume(returning: .err("\(e)"))
            }
        }
    }
}

// MARK: - Navigation delegate (shared)

public final class CoreNavDelegate: NSObject, WKNavigationDelegate {
    public var onFinish: (() -> Void)?
    public var navigationEvents: [String] = []
    public var processTerminated = false

    public override init() { super.init() }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        navigationEvents.append("didFinish url=\(webView.url?.absoluteString ?? "nil")")
        onFinish?()
    }

    public func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        navigationEvents.append("didCommit url=\(webView.url?.absoluteString ?? "nil")")
    }

    public func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        navigationEvents.append("didStartProvisionalNavigation url=\(webView.url?.absoluteString ?? "nil")")
    }

    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        processTerminated = true
        navigationEvents.append("webViewWebContentProcessDidTerminate")
    }
}

// MARK: - Script message bridge (shared)

public final class CoreBridge: NSObject, WKScriptMessageHandler {
    public var frameAnnouncements: [[String: Any]] = []
    public var userTouchEvents: [[String: Any]] = []
    public var mutationEvents: [[String: Any]] = []
    public var locationChanges: [[String: Any]] = []

    public override init() { super.init() }

    public func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        switch message.name {
        case "skinkFrameAnnounce":
            var rec: [String: Any] = (message.body as? [String: Any]) ?? [:]
            rec["isMainFrame"] = message.frameInfo.isMainFrame
            rec["frameInfo"] = message.frameInfo
            frameAnnouncements.append(rec)
        case "skinkUserTouch":
            userTouchEvents.append((message.body as? [String: Any]) ?? [:])
        case "skinkMutation":
            mutationEvents.append((message.body as? [String: Any]) ?? [:])
        case "skinkLocationChange":
            locationChanges.append((message.body as? [String: Any]) ?? [:])
        default:
            break
        }
    }
}

// MARK: - Shared JS payloads and configuration

public let skinkIsolatedWorld = WKContentWorld.world(name: "skinkIsolated")

/// Builds a WKWebViewConfiguration wired with the frame-announce + user-touch + mutation bridges,
/// all in the isolated world, identically on macOS and iOS.
@MainActor
public func makeConfiguration(bridge: CoreBridge) -> WKWebViewConfiguration {
    let config = WKWebViewConfiguration()
    let ucc = WKUserContentController()

    let announceSrc = """
    (function() {
        try {
            window.webkit.messageHandlers.skinkFrameAnnounce.postMessage({ href: location.href, title: document.title });
        } catch (e) {}
    })();
    """
    let announceScript = WKUserScript(source: announceSrc, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: skinkIsolatedWorld)
    ucc.addUserScript(announceScript)

    let touchSrc = """
    (function() {
        document.addEventListener('pointerdown', function(e) {
            try {
                window.webkit.messageHandlers.skinkUserTouch.postMessage({
                    isTrusted: e.isTrusted,
                    targetId: (e.target && e.target.id) || null,
                    pointerType: e.pointerType || null
                });
            } catch (err) {}
        }, true);
    })();
    """
    let touchScript = WKUserScript(source: touchSrc, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: skinkIsolatedWorld)
    ucc.addUserScript(touchScript)

    // Misses the page's own pushState, because Skink's world has its own copy of history. Watch WKWebView.url instead.
    let locationWatchSrc = """
    (function() {
        function announce(how) {
            try { window.webkit.messageHandlers.skinkLocationChange.postMessage({ href: location.href, how: how }); } catch (e) {}
        }
        var origPush = history.pushState;
        history.pushState = function() { var r = origPush.apply(this, arguments); announce('pushState'); return r; };
        var origReplace = history.replaceState;
        history.replaceState = function() { var r = origReplace.apply(this, arguments); announce('replaceState'); return r; };
        window.addEventListener('popstate', function() { announce('popstate'); });
        window.addEventListener('hashchange', function() { announce('hashchange'); });
    })();
    """
    let locationWatchScript = WKUserScript(source: locationWatchSrc, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: skinkIsolatedWorld)
    ucc.addUserScript(locationWatchScript)

    ucc.add(bridge, contentWorld: skinkIsolatedWorld, name: "skinkFrameAnnounce")
    ucc.add(bridge, contentWorld: skinkIsolatedWorld, name: "skinkUserTouch")
    ucc.add(bridge, contentWorld: skinkIsolatedWorld, name: "skinkMutation")
    ucc.add(bridge, contentWorld: skinkIsolatedWorld, name: "skinkLocationChange")

    config.userContentController = ucc
    return config
}

// MARK: - webpane_* stand-in operations, as plain JS strings shared by every host

public enum WebpaneJS {
    public static let readStructure = """
    (function() {
        function describe(el) {
            return { tag: el.tagName, role: el.getAttribute('role'), aria: el.getAttribute('aria-label'),
                     id: el.id || null, text: (el.innerText || el.textContent || '').trim().slice(0, 60) };
        }
        var headings = Array.from(document.querySelectorAll('h1,h2,h3')).map(describe);
        var buttons = Array.from(document.querySelectorAll('button')).map(describe);
        var inputs = Array.from(document.querySelectorAll('input')).map(function(el){
            var d = describe(el); d.type = el.type; d.autocomplete = el.autocomplete; return d;
        });
        return JSON.stringify({headings: headings, buttons: buttons, inputs: inputs, title: document.title, href: location.href});
    })();
    """

    public static let getSelectionText = "window.getSelection().toString();"

    /// webpane_snapshot-style: assigns stable refs kept ONLY in a WeakMap in the isolated world
    /// (never written to the DOM), tags sensitive (password/payment) and destructive-hinted elements.
    public static let snapshot = """
    (function() {
        window.__skinkRefs = window.__skinkRefs || new Map();
        window.__skinkRefCounter = window.__skinkRefCounter || 0;
        function refFor(el) {
            for (var [k, v] of window.__skinkRefs) { if (v === el) return k; }
            window.__skinkRefCounter++;
            var ref = 'e' + window.__skinkRefCounter;
            window.__skinkRefs.set(ref, el);
            return ref;
        }
        var out = [];
        document.querySelectorAll('button, input').forEach(function(el) {
            var sensitive = (el.tagName === 'INPUT' && (el.type === 'password' || el.autocomplete === 'cc-number'));
            var destructive = el.dataset && el.dataset.destructive === 'true';
            out.push({ ref: refFor(el), tag: el.tagName, type: el.type || null, id: el.id, sensitive: sensitive, destructive: destructive });
        });
        return JSON.stringify(out);
    })();
    """

    public static let targetsRecheck = """
    (function() {
        var out = [];
        for (var [ref, el] of (window.__skinkRefs || new Map())) {
            out.push({ref: ref, stillInDocument: document.contains(el), id: el.id});
        }
        return JSON.stringify(out);
    })();
    """

    /// One-round-trip "look + check + click": resolve a ref, verify it is still attached and not
    /// stale/sensitive, then click it — all inside a single evaluateJavaScript call.
    public static func lookCheckClick(ref: String) -> String {
        """
        (function() {
            var el = (window.__skinkRefs || new Map()).get('\(ref)');
            if (!el) return JSON.stringify({ok: false, reason: 'ref not found'});
            if (!document.contains(el)) return JSON.stringify({ok: false, reason: 'stale: no longer in document'});
            var sensitive = (el.tagName === 'INPUT' && el.type === 'password');
            if (sensitive) return JSON.stringify({ok: false, reason: 'sensitive field, refusing to act without native gating'});
            el.click();
            return JSON.stringify({ok: true, clickedId: el.id});
        })();
        """
    }
}
