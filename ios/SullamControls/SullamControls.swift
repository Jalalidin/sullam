// "Talk to Sullam" as a control (iOS 18 and later): in Control Center, on the Lock Screen, and on the
// Action button. It runs TalkToSullamIntent, which opens the app and starts a call.
import AppIntents
import SwiftUI
import WidgetKit

@main
struct SullamControlsBundle: WidgetBundle {
    var body: some Widget {
        TalkControl()
    }
}

struct TalkControl: ControlWidget {
    static let kind = "app.sullam.phone.controls.talk"

    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: Self.kind) {
            ControlWidgetButton(action: TalkToSullamIntent()) {
                Label("Talk to Sullam", systemImage: "waveform")
            }
        }
        .displayName("Talk to Sullam")
        .description("Starts a call with Sullam.")
    }
}
