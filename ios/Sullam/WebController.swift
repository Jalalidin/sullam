// The web view that shows the Mac's pages, and the bridge between them and the phone.
//
// The page → the phone: window.sullamPhone (web/lib/phone.ts), defined before the page's own scripts run.
// The phone → the page: CustomEvent('sullam:native') with { kind: 'talk' | 'open' | 'share', … }, kept here
// until the page calls sullamPhone.ready() and delivered in order.
import AVFoundation
import UIKit
@preconcurrency import UserNotifications
import WebKit

@MainActor
final class WebController: NSObject {
    weak var model: AppModel?
    let webView: WKWebView

    /// The Mac's address the web view may show (https, host, port).
    private var origin: URL?
    /// The page has said it listens for 'sullam:native'. False again on every new document.
    private var pageReady = false
    private var queue: [Pending] = []
    private weak var popup: UINavigationController?

    private struct Pending {
        var detail: [String: Any]
        var at: Date
        /// The share's inbox folder, deleted once the page has it.
        var inbox: URL?
    }

    static let paper = UIColor(red: 25 / 255, green: 25 / 255, blue: 25 / 255, alpha: 1)

    override init() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        // A call started from the Action button begins without a tap on the page.
        config.mediaTypesRequiringUserActionForPlayback = []
        // The pairing credential (sullam_device) must survive restarts.
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = "Mobile/15E148 SullamPhone/1"
        let content = WKUserContentController()
        config.userContentController = content
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()

        content.addUserScript(WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.add(WeakMessageHandler(self), name: "sullam")

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = Self.paper
        webView.underPageBackgroundColor = Self.paper
        webView.scrollView.backgroundColor = Self.paper
        // The page runs edge to edge and keeps clear of the notch and the home bar itself (viewport-fit=cover).
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // The app is one screen; its lists scroll on their own.
        webView.scrollView.bounces = false
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = false
        #if DEBUG
        webView.isInspectable = true
        #endif
    }

    func load(_ origin: URL) {
        self.origin = origin
        pageReady = false
        model?.loaded = false
        guard let start = URL(string: origin.absoluteString + "/") else { return }
        webView.load(URLRequest(url: start))
    }

    // MARK: Events for the page

    func send(_ detail: [String: Any], at: Date = Date(), inbox: URL? = nil) {
        queue.append(Pending(detail: detail, at: at, inbox: inbox))
        flush()
    }

    private func flush() {
        guard pageReady, model?.unreachable != true else { return }
        // A call or a page asked for minutes ago is no longer what the person wants; a share waits until it is handed over.
        let now = Date()
        queue.removeAll { ($0.detail["kind"] as? String) != "share" && now.timeIntervalSince($0.at) > 120 }
        let items = queue
        queue.removeAll()
        for item in items { deliver(item) }
    }

    private func deliver(_ item: Pending) {
        webView.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('sullam:native', { detail }))",
            arguments: ["detail": item.detail],
            in: nil,
            in: .page
        ) { [weak self] result in
            Task { @MainActor in
                switch result {
                case .success:
                    if let folder = item.inbox { try? FileManager.default.removeItem(at: folder) }
                case .failure:
                    // The page went away in between: handed over the next time it says it is ready.
                    self?.queue.append(item)
                }
            }
        }
    }

    // MARK: Helpers

    private func isMac(_ url: URL) -> Bool {
        guard let origin else { return false }
        return url.scheme?.lowercased() == origin.scheme?.lowercased()
            && url.host?.lowercased() == origin.host?.lowercased()
            && (url.port ?? 443) == (origin.port ?? 443)
    }

    private func isMacHost(_ host: String) -> Bool {
        guard let mine = origin?.host?.lowercased() else { return false }
        return host.lowercased() == mine
    }

    /// Web addresses that are not the Mac's open in Safari.
    private func openOutside(_ url: URL) {
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return }
        UIApplication.shared.open(url)
    }

    private func showUnreachable() {
        pageReady = false
        model?.unreachable = true
        model?.retrying = false
    }

    /// The bridge the page finds on window before its own scripts run (web/lib/phone.ts, SullamPhone).
    private static let bridgeScript = """
    (function () {
      if (window.sullamPhone) return;
      var post = function (m) { try { window.webkit.messageHandlers.sullam.postMessage(m); } catch (e) {} };
      window.sullamPhone = {
        haptic: function (kind) { post({ op: 'haptic', kind: String(kind || 'light') }); },
        setBadge: function (count) { post({ op: 'badge', count: Math.max(0, Math.floor(Number(count) || 0)) }); },
        share: function (item) { post({ op: 'share', item: item || {} }); },
        openExternal: function (url) { post({ op: 'open', url: String(url) }); },
        call: function (state) { post({ op: 'call', state: state === 'start' ? 'start' : 'end' }); },
        ready: function () { post({ op: 'ready' }); }
      };
      // The page has drawn (two frames after its document is read): the app's "Connecting" can go. The
      // load as a whole may take longer, since a slow picture or request holds it back.
      var shown = function () { requestAnimationFrame(function () { requestAnimationFrame(function () { post({ op: 'shown' }); }); }); };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', shown, { once: true });
      else shown();
    })();
    """
}

// MARK: - The page → the phone

