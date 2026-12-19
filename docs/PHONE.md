# Sullam on your phone

Sullam runs on your Mac. Your phone becomes a second screen onto it: the same conversations, the same
agent, the same approvals, from wherever you are. Nothing of Sullam runs on the phone and nothing of
yours is stored there except a small credential that says "this is my phone".

There are two ways to have it on an iPhone. Both use everything below; they differ only in the frame.

| | Home Screen app | iPhone app |
|---|---|---|
| What it is | Sullam added to the Home Screen from Safari | A small native app around the same pages |
| What you need | Nothing but Safari | Xcode on the Mac and an Apple ID |
| Stays installed | Yes | Seven days with a free Apple ID, a year with a paid developer account |
| Talk in one tap | From the app | Also from the Action button, the Lock Screen, Control Center and Siri |
| Share into Sullam | No | From any app's share sheet: photos, files, links and text |
| Notifications | Yes (Web Push) | Not yet: they need Apple's push service and a paid developer account |
| Status | In this version | Written (`ios/`), built with Xcode: see "The iPhone app" below |

## What you need

- **The Mac awake, with Sullam open.** The phone only shows what the Mac is doing. If the Mac sleeps,
  the phone says "Can't reach your Mac".
- **Tailscale on the Mac and on the phone**, signed in to the same account. Tailscale is a private
  link between a person's own devices; nothing is opened to the internet.
- **HTTPS certificates turned on in Tailscale** (its admin console, under DNS). The phone needs a
  secure address for the microphone to work. This publishes the Mac's Tailscale name (for example
  `my-mac.tail1234.ts.net`) in public certificate records. Nothing on the Mac becomes public.

## Setting it up

1. On the Mac: Sullam → Settings → **Phone** → turn it on. If Tailscale is missing, switched off,
   signed out or has no HTTPS yet, the page says which and what to do.
2. On the phone: point the camera at the square on that page. Sullam opens in Safari.
3. Tap Share → **Add to Home Screen**, then open Sullam from the Home Screen.
4. On the Mac choose **Show a code**; type the six digits on the phone.

The code lasts ten minutes and works once. To pair another phone, show another code.

## What a phone can and cannot do

A paired phone can chat, dictate, read everything you can read, and approve or decline what Sullam
asks. It can turn the emergency stop **on**.

Only the Mac can widen what Sullam may do or who may get in. From a phone these are refused, and their
controls are hidden:

- signing in as someone, first-run setup, changing a password, people and roles
- sharing a folder, running a new program, signing in to an AI account
- adding a model, a connector, a connected system, web search keys, an API token, Telegram
- "Always allow" (the phone approves this once; it cannot stop the asking)
- releasing the emergency stop
- pairing codes and the list of phones

The rule is one table, `MAC_ONLY` in `server/phone/door.ts`, checked by `scripts/phone-check.mts`.

## How it is protected

The Mac app's server answers on `127.0.0.1` only, to the Sullam window, which holds a token made for
that run (`docs/DESKTOP.md`). Phone access adds one more name it answers to: this Mac's own name on
your tailnet, and only while the switch is on.

