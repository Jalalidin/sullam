// Sullam on the iPhone: a thin native frame around the pages the Mac serves to the phone. Nothing of
// Sullam runs here; the app adds what a Home Screen page cannot do (docs/PHONE.md, "The iPhone app").
import AppIntents
import SwiftUI

@main
struct SullamApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .onOpenURL { model.handle(url: $0) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { model.becameActive() }
        }
    }
}

/// What the Shortcuts app, Siri, Spotlight and the Action button offer without any setup.
struct SullamShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: TalkToSullamIntent(),
            phrases: ["Talk to \(.applicationName)", "Start a call with \(.applicationName)"],
            shortTitle: "Talk to Sullam",
            systemImageName: "waveform"
        )
        AppShortcut(
            intent: NewChatIntent(),
            phrases: ["New chat in \(.applicationName)"],
            shortTitle: "New chat",
            systemImageName: "square.and.pencil"
        )
    }
}
