// The app's state: which Mac it shows, whether that Mac answered, and the actions on their way to the
// page (a call asked for from the Action button, a share from another app).
import Foundation
import Network
import SwiftUI

@MainActor
final class AppModel: ObservableObject {
    /// The Mac's address (https, host and port), or nil before the first connection.
    @Published private(set) var mac: URL?
    /// The connect screen is showing: the first run, or "Connect to another Mac".
    @Published private(set) var connecting: Bool
    /// The last load of the page failed: the native "Can't reach your Mac" screen is showing.
    @Published var unreachable = false
    /// The page has loaded since the app last asked for it. Until then the app shows its own
    /// "Connecting to your Mac" instead of an empty screen (over Tailscale a load can take seconds).
    @Published var loaded = false
    /// "Try again" was pressed and that load has not finished or failed yet.
    @Published var retrying = false

    let web: WebController
    private let monitor = NWPathMonitor()
    private var observer: NSObjectProtocol?
    /// Inbox folders already handed to the web view; each is deleted once the page has it.
    private var pickedUp = Set<String>()

    init() {
        let saved = SharedStore.macOrigin
        mac = saved
        connecting = saved == nil
        web = WebController()
        web.model = self
        observer = NotificationCenter.default.addObserver(forName: PendingActions.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.takePending() }
        }
        // The network came back (Tailscale switched on, out of a lift): try the Mac again.
        monitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in self?.networkBack() }
        }
        monitor.start(queue: DispatchQueue(label: "app.sullam.phone.network"))
        if let saved { web.load(saved) }
        takePending()
        pickUpInbox()
    }

    // MARK: The Mac

    func connect(to origin: URL) {
        SharedStore.macOrigin = origin
        mac = origin
        connecting = false
        unreachable = false
        web.load(origin)
    }

    func changeMac() { connecting = true }

    /// Back to the page without changing anything; only when there is a Mac to go back to.
    func cancelConnect() {
        if mac != nil { connecting = false }
    }

    func retry() {
        guard let mac else { return }
        retrying = true
        web.load(mac)
    }

    func becameActive() {
        takePending()
        pickUpInbox()
        if unreachable { retry() }
    }

    private func networkBack() {
        if unreachable { retry() }
    }

    // MARK: Links into the app

    /// sullam://talk, sullam://new, sullam://shared (from the share extension) and sullam://connect.
    func handle(url: URL) {
        guard url.scheme?.lowercased() == "sullam" else { return }
        switch url.host?.lowercased() {
        case "talk":
            // Any app can open a sullam:// link, so a link does not turn the microphone on by itself: the page
            // asks first (Home's ?talk=1). The Action button, Siri and the control use TalkToSullamIntent.
            web.send(["kind": "open", "path": "/?talk=1"])
        case "new":
            web.send(["kind": "open", "path": "/?focus=1"])
        case "shared":
            pickUpInbox()
            if let share = Self.share(from: url) { web.send(share) }
        case "connect":
            connecting = true
        default:
            break
        }
    }

    // MARK: Actions on their way to the page

    private func takePending() {
        for action in PendingActions.take() {
            var detail = action
            let stamp = detail.removeValue(forKey: "at") as? Double
            web.send(detail, at: stamp.map { Date(timeIntervalSince1970: $0) } ?? Date())
        }
    }

    /// Hands every share the extension left in the App Group to the page, oldest first.
    func pickUpInbox() {
        guard let inbox = SharedStore.inbox,
              let folders = try? FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
        else { return }
        var found: [(folder: URL, manifest: ShareManifest)] = []
        for folder in folders where !pickedUp.contains(folder.lastPathComponent) {
            let file = folder.appendingPathComponent(ShareManifest.fileName)
            guard let data = try? Data(contentsOf: file), let manifest = try? JSONDecoder().decode(ShareManifest.self, from: data) else { continue }
            found.append((folder, manifest))
        }
        for entry in found.sorted(by: { $0.manifest.created < $1.manifest.created }) {
            pickedUp.insert(entry.folder.lastPathComponent)
            if let detail = Self.detail(for: entry.manifest, in: entry.folder) {
                web.send(detail, inbox: entry.folder)
            } else {
                try? FileManager.default.removeItem(at: entry.folder)
            }
        }
    }

    private static func detail(for manifest: ShareManifest, in folder: URL) -> [String: Any]? {
        var detail: [String: Any] = ["kind": "share"]
        if let text = manifest.text, !text.isEmpty { detail["text"] = text }
        if let link = manifest.url, !link.isEmpty { detail["url"] = link }
        var files: [[String: Any]] = []
        for file in manifest.files {
            // Only a plain name inside the share's own folder.
            guard !file.file.contains("/"), !file.file.hasPrefix(".") else { continue }
            guard let data = try? Data(contentsOf: folder.appendingPathComponent(file.file)) else { continue }
            files.append(["name": file.name, "type": file.type, "data": data.base64EncodedString()])
        }
        if !files.isEmpty { detail["files"] = files }
        return detail.count > 1 ? detail : nil
    }

    /// The share extension's fallback without an App Group: sullam://shared?text=…&url=…
    private static func share(from url: URL) -> [String: Any]? {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        var detail: [String: Any] = ["kind": "share"]
        if let text = items.first(where: { $0.name == "text" })?.value, !text.isEmpty {
            detail["text"] = String(text.prefix(8000))
        }
        if let link = items.first(where: { $0.name == "url" })?.value,
           let parsed = URL(string: link), ["http", "https"].contains(parsed.scheme?.lowercased() ?? "") {
            detail["url"] = link
        }
        return detail.count > 1 ? detail : nil
    }
}
