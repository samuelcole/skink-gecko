# Can Skink share a page with you in Apple's web view?

An experiment, not part of the app. It checks whether an iPhone app can read, point at, click and type in a page it doesn't own, using `WKWebView` and only made-up pages on `127.0.0.1`. There is no agent: every step is fixed.

- `server/serve.py` serves the test pages on ports 8415 and 8416.
- `ios-app/` is the simulator app. `build-ios.sh` builds it. `run-checks.sh <device id> <log>` starts the simulator without its window, runs the checks, sends two real taps with `idb` and shuts it down.
- `mac-checks/main.swift` checks what the app learns when a call is cut off by a new page or a dead page process: `swiftc main.swift -o /tmp/checks && /tmp/checks`.

What to know before building on it:

- A click made by script has `isTrusted` false, and a page can refuse it. `execCommand("insertText")` gives a trusted `input` event.
- Run scripts in a separate `WKContentWorld`. The page can't see its variables, but it can see changes to the document and named CSS highlights.
- Watch `WKWebView.url` for address changes within a page. Wrapping `history.pushState` in a separate world misses the page's own calls.
- A call still waiting when the page is replaced never answers. Give every call a time limit, and treat the action as one that may have happened.