extension WebController: WKScriptMessageHandler {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === webView,
              message.frameInfo.isMainFrame,
              isMacHost(message.frameInfo.securityOrigin.host),
              let body = message.body as? [String: Any],
              let op = body["op"] as? String
        else { return }
        switch op {
        case "haptic":
            Haptics.play(body["kind"] as? String)
        case "badge":
            setBadge((body["count"] as? NSNumber)?.intValue ?? 0)
        case "share":
            share(body["item"] as? [String: Any] ?? [:])
        case "open":
            if let text = body["url"] as? String, let url = URL(string: text) { openOutside(url) }
        case "call":
            if body["state"] as? String == "start" { CallAudio.start() } else { CallAudio.end() }
        case "shown":
            model?.unreachable = false
            model?.loaded = true
            model?.retrying = false
        case "ready":
            pageReady = true
            flush()
        default:
            break
        }
    }

    private func setBadge(_ count: Int) {
        let center = UNUserNotificationCenter.current()
        let asked = "askedForBadge"
        // Asked once, the first time there is something to count.
        if count > 0, !UserDefaults.standard.bool(forKey: asked) {
            UserDefaults.standard.set(true, forKey: asked)
            center.requestAuthorization(options: [.badge]) { granted, _ in
                if granted { center.setBadgeCount(count) { _ in } }
            }
            return
        }
        center.setBadgeCount(max(0, count)) { _ in }
    }

    private func share(_ item: [String: Any]) {
        var things: [Any] = []
        if let text = item["text"] as? String, !text.isEmpty { things.append(text) }
        if let link = item["url"] as? String, let url = URL(string: link) { things.append(url) }
        if things.isEmpty, let title = item["title"] as? String, !title.isEmpty { things.append(title) }
        guard !things.isEmpty, let top = Presenter.top() else { return }
        let sheet = UIActivityViewController(activityItems: things, applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = top.view
        top.present(sheet, animated: true)
    }
}

/// Holds the web view's message handler weakly: WKUserContentController keeps its handlers alive.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?

    init(_ target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

// MARK: - Navigation

extension WebController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        let scheme = url.scheme?.lowercased() ?? ""
        let mainFrame = navigationAction.targetFrame?.isMainFrame ?? true
        switch scheme {
        case "sullam":
            model?.handle(url: url)
            decisionHandler(.cancel)
        case "http", "https":
            if isMac(url) || !mainFrame {
                // The Mac's own pages, and a frame inside one of them, stay where the page put them.
                decisionHandler(.allow)
            } else {
                openOutside(url)
                decisionHandler(.cancel)
            }
        case "about", "blob", "data":
            decisionHandler(.allow)
        default:
            // mailto:, tel: and the like belong to the phone.
            if navigationAction.navigationType == .linkActivated { UIApplication.shared.open(url) }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // Tailscale answers for the Mac while Sullam is closed there: the page itself is not reachable.
        if webView === self.webView, navigationResponse.isForMainFrame,
           let http = navigationResponse.response as? HTTPURLResponse, [502, 503, 504].contains(http.statusCode) {
            decisionHandler(.cancel)
            showUnreachable()
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard webView === self.webView else { return }
        pageReady = false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView else { return }
        model?.unreachable = false
        model?.loaded = true
        model?.retrying = false
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView === self.webView else { return }
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard webView === self.webView else { return }
        failed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView, let origin else { return }
        load(origin)
    }

    private func failed(_ error: Error) {
        let e = error as NSError
        // Cancelled by a newer load, or by our own policy (a 502 above, a link opened in Safari).
        if e.domain == NSURLErrorDomain, e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain", e.code == 102 { return }
        showUnreachable()
    }
}

// MARK: - Windows, the microphone and the page's own dialogs

extension WebController: WKUIDelegate {
    /// target=_blank and window.open: the Mac's pages open in a sheet over the app, anything else in Safari.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "http" || scheme == "https", !isMac(url) {
            openOutside(url)
            return nil
        }
        guard let top = Presenter.top() else { return nil }
        let child = WKWebView(frame: .zero, configuration: configuration)
        child.navigationDelegate = self
        child.uiDelegate = self
        child.backgroundColor = Self.paper
        let page = PopupController(webView: child)
        let sheet = UINavigationController(rootViewController: page)
        page.navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak sheet] _ in
            sheet?.dismiss(animated: true)
        })
        popup = sheet
        top.present(sheet, animated: true)
        return child
    }

    func webViewDidClose(_ webView: WKWebView) {
        if webView !== self.webView { popup?.dismiss(animated: true) }
    }

    /// The page asks for the microphone (dictation, a call): allowed for the Mac's own page only. iOS still asks the person once.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(isMacHost(origin.host) ? .grant : .deny)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default) { _ in completionHandler() })
        if !Presenter.present(alert) { completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "Cancel"), style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default) { _ in completionHandler(true) })
        if !Presenter.present(alert) { completionHandler(false) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: String(localized: "Cancel"), style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default) { [weak alert] _ in completionHandler(alert?.textFields?.first?.text ?? "") })
        if !Presenter.present(alert) { completionHandler(nil) }
    }
}

/// A window the page opened (an attachment, a report), in a sheet with Done.
private final class PopupController: UIViewController {
    let webView: WKWebView

    init(webView: WKWebView) {
        self.webView = webView
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func loadView() {
        view = webView
    }
}
