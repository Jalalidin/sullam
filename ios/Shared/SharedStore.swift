// What the app and its two extensions share: the App Group, the Mac's address and the actions waiting
// for the page. A free Apple ID's personal team may not be allowed an App Group; everything here then
// falls back to the app's own settings, and only the share extension loses something (photos and files).
import Foundation

enum SharedStore {
    static let appGroup = "group.app.sullam.phone"

    /// The App Group's folder, or nil when this build has no App Group.
    static var container: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
    }

    static var hasGroup: Bool { container != nil }

    /// The App Group's settings, or this process's own when there is no group.
    static var defaults: UserDefaults {
        if hasGroup, let shared = UserDefaults(suiteName: appGroup) { return shared }
        return .standard
    }

    /// Where the share extension leaves what was shared: one folder per share, with a share.json in it.
    static var inbox: URL? {
        container?.appendingPathComponent("Inbox", isDirectory: true)
    }

    private static let macKey = "macOrigin"

    /// The Mac's address: https, its host and port, nothing else (MacAddress.origin makes it).
    static var macOrigin: URL? {
        get { defaults.string(forKey: macKey).flatMap { URL(string: $0) } }
        set {
            if let newValue { defaults.set(newValue.absoluteString, forKey: macKey) } else { defaults.removeObject(forKey: macKey) }
        }
    }
}

/// Actions asked for outside the page (an App Intent, the Control Center button), kept until the app hands
/// them to the page. An intent may run in the controls extension, so they go through the shared settings.
enum PendingActions {
    static let didChange = Notification.Name("app.sullam.phone.pendingActions")
    private static let key = "pendingActions"

    static func add(_ action: [String: String]) {
        var list = SharedStore.defaults.array(forKey: key) as? [[String: Any]] ?? []
        var item: [String: Any] = action
        item["at"] = Date().timeIntervalSince1970
        list.append(item)
        SharedStore.defaults.set(list, forKey: key)
        NotificationCenter.default.post(name: didChange, object: nil)
    }

    /// Everything waiting, oldest first; the list is emptied.
    static func take() -> [[String: Any]] {
        let list = SharedStore.defaults.array(forKey: key) as? [[String: Any]] ?? []
        if !list.isEmpty { SharedStore.defaults.removeObject(forKey: key) }
        return list
    }
}
