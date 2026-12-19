// One tap to start. These open the app and leave an action for the page (PendingActions); the app hands
// it over as soon as the page says it is ready. Compiled into the app (Shortcuts, Siri, Spotlight, the
// Action button) and into the controls extension (Control Center and the Lock Screen).
import AppIntents

struct TalkToSullamIntent: AppIntent {
    static let title: LocalizedStringResource = "Talk to Sullam"
    static let openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        PendingActions.add(["kind": "talk"])
        return .result()
    }
}

struct NewChatIntent: AppIntent {
    static let title: LocalizedStringResource = "New chat with Sullam"
    static let openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        PendingActions.add(["kind": "open", "path": "/?focus=1"])
        return .result()
    }
}
