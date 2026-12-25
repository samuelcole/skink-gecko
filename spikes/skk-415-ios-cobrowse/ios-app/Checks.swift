// The checks. Every line starts with CHECK so the log can be read on its own.
import UIKit
import WebKit

func say(_ s: String) { print("CHECK " + s); fflush(stdout) }

final class ChecksViewController: UIViewController, WKUIDelegate {
    var web: WKWebView!
    let bridge = CoreBridge()
    let nav = CoreNavDelegate()
    var urlSeen: [String] = []
    var kvo: NSKeyValueObservation?
    var popups = 0
    let world = skinkIsolatedWorld

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .white
        web = WKWebView(frame: .zero, configuration: makeConfiguration(bridge: bridge))
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        let g = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([web.topAnchor.constraint(equalTo: g.topAnchor), web.bottomAnchor.constraint(equalTo: g.bottomAnchor),
                                     web.leadingAnchor.constraint(equalTo: g.leadingAnchor), web.trailingAnchor.constraint(equalTo: g.trailingAnchor)])
        web.navigationDelegate = nav
        web.uiDelegate = self
        kvo = web.observe(\.url) { [weak self] w, _ in self?.urlSeen.append(w.url?.absoluteString ?? "nil") }
        Task { @MainActor in await run() }
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? { popups += 1; return nil }

