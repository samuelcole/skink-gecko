// What the app learns when a call is cut off: by a new page, or by the page's process dying. No window, no simulator.
import AppKit
import WebKit

setvbuf(stdout, nil, _IONBF, 0)
@MainActor final class Cut: NSObject, WKNavigationDelegate {
    let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 780))
    var finished: (() -> Void)?; var events: [String] = []; var start = Date()
    func at() -> String { String(format: "%.1fs", Date().timeIntervalSince(start)) }
    func webView(_ w: WKWebView, didCommit n: WKNavigation!) { events.append("new page \(w.url?.path ?? "") at \(at())") }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { finished?(); finished = nil }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { events.append("told the process died at \(at())") }
    func nap(_ s: Double) async { try? await Task.sleep(nanoseconds: UInt64(s * 1e9)) }
    func load() async { await withCheckedContinuation { c in finished = { c.resume() }; web.load(URLRequest(url: URL(string: "http://127.0.0.1:8415/checks.html")!)) } }
    func call(_ js: String) { start = Date(); events = []
        web.callAsyncJavaScript(js, arguments: [:], in: nil, in: .defaultClient) { r in
            switch r { case .success(let v): self.events.append("answer \(v) at \(self.at())")
            case .failure(let e as NSError): self.events.append("error \(e.domain) \(e.code) at \(self.at())") } } }
    func run() async {
        web.navigationDelegate = self
        let link = "const a=document.createElement('a');a.href='/same-origin-frame.html';document.body.append(a);a.click();"
        await load(); call(link + "return 'clicked'"); await nap(4); print("CHECK click opens a page, call returns at once:", events)
        await load(); call(link + "await new Promise(r=>setTimeout(r,3000));return 'finished'"); await nap(15); print("CHECK click opens a page, call still waiting:", events)
        await load(); let pid = web.value(forKey: "_webProcessIdentifier") as? Int32 ?? 0
        call("document.getElementById('plain').click();await new Promise(r=>setTimeout(r,8000));return 'finished'"); await nap(1)
        print("CHECK killing own page process:", pid > 0 ? kill(pid, SIGKILL) : -9); await nap(12); print("CHECK process killed mid-call:", events)
        print("CHECK DONE"); exit(0)
    }
}
let app = NSApplication.shared; app.setActivationPolicy(.prohibited)
Task { @MainActor in await Cut().run() }
app.run()