- **The door.** `tailscale serve` terminates HTTPS on the Mac and passes requests to Sullam with the
  original Host. The server admits that Host only if the request came by HTTPS and not through Funnel
  (Tailscale's way of publishing to the internet, which Sullam never switches on). Any other Host is
  refused, as before. On this door only the app's own files and `/api` exist; MCP, A2A and the sign-in
  return page stay on the Mac. A change must come from Sullam's own page (the `Origin` is checked).
- **An unpaired device on your tailnet** can load the app's files, learn its name and try a pairing
  code. It gets no data. A code exists only while you are showing one, lasts ten minutes and is
  cancelled after five wrong tries.
- **Pairing** gives the phone a device credential: `sullam_device`, a cookie the page cannot read,
  sent only to `/api/phone`, kept for a year and refused after 90 days without use. The Mac stores
  its hash, never the credential.
- **Sessions** on the phone last one day and are renewed quietly from the credential. A phone's
  session is refused on the Mac's door and the Mac's on the phone's. API tokens are not accepted on
  the phone door at all.
- **The credential is tied to the Tailscale account** it was paired from. Copied to another person's
  device on a shared tailnet, it is refused.
- **Removing a phone** (Settings → Phone on the Mac, or "Unpair this phone" on the phone) ends its
  sessions on the very next request.
- **The launch token never reaches the phone.** The phone door does not read or set it.
- **Quitting Sullam** switches its `tailscale serve` off; nothing stays served from the Mac. Sullam
  only ever switches off what it switched on.
- **The ledger** records phone access going on and off, each pairing, each removal and a cancelled
  code. It never holds a code or a credential.

What it does not protect against: someone who has your unlocked phone has what you have on it, as with
any app. Remove the phone from the Mac.

## Opening quickly

The installed app opens from its own kept copy at once and asks the Mac for a newer one behind it. A
newer copy is kept only together with the files it starts with, so the kept copy always starts, even
when the Mac has moved on to a later build or cannot be reached; without such a copy the Mac is asked
first, as before. A
newer version reloads the page straight away if nothing has been typed yet, otherwise the next time the
app comes back to the front. When the day's session has run out, the quiet sign-in brings back who you
are in the same answer, so the app is ready after one request. The menu's lists are read the first
time the menu opens.

## When it says "Can't reach your Mac"

One of three things, in order of likelihood: Tailscale is off on the phone; the Mac is asleep or
off; Sullam is closed on the Mac. The app tries again by itself when the phone comes back online or
the app is brought to the front.

## Notifications

Sullam can tell the phone when it needs you, finishes, or has a reminder, even when the app is closed.
It is Web Push to the app on the Home Screen: no Telegram and no Apple account. Turn it on from the app
on the phone, from the offer on Home or Settings → Reaching you (an iPhone only allows it from Sullam
added to the Home Screen, and only from a tap). "Test" sends one at once.

- **What is sent**: whatever the one rule lets reach out (Settings → Reaching you: quiet hours, the most
  a day, requests always). Approvals and questions are marked urgent.
- **What the lock screen shows**: one line ("Needs your OK" and what it is; a report's first line). With
  "Hide details outside Sullam", or when the work is Confidential or above, a fixed line only ("A report is
  ready"). The class is the highest the conversation reached, so a mission's report, a reminder or a
  summary from a Confidential conversation is held back too. The Mac's banner and Telegram follow the same
  rule (`server/resident/outside.ts`).
- **Who can read it**: the message is encrypted to the phone (RFC 8291) and signed with this Mac's own
  key; Apple's push service carries it but cannot read it. Only a paired phone, through the phone door,
  can turn it on, and only real push services (Apple, Google, Mozilla, Microsoft) are sent to.
- **When answered elsewhere**: a notification still showing goes away when the app is opened or brought
  to the front. The app's icon shows how many things need you.
- **With Telegram too**: once the phone has notifications, Telegram keeps only what was asked there.
- **Removing the phone** on the Mac removes its notifications. A changed Tailscale name is a new
  address: turn them on again from the app at the new address.

## Voice

Dictation works: your voice goes from the phone to the Mac, and from there to whichever engine you
chose (the speech model on the Mac, or Grok). Voice calls are open in the page as on the Mac; on a
phone they should be treated as a trial until they have been used on a real iPhone, because audio
routing and echo in Home Screen apps vary between iOS versions.

## The iPhone app

A thin native frame around the same pages (`ios/`; how to build it is in `ios/README.md`). Everything
above still holds: the app opens the Mac's Tailscale address, pairs with the same six-digit code and
keeps the same credential. What the frame adds:

- **A first screen that scans the square** on Settings → Phone, or takes the address typed in, and a
  native "Can't reach your Mac" screen that tries again when the phone is back online or the app comes
  to the front ("Trying…" while it does). While the page loads, the app shows the Sullam mark and
  "Connecting to your Mac…" rather than an empty screen, until the page has drawn.
- **Talk in one tap.** "Talk to Sullam" is an App Shortcut, so it can go on the Action button, in
  Siri, Spotlight and Shortcuts with no setup, and a Control Center and Lock Screen control (iOS 18).
  The call starts at once, without a second tap on the page, and the app sets the phone's audio up for
  talking and keeps the screen awake while the call is on. "New chat with Sullam" opens Home with the
  cursor in the box.
- **Sullam in the share sheet.** Photos, files, a link or text from any app go to a new chat's box,
  with a note if you add one. Nothing is sent until you send it there. A second share is added to what
  is already in the box, so nothing typed or shared before is lost. Files need the app group the
  app and its share extension both read; a personal team that refuses it still shares links and text.
- **The number on the icon** and **a tap you can feel**, as the page asks for them.
- Links to other sites open in Safari; the app stays on your Mac's address.

**What it cannot do yet:** notifications. Web Push only reaches a page added to the Home Screen, and a
native app needs Apple's push service, which needs a paid developer account and a key on the Mac. Keep
the Home Screen app for notifications until then; both can be paired at once.

**The bridge** between the frame and the pages is in `web/lib/phone.ts`. The app puts
`window.sullamPhone` on the page before it loads (haptic, setBadge, share, openExternal, call, ready);
the page answers `ready()` once it listens, and the app then sends what it was holding as a
`sullam:native` event: `{kind: 'talk'}`, `{kind: 'open', path}` (a path inside the app, checked by
`safeAppPath`), or `{kind: 'share', text, url, files}` (files as base64). A page has no way to reach the
bridge, and on the Mac or in a browser nothing listens. `scripts/ui-check.mts` drives the page with a
stand-in for the app.

It needs:

- Xcode from the App Store on the Mac (the current one; this Mac's macOS runs it).
- Your Apple ID in Xcode (Settings → Accounts), and Developer Mode on the phone.
- With a free Apple ID the app stops opening after seven days and is run again from Xcode. The Home
  Screen app has no such limit.

## Trying it without Tailscale

For development, the two stand-ins used by the checks also work by hand:

```bash
# The server, as the desktop app starts it, answering as a made-up tailnet name
SULLAM_DESKTOP=1 SULLAM_HOST=127.0.0.1 PORT=47399 SULLAM_PUBLIC_URL=http://127.0.0.1:47399 \
  SULLAM_LAUNCH_TOKEN=dev SULLAM_PHONE_HOST=sullam-dev.example.ts.net SULLAM_DATA_DIR=/tmp/sullam-dev npm start
# In place of `tailscale serve`: a browser at http://127.0.0.1:47400 is "the phone"
node scripts/trial/fake-serve.mjs --to 47399 --host sullam-dev.example.ts.net --port 47400
```

Open `http://127.0.0.1:47399/?launch=dev` as the Mac and `http://127.0.0.1:47400` at a phone's size as
the phone. `SULLAM_TAILSCALE_BIN=scripts/trial/fake-tailscale.mjs` stands in for the Tailscale tool in
the desktop app (`FAKE_TS_MODE` picks the state).

## Where the code is

| Part | File |
|---|---|
| The two doors, and what only the Mac may do | `server/phone/door.ts` |
| Pairing, devices, sessions | `server/phone/index.ts` |
| Tailscale control | `desktop/tailscale.mjs`, wired in `desktop/main.mjs` |
| Settings → Phone | `web/pages/admin/Phone.tsx` |
| The pairing screen | `web/shell/Pair.tsx` |
| Session renewal, reconnecting after the app was away | `web/lib/api.ts` |
| Home Screen install | `web/public/manifest.json`, `web/public/sw.js`, `web/index.html` |
| Phone layout | `web/styles/phone.css`, `web/lib/viewport.ts`, `web/ui/phone-sheet.tsx` |
| Notifications: keys, encryption, subscriptions, the channel | `server/push/`, `web/lib/push.ts`, `web/public/sw.js` |
| The iPhone app, and its bridge to the pages | `ios/`, `web/lib/phone.ts` (events handled in `web/shell/Shell.tsx`) |
| Checks | `scripts/phone-check.mts`, `scripts/phone-desktop-check.mts`, `scripts/push-check.mts`, `scripts/ui-check.mts` (Home's box, the bridge) |
