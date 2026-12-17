// The small things the page asks the phone for: a tap you can feel, the sound set up for a call, and a
// place to show a sheet from.
import AVFoundation
import UIKit

@MainActor
enum Haptics {
    /// 'light' for a choice, 'success' when something finished, 'warning' when it failed.
    static func play(_ kind: String?) {
        switch kind {
        case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
        default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }
}

/// A voice call: the phone's audio set up for talking (speaker, echo cancellation, a headset if one is in)
/// and the screen kept on. With the audio background mode the sound is not cut the moment the screen locks.
@MainActor
enum CallAudio {
    static func start() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP])
            try session.setActive(true)
        } catch {
            // The page's own audio still works with the system's default route.
        }
        UIApplication.shared.isIdleTimerDisabled = true
    }

    static func end() {
        UIApplication.shared.isIdleTimerDisabled = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

@MainActor
enum Presenter {
    /// The view controller on top, to present a sheet or an alert from.
    static func top() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let windows = scenes.flatMap { $0.windows }
        var top = (windows.first { $0.isKeyWindow } ?? windows.first)?.rootViewController
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }

    /// Presents `controller`; false when there is nowhere to show it.
    @discardableResult
    static func present(_ controller: UIViewController) -> Bool {
        guard let top = top() else { return false }
        top.present(controller, animated: true)
        return true
    }
}

/// The Mac's address from what was scanned or typed: https only, its host and port, the rest dropped.
enum MacAddress {
    static func origin(from raw: String) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard let parts = URLComponents(string: text),
              parts.scheme?.lowercased() == "https",
              let host = parts.host, !host.isEmpty, !host.contains(" ")
        else { return nil }
        var origin = URLComponents()
        origin.scheme = "https"
        origin.host = host.lowercased()
        origin.port = parts.port
        return origin.url
    }
}