    func js(_ body: String, _ w: WKContentWorld? = nil, frame: WKFrameInfo? = nil) async -> String {
        do { let v = try await web.callAsyncJavaScript(body, arguments: [:], in: frame, contentWorld: w ?? world); return v.map { "\($0)" } ?? "nil" }
        catch { let e = error as NSError; return "ERROR \(e.domain) \(e.code) \(e.userInfo["WKJavaScriptExceptionMessage"] ?? e.localizedDescription)" }
    }
    func page(_ e: String) async -> String { await js("return JSON.stringify(\(e))", .page) }
    func nap(_ s: Double) async { try? await Task.sleep(nanoseconds: UInt64(s * 1e9)) }
    func load(_ u: String) async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            nav.onFinish = { [weak self] in self?.nav.onFinish = nil; c.resume() }
            web.load(URLRequest(url: URL(string: u)!))
        }
    }

    @MainActor func run() async {
        await load("http://127.0.0.1:8415/checks.html"); await nap(0.5)
        let inView = """
        return await new Promise(r=>{const o=new IntersectionObserver(es=>{o.disconnect();r(JSON.stringify(es.filter(e=>e.isIntersecting).map(e=>e.target.id||e.target.textContent)))});
        document.querySelectorAll('h1,h2,p,button').forEach(e=>o.observe(e))})
        """
        say("in-view at top: " + (await js(inView)))

        let before = await page("log.mutations")
        let point = """
        const n=document.getElementById('far').firstChild,i=n.data.indexOf('disturb and puzzle'),r=new Range();r.setStart(n,i);r.setEnd(n,i+18);
        const s=new CSSStyleSheet();s.replaceSync('::highlight(skink){background:#fd6}');document.adoptedStyleSheets=[...document.adoptedStyleSheets,s];
        CSS.highlights.set('skink',new Highlight(r));const b=r.getBoundingClientRect();scrollBy(0,b.top-innerHeight/2);
        await new Promise(r=>setTimeout(r,300));const a=r.getBoundingClientRect();
        return JSON.stringify({scrollY,top:a.top,innerHeight,visible:a.top>0&&a.bottom<innerHeight})
        """
        say("point far down: " + (await js(point)))
        say("page mutations before/after pointing: \(before)/" + (await page("log.mutations")) + "; page can list highlight: " + (await page("[...CSS.highlights.keys()]")) + "; page sees extra style sheets: " + (await page("document.adoptedStyleSheets.length")))
        say("in-view after pointing: " + (await js(inView)))
        say("selection from Skink's world: " + (await js("getSelection().selectAllChildren(document.getElementById('far'));return getSelection().toString()")))
        let shot = await withCheckedContinuation { (c: CheckedContinuation<Data?, Never>) in web.takeSnapshot(with: nil) { i, _ in c.resume(returning: i?.pngData()) } }
        try? shot?.write(to: URL(fileURLWithPath: NSTemporaryDirectory() + "point.png")); say("snapshot \(NSTemporaryDirectory())point.png")
        _ = await js("getSelection().removeAllRanges();scrollTo(0,0)")

        urlSeen = []; bridge.locationChanges = []; nav.navigationEvents = []
        _ = await js("history.pushState({},'','/checks.html?step=2')", .page); await nap(0.4)
        say("page pushState: native url changes=\(urlSeen) script hook=\(bridge.locationChanges.count) navigation events=\(nav.navigationEvents.count)")

        say("closed root, ordinary world: " + (await js("return String(document.getElementById('closed').shadowRoot)")))
        if #available(iOS 27.0, *) {
            let c = WKContentWorld.Configuration(); c.allowAccessingClosedShadowRoots = true
            say("closed root, iOS 27 world: " + (await js("return document.getElementById('closed').shadowRoot?.textContent??'null'", WKContentWorld(configuration: c))))
        }
        say("page sees Skink's message handlers: " + (await page("typeof window.webkit?.messageHandlers?.skinkUserTouch")))

        _ = await js("for(const i of ['plain','strict','box','submit'])document.getElementById(i).click()")
        say("script clicks: " + (await page("({plain:log.plain,strictAccepted:log.strict,strictRefused:log.strictRefused,submit:log.submit,box:document.getElementById('box').checked})")))
        _ = await js("document.getElementById('opener').click()")
        say("window.open after a script click: " + (await page("log.open")) + " popup requests=\(popups)")

        _ = await js("const t=document.getElementById('tracked');t.value='naive';t.dispatchEvent(new Event('input',{bubbles:true}))", .page)
        say("typing, plain value set in page's world: accepted=" + (await page("log.accepted")))
        _ = await js("const t=document.getElementById('tracked');t.value='isolated';t.dispatchEvent(new Event('input',{bubbles:true}))")
        say("typing, value set from Skink's world: accepted=" + (await page("log.accepted")))
        say("insertText returned " + (await js("const t=document.getElementById('strictInput');t.focus();return document.execCommand('insertText',false,'hello')")) + ": " + (await page("({value:document.getElementById('strictInput').value,trusted:log.strictInput})")))
        _ = await js("const t=document.getElementById('edit');t.focus();document.execCommand('insertText',false,'rich')")
        say("typing in an editable area: " + (await page("document.getElementById('edit').textContent")))
        _ = await js("document.activeElement.blur()"); await nap(0.8)

        let f = bridge.frameAnnouncements.last { ($0["href"] as? String)?.contains("checks-frame") == true }?["frameInfo"] as? WKFrameInfo
        if let f = f { say("other-site frame: " + (await js("const b=document.getElementById('b');b.click();return location.origin+' '+b.textContent", frame: f))) } else { say("other-site frame: NO FRAME INFO") }

        let r = await js("scrollTo(0,0);const f=i=>{const b=document.getElementById(i).getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]};return JSON.stringify([f('strict'),f('opener')])")
        let pts = (try? JSONSerialization.jsonObject(with: Data(r.utf8))) as? [[Double]] ?? []
        let o = web.convert(CGPoint.zero, to: nil)
        bridge.userTouchEvents = []; popups = 0
        _ = await js("log.open=null", .page)
        if pts.count == 2 { say("TAP \(Int(pts[0][0] + o.x)) \(Int(pts[0][1] + o.y)) \(Int(pts[1][0] + o.x)) \(Int(pts[1][1] + o.y))") }
        for _ in 0..<90 where bridge.userTouchEvents.count < 2 { await nap(0.5) }
        await nap(1)
        say("after real taps: strict accepted=" + (await page("log.strict")) + " touch events=\(bridge.userTouchEvents) open=" + (await page("log.open")) + " popups=\(popups)")

        // Stopping: a call with several steps looks at a flag between them; a single step can't be recalled.
        async let multi = js("window.stop=false;let n=0;for(let i=0;i<10;i++){if(window.stop)return 'stopped after '+n;document.getElementById('plain').click();n++;await new Promise(r=>setTimeout(r,200))}return 'did all '+n")
        await nap(0.5); _ = await js("window.stop=true"); say("stop between steps: " + (await multi))

        say("DONE")
    }
}
