# Sullam for iPhone

A small native app around the same pages your phone already shows from your Mac (docs/PHONE.md).
Nothing of Sullam runs on the phone: it still needs the Mac awake, with Sullam open, and Tailscale on
both. The app adds what a page added to the Home Screen cannot do:

- **Talk with one tap.** "Talk to Sullam" works from the Action button, Control Center, the Lock
  Screen, Siri ("Talk to Sullam"), Spotlight and the Shortcuts app. The app opens and the call starts.
- **Calls set up like calls.** The phone's audio is set for talking (speaker, echo cancellation, a
  headset if one is in), and the screen stays on while you talk.
- **Share into Sullam.** "Sullam" appears in every app's share sheet. Photos (up to 10), files (up to
  10), a link or some text open in a new chat's message box, with a note if you add one. Nothing is
  sent until you send it there. Up to 25 MB at a time.
- **Taps you can feel** and the number of things waiting for you on the app's icon.
- **A first screen that scans the square** in Settings → Phone on the Mac, and its own "Can't reach
  your Mac" screen that tries again when the network or the app comes back.

The pages decide everything else, so the app rarely needs rebuilding when Sullam changes.

## What you need

- A Mac with Xcode (from the App Store) and your Apple ID added in Xcode → Settings → Accounts.
- [XcodeGen](https://github.com/yonaskolb/XcodeGen), which writes the Xcode project from
  `project.yml`: `brew install xcodegen`.
- The iPhone with **Developer Mode** on (Settings → Privacy & Security → Developer Mode; it appears
  after the phone has been connected to Xcode once), on a cable or on the same Wi-Fi as the Mac.

### A free Apple ID or a paid developer account

| | Free Apple ID ("Personal Team") | Apple Developer Program |
|---|---|---|
| How long the app keeps opening | Seven days, then run it again from Xcode | A year |
| Sharing photos and files into Sullam | Only if Xcode allows the App Group for your team; without it, text and links only | Yes |
| TestFlight | No | Yes |

Notifications stay with the Home Screen app for now: it gets them through Web Push. The iPhone app
would need Apple's push service, which needs a paid account and is not written yet. You can keep both
on the phone; each is paired on its own.

## Building and running

```bash
cd ios
cp Local.xcconfig.example Local.xcconfig   # then put your team in it
xcodegen
open Sullam.xcodeproj
```

1. In `Local.xcconfig`, set `DEVELOPMENT_TEAM` to your team (Xcode → Settings → Accounts → your
   Apple ID shows it). It is git-ignored, and it keeps your team when the project is generated again.
   Choosing the team in Xcode's Signing & Capabilities works too, until the next `xcodegen`.
2. If Xcode says the bundle identifiers are taken, change `app.sullam.phone` (and the two that start
   with it) in `project.yml` to something of your own, and the App Group `group.app.sullam.phone` in
   the three `.entitlements` files and in `Shared/SharedStore.swift` to match. Run `xcodegen` again.
3. Choose your iPhone at the top of the window and press Run. The first time, the phone asks you to
   trust the developer: Settings → General → VPN & Device Management.
4. In the app, scan the square in Settings → Phone on the Mac (or type the address), then pair with
   the six-digit code as you did for the Home Screen app.

The app icon comes from `npm run appicon` at the top of the repository, which fills
`Sullam/Assets.xcassets/AppIcon.appiconset`.

## Putting Talk where your thumb is

- **Action button** (iPhone 15 Pro and later): Settings → Action Button → Shortcut → Sullam → Talk to
  Sullam. Or Controls → Talk to Sullam.
- **Control Center:** swipe down, press and hold, Add a Control → Sullam → Talk to Sullam.
- **Lock Screen:** press and hold the Lock Screen → Customise → Lock Screen → tap a button at the
  bottom → Talk to Sullam.
- **Siri:** "Talk to Sullam", or "New chat in Sullam".

## How it fits together

| Part | File |
|---|---|
| The app, its shortcuts and links (`sullam://talk`, `sullam://new`, `sullam://shared`) | `Sullam/SullamApp.swift`, `Sullam/AppModel.swift` |
| The web view and the bridge to the page | `Sullam/WebController.swift` |
| Haptics, call audio, the Mac's address | `Sullam/Native.swift` |
| Connect, scan, "Can't reach your Mac" | `Sullam/Views.swift`, `Sullam/QRScannerView.swift` |
| Talk to Sullam and New chat (App Intents) | `Shared/TalkIntents.swift` |
| The Control Center button | `SullamControls/SullamControls.swift` |
| The share sheet | `SullamShare/` |

The page finds `window.sullamPhone` before its own scripts run (`web/lib/phone.ts` describes it). The
app answers the page through one event, `sullam:native`, with `{ kind: 'talk' }`, `{ kind: 'open',
path }` or `{ kind: 'share', text, url, files }`, kept until the page says it is ready.

The app shows only your Mac's address. Any other web address opens in Safari. The microphone is
allowed for your Mac's page only, and iOS asks you once. A `sullam://talk` link can come from any
app, so it does not turn the microphone on by itself: the page asks first. The Action button, the
control and Siri start the call at once, because you pressed them.
