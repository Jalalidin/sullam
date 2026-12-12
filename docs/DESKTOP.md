# Sullam desktop app

Sullam also ships as a desktop app for Mac (Windows and Linux builds use the same code, but have
not been packaged or tested yet). It is the same Sullam: the app either runs a private Sullam
server on the person's own computer, or opens the Sullam their IT team installed. The web app
inside the window is unchanged, so packs, desks, the Library, proactivity and the ledger behave
exactly as they do on a server.

The desktop app exists for two reasons:

- **Personal AI accounts.** Providers allow a person's own subscription to be used only by an app
  on that person's own computer. On the desktop, Sullam can offer "Continue with ChatGPT" and can
  work through Codex, Claude Code or Grok Build that are already signed in on the same computer.
  A shared server cannot do either (see `docs/RESEARCH_NOTES.md`, sections 1 and 10).
- **A native feel.** A real window with the Mac title bar, menus and shortcuts, a Dock badge for
  "Needs you", system notifications, `sullam://` links and a menu-bar icon.

## Starting it

```bash
npm install
npm run build                   # the window loads the built web app from dist/web
npm run desktop                 # development run, with developer tools
npm run desktop:pack            # builds the web app, then writes release/Sullam-darwin-arm64/Sullam.app
npm run desktop:install         # puts that app in /Applications in place of the installed one
```

`desktop:install` leaves one Sullam on the Mac: it quits the running one (as with ⌘Q, never
forced), keeps the installed one as `release/previous-<version>.zip` (an archive, which macOS does
not list as an app), moves the packed app into /Applications (so no copy stays in `release/`), checks
the signature, tells macOS to forget the packed path, and opens the new app (`--no-open` skips that).
It refuses a trial build. Archiving the old app instead of moving it matters: the Dock and recent
items follow an app that is moved, so the old way (`mv` to `release/previous-*/Sullam.app`) could
leave them pointing at the old copy beside the new one, and every copy left as an app is one more
"Sullam" for Spotlight and sullam:// links.

A client edition carries its own name and only that client's pack. It keeps its profile and data
apart from any other Sullam on the same computer, and opens its pack without any settings:

```bash
npm run build && SULLAM_SHIP_PACKS=<pack> SULLAM_APP_NAME="Sullam <Client>" node desktop/pack.mjs
# writes release/Sullam <Client>-darwin-arm64/Sullam <Client>.app
```

The build writes `desktop/build.json` (name and pack) into the bundle only. Pack test files and the
private-names list stay out.

### Size

The speech model for dictation is the largest thing the app carries after Electron itself.
`SULLAM_SHIP_MODELS` chooses what goes in (folders under `models/`, comma separated):

| Value | What ships | Trade-off |
| --- | --- | --- |
| *(not set)* | `onnx-community/whisper-small` (about 240 MB) | Good dictation in Arabic and English, works offline |
| `onnx-community/whisper-base` | Whisper base (about 78 MB) | Lighter; noticeably weaker in Arabic |
| `none` | No local speech model | Smallest app; dictation needs a connected speech model |
| `all` | Everything in `models/` | Largest |

```bash
SULLAM_SHIP_MODELS=onnx-community/whisper-base npm run desktop:pack
```

The natural voice for calls (about 583 MB to download, 0.85 GB unpacked) is not in the app. After the
first start the app fetches it by itself, once, into the data folder, so updates keep it; until it
arrives a call uses the basic voice (the dictation model above and the Mac's own voice). For a computer
that cannot download it, `SULLAM_SHIP_VOICE=1` puts it inside the app (from `models/voice/`, which
`sh scripts/spike/voice/fetch.sh` fills):

```bash
SULLAM_SHIP_VOICE=1 npm run desktop:pack
```

Browser-only parts of the speech and OCR libraries, source maps and type files are left out of
every build; the server never loads them.

Packaging downloads Electron once. On a computer without internet access, point it at a folder
that already holds the Electron zip:

```bash
SULLAM_ELECTRON_ZIP_DIR=~/Library/Caches/electron/<hash> npm run desktop:pack
```

The packaged app is ad-hoc signed, not notarised, so the first time macOS needs a right-click →
**Open**. It is about 630 MB with the default speech model: Electron (about 250 MB), the speech
model (about 260 MB on disk) and Node packages (about 120 MB). See "Size" above for lighter builds.

## The welcome screen: two ways to run

The first launch asks **"Where should Sullam run?"** (in English or Arabic):

| Choice | What happens |
|---|---|
| **On this computer** | The app starts a private Sullam server bound to `127.0.0.1` and keeps its data in the app's own folder. The person can sign in with ChatGPT or use the AI tools already signed in on this computer. |
| **My organisation's server** | The person types the address of the Sullam their IT team runs. The app checks `/api/health` before saving it, stops any local server, and from then on opens that address with the organisation's sign-in, models and rules. Only `https` addresses are accepted, except `http://localhost` for testing. |

The choice can be changed later from **Sullam → Where Sullam Runs…**. If the local server fails to
start, the welcome screen shows the reason with **Try again**, **Show log** and **Choose another
server**.

## How the local server is protected

On a shared computer, other programs and other users can reach `127.0.0.1`. Sullam therefore
treats the local server like any other server, plus three locks:

- **Host check.** Requests must name `127.0.0.1:<port>` as their host, which blocks web pages that
  try to reach the server through a lookalike domain (DNS rebinding).
- **Launch token.** Each start creates a random token. The window opens with it once (`?launch=`),
  and the server swaps it for an `httpOnly`, `SameSite=Strict` cookie called `sullam_launch`.
  Other callers must send the token in the `x-sullam-launch` header or as a Bearer token. Only
  `/api/health` and the ChatGPT sign-in callback (`/auth/callback`) work without it.
- **Port.** The app prefers port 47310 and takes any free port if that one is busy.

The usual sign-in, roles, data classes and egress rules then apply on top.

**One more door, when you open it.** Settings → Phone lets your own phone use the Sullam on this Mac
through Tailscale. While it is on, the server also answers to this Mac's name on your tailnet, by
HTTPS only, and only for a phone you paired with a six-digit code from this screen. That door never
sees the launch token, serves no MCP or A2A, and cannot change what Sullam may do. The switch is kept
by the app (`desktop.json`), which drives `tailscale serve` and closes the door again when Sullam
quits. See `docs/PHONE.md`.

**Sealing keys and tokens.** The server seals API keys and sign-in tokens with a secret. In the
packaged app that secret is created once, protected with the macOS Keychain (Electron's
`safeStorage`) and stored as `secret.bin` in the app's folder. An older `data/.secret.key` is
kept so existing connections still open. Development runs and trial profiles use the ordinary
file secret.

**Environment.** The server runs with a clean environment: the app passes only what it needs and
removes `NODE_OPTIONS`, so a setting in the person's shell cannot inject code into the server.

## Window and system integration

- **Window:** hidden-inset title bar with the traffic lights at 16,19, a translucent sidebar,
  minimum size 1024 × 680. Its ordinary size and place (what it returns to when no longer maximised)
  and whether it was maximised are remembered between launches (`desktop.json`: `bounds`, `maximized`).
  The place is used only when the window's top would land on a display that is there now; after a
  monitor was unplugged it opens centred on the main display, never larger than that display
  (`desktop/window-place.mjs`).
- **Closing the window (Mac):** it only hides, and Sullam keeps running, as other Mac apps do. Opening
  it again from the Dock, the menu-bar icon, a notification or a link is immediate and keeps the
  chat, its scroll and what was being typed. ⌘Q quits. On Windows and Linux closing it quits.
- **A crashed page:** if the window's page crashes or is ended for using too much memory, it is
  loaded again, once. A second crash within a minute shows the welcome screen's error with "Show
  log" opening `logs/desktop.log`, where crashes, a page that stops answering and Electron's other
  processes stopping are written.
- **Lockdown:** `contextIsolation` on, `sandbox` on, `nodeIntegration` off, no `<webview>`.
  New windows and links to any other origin open in the system browser (only `http` and `https`
  links; anything else is ignored). A server's redirect to another origin is treated the same way
  (`desktop/guard.mjs`), with one exception below.
- **Single sign-on in the window:** "Continue with single sign-on" goes to the server's
  `/api/auth/oidc/start`, which redirects to the organisation's identity provider. Only a sign-in
  started there may leave Sullam's origin, and the first step out must be that server redirect, not the
  page going somewhere itself. Then only `https` addresses (or `http` on this computer, for testing), for
  at most 15 minutes from reaching the provider however many steps it takes, and it ends as soon as the
  window is back on Sullam. The
  provider's pages never get the bridge. Until 0.9.2 a redirect was not checked at all, so the
  provider's page loaded with the whole bridge and its own next step was sent to the system
  browser, which broke the sign-in.
- **Permissions:** only microphone and camera (for voice notes), notifications, sanitised
  clipboard writes and full screen, and only for the Sullam origin. Everything else is refused.
  The microphone also needs macOS: the app reads macOS's answer first, shows macOS's own question
  when it has never been asked, and refuses the page at once when macOS has said no, so the page
  can say what to do instead of waiting (0.7.2). Settings → Tools and access shows macOS's answer
  and the app's signing, opens System Settings → Privacy & Security → Microphone, and offers "Ask
  again" (`tccutil reset Microphone app.sullam.desktop`).
- **Messages between the page and the app:** a message counts only when it comes from the main
  frame of the expected window while that frame shows Sullam's own origin (or, for the welcome
  screen and the screen panel, their own files). Before exposing anything, the preload asks the app
  whether the page is one of Sullam's; any other page gets no bridge. Only the welcome screen may ask
  to start, retry or show the log. `scripts/desktop-guard-check.mts` covers these rules.
- **Choosing an organisation's server:** if its address redirects to another origin, the welcome
  screen asks for the final address instead of saving one the window would then refuse.
- **Dock badge:** the "Needs you" count, capped at 999.
- **Notifications:** shown only when the window is not focused, and clicking one opens the
  relevant page inside Sullam (links must start with `/`).
- **Links:** `sullam://open?to=/path` opens a page in the app. The path must start with `/` and
  not `//`, so a link cannot send the window to another site.
- **Asking from Shortcuts, Siri or a launcher (stage 8E):** `sullam://ask?text=…` opens quick ask
  with the words in its box. They are only typed in, never sent: you read them and press Send.
  Control characters are dropped and at most 4,000 characters are kept. A link that starts the app,
  or comes while Sullam is still starting, waits until Sullam is up. A trial profile does not take
  these links.

#### A Shortcut: "Ask Sullam"

In the Shortcuts app on the Mac, make a new shortcut named **Ask Sullam** with three actions:

1. **Ask for Input**: Text, prompt "What should I ask Sullam?"
2. **URL Encode**: the Provided Input.
3. **Open URLs**: `sullam://ask?text=` followed by the URL Encoded Text.

Then "Hey Siri, Ask Sullam" asks for the words and opens quick ask with them. For text selected in
any app, use **Receive Text from Quick Actions** (Services) instead of the first action: the
selection goes to quick ask, and the shortcut appears in the app's Services menu.
- **Menu-bar icon:** Open Sullam, Needs You, New Conversation, Quit.

### Menus and shortcuts

The menus and the menu-bar icon speak the language Sullam is set to (English or Arabic); the page tells
the app over `desktop:ui` and the choice is kept for the next start.

| Menu | Item | Shortcut |
|---|---|---|
| Sullam | Settings… | ⌘, |
| Sullam | Where Sullam Runs… | |
| File | New Chat | ⌘N |
| File | Start a Meeting, Quick Ask, Talk to Sullam, Search… | (Quick Ask: the chosen shortcut) |
| File | Open Data Folder, Show Log | (local mode only) |
| Edit | Undo, Redo, Cut, Copy, Paste, Select All | the usual keys |
| View | Toggle Sidebar | |
| View | Chat, Library, Agent (one person) or Workflows (a team), Activity | ⌘1 to ⌘4 |
| View | Developer tools | (development runs only) |
| Help | Sullam Documentation | |

## Finding the AI tools on this computer

Apps opened from the Dock do not see the `PATH` a person has in Terminal. At start the app asks
the login shell once for its `PATH` and adds the usual places (Homebrew, `~/.local/bin`,
`~/.grok/bin` and the npm global folder), so that tools installed for the command line are found.
The question goes out as soon as the app starts, in the background: the window opens meanwhile, and
only the server, which needs the `PATH`, waits for the answer (`desktop/shell-path.mjs`). A shell
that has not answered within five seconds is stopped, with whatever its profile started, and the
usual places are used; `logs/desktop.log` says so.

In desktop mode only, **My AI accounts** lists the agents it finds and whether they are signed in:
Codex, Claude Code, Grok Build (`grok agent stdio`), Gemini CLI, goose and opencode. They are
reached through the Agent Client Protocol (ACP). Each uses its own sign-in and model, and is
limited to Internal data, because what it is given goes to its vendor. None is used until an
administrator (on a personal installation, the person using it) turns one on with **Use it**.

## Data and logs

| What | Where (Mac) |
|---|---|
| Database, Library files, models cache | `~/Library/Application Support/Sullam/data` |
| Server log | `~/Library/Application Support/Sullam/logs/server.log` |
| Start-up timeline, one line per launch | `~/Library/Application Support/Sullam/logs/startup.log` |
| Window log (crashes, a page not answering, other processes stopping) | `~/Library/Application Support/Sullam/logs/desktop.log` |
| Crash reports (kept 30 days, never uploaded; the folder is readable by this account only) | `~/Library/Application Support/Sullam/Crashpad` |
| Sullam's own key (0600; `secret.bin` in the keychain up to 0.9.1) | `~/Library/Application Support/Sullam/secret.key` |
| Optional settings file | `~/Library/Application Support/Sullam/sullam.config.yaml` |

**Trial profiles.** `SULLAM_USER_DATA=/some/folder npm run desktop` keeps everything in that
folder instead. A trial profile does not register `sullam://` links and uses a stand-in keychain, so
it never interferes with the real installation. It also runs out of sight: no Dock icon, no window
on the screen, no menu-bar icon and no keyboard shortcut (it is reached through its port);
`SULLAM_TRIAL_SHOW=1` shows them. A packed build takes a trial
profile only when it was packed for trying (`SULLAM_PACK_TRIAL=1 npm run desktop:pack`); an
ordinary packed build refuses to start with `SULLAM_USER_DATA` set, so a trial never lands on the
real profile and no other program can start the installed app on a profile of its own.

**Starting.** The server tells the app when it listens, over the private channel the app started
it with (`server/index.ts`), and the window goes to Sullam at that word; the app no longer asks
`/api/health` every 250 ms (it asks once a second only in case the word is lost). A server that
has not answered within 90 seconds of starting is reported as failed.

**Start-up timeline.** Each launch adds one line to `logs/startup.log`: the moment each step was
reached, in milliseconds from the start of the app's process (`main`, `ready`, `window`, `welcome`,
`path`, `secret`, `fork`, `listening`, `page`, `content`), how the login shell answered, and the
server's own steps (`register`, `migrate`, `seed`, `start`, `ready`, `mount`, in milliseconds each).
`content` is the page showing Sullam (sign-in, setup or home). The file stays under 256 KB and is
never sent anywhere. `scripts/trial/measure-startup.mjs` prints the line under each run and the
median of each step at the end.

**Crash reports.** Electron's crash reporter writes a report when a part of the app crashes (the
window's page, the server, a helper), into the profile's `Crashpad` folder. Uploading is off: the
reports are there for you to attach to a support request yourself, and are deleted after 30 days.
They hold part of the crashed process's memory, so treat them like the data folder.

**Quitting.** The app asks the server to stop (`SIGTERM`) and forces it after 3 seconds.

## Packaging details

- Packager: `@electron/packager`, bundle id `app.sullam.desktop`, URL scheme `sullam`.
- Left out: other platforms' `onnxruntime` binaries and the packages Vite already bundled into
  `dist/web` (the server never loads them).
- Signing: `codesign --force --deep --sign -` (ad hoc), or with a certificate when one is there (below).
  An ad hoc build prints a warning: macOS forgets every permission (the microphone among them) at
  each new build until the certificate below is made.
- Info.plist: the microphone sentence, and `NSAppleEventsUsageDescription` (without it macOS
  refuses requests to other apps, such as Apple Calendar, without asking).
- Output: `release/Sullam-darwin-arm64/Sullam.app`.

### Why macOS asked for the password after each new build (gone from 0.9.2)

Up to 0.9.1 Sullam kept its own key in the keychain (Electron's `safeStorage`, "Sullam Safe Storage"),
and macOS asked for the Mac's password whenever a new build first read it. macOS's log
(`log show --predicate 'subsystem == "com.apple.securityd" AND category == "kcacl"'`, read-only) shows
what happened on 30 Nov, 1 Dec and 2 Dec: every start of a new build raised **two** password windows,
one after the other, and every answer was recorded as `allow`. That is the default button, which
Return presses, and it lasts only while that build runs. Nobody chose **Always Allow**, so whether it
would have lasted from one self-signed build to the next was never seen. Meanwhile `safeStorage`'s
synchronous read held the app's main thread, so an unseen password window looked like a start that
hung forever (0.9.0 waited 2 h 19 min on 1 Dec).

From 0.9.2 the key is a file only this Mac account can read (`secret.key`, 0600, in the app's profile
folder), as the data folder's own key always was (`desktop/secret.mjs`). The first start of 0.9.2
reads the keychain one last time, writes the file, checks that it reads back the same and only then
removes `secret.bin`; refusing leaves everything as it was. Every later start reads no keychain at all.
The cost: any program running as you can read that file, as it can read the data folder. The
keychain stopped other programs, but only at the price of these questions. `"keychain": true` in
`desktop.json` puts the key back in the keychain (moved in, the file removed); whenever the keychain
is read, it is read without holding the app, and after 1.5 s the window says that macOS is asking
and the Dock icon bounces.

Other `git-credential-osxkeychain` windows seen in the same log ("… wants to use your confidential
information stored in github.com") are git's, not Sullam's: a tool fetching from GitHub in the
background, one window after another, each waiting for an answer. **Always Allow** in that window
stops them until Homebrew updates git.

### Signing with a lasting certificate

A certificate keeps macOS's privacy answers (microphone, Calendar, folders, the screen) from build to
build, because every build signed with it has the same identity. It does not need to come from Apple
for use on your own Mac:

1. Open **Keychain Access** → menu **Keychain Access → Certificate Assistant → Create a Certificate…**
2. Name: `Sullam Local Signing`. Identity Type: **Self-Signed Root**. Certificate Type: **Code Signing**.
   Create, then Done.
3. Build as usual (`npm run desktop:pack`). The packer finds the certificate by that name and prints
   `signed as "Sullam Local Signing"`. Another name: `SULLAM_SIGN_IDENTITY="…"`; `-` forces ad hoc.

The first build after that asks `codesign` to use the new key once (choose **Always Allow**). From
then on the microphone, Calendar, Reminders, Contacts, Notes, Mail, folders, Automation and screen
answers last from build to build (seen from 0.8.0 to 0.9.1).

If `security find-identity -p codesigning` does not list it, Keychain Access put it somewhere
codesign does not look (seen on macOS 15: the login keychain held no certificate at all). The same
certificate from Terminal, with the key handed only to `codesign`:

```bash
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 -subj "/CN=Sullam Local Signing" \
  -addext "basicConstraints=critical,CA:FALSE" -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" -keyout key.pem -out cert.pem
openssl pkcs12 -export -inkey key.pem -in cert.pem -name "Sullam Local Signing" -out id.p12 -passout pass:once
security import id.p12 -k ~/Library/Keychains/login.keychain-db -P once -T /usr/bin/codesign
rm key.pem id.p12
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -l "Sullam Local Signing" ~/Library/Keychains/login.keychain-db
```

The last line asks for the Mac's password; without it `codesign` fails with
`errSecInternalComponent` and shows no question. A self-signed certificate is listed as
`CSSMERR_TP_NOT_TRUSTED`, which does not matter for signing. Keep the certificate: a new one is a new
identity, and every macOS permission asks again. This certificate vouches for nothing to anyone else: other Macs still see
an unidentified developer, which is what item 1 under "Known limits" is about.

## Using apps on the screen

Settings → Tools and access → **Using apps on the screen** (while How freely Sullam acts on this Mac
is not Off). **Allow** shows macOS's own question for Accessibility; switch Sullam on in System
Settings → Privacy & Security → Accessibility. **Allow pictures** asks for Screen Recording, which
Sullam needs only to take a picture of one window. In a chat started in the Sullam window, the first
look at an app asks you; a panel at the top of the screen says which app Sullam is using, and Esc or
Stop ends it. The rules (never, look only, no typing, each step asks) are in `server/screen/rules.ts`.

While Sullam uses an app, the display is kept awake (a `prevent-display-sleep` power assertion,
shown by `pmset -g assertions` as `NoDisplaySleepAssertion` for Sullam). Sullam's own clicks and
keys do not count as you being there, so otherwise the display would dim, sleep and lock the Mac
part-way through, and a locked screen ends the work. Locking the screen yourself still stops it.

**Your own Safari and Chrome (stage 16).** Settings → Tools and access → "Your own browser": Look only
(the default), Ask each step, or Free on sites you allow; raised at the Mac only. The helper reads the
page's address (`AXURL` on the page's `AXWebArea`) and marks each item as page or browser bar, with its
frame's address and a link's address. At Free the first step on a site asks once for the task; risky steps
(pay, send, sign in, delete, grant, merge…), unlabelled buttons, links to other sites, Return and text
Sullam composed always ask; the bars, menus, most keys, password, card and code fields, frames from other
sites, and pages that are not web sites, local, banking, payment or account pages are refused
(`server/screen/web.ts`). Each step carries the page and frame addresses it was weighed on, and the helper
refuses with `page_changed` when they differ right before acting. Chrome is asked for its page tree
(`AXEnhancedUserInterface`) only when the page comes back empty, and handed it back when the session ends
(`screen.release`). Steps on the screen are approved at the Mac only.

**Sullam's browser reads pages apart from their scripts.** Its reading and its steps run in an
isolated world on the page (as browser extensions do), not in the page's own JavaScript: the same
document, none of the page's code. A page that rewrites `innerText`, `querySelectorAll` or
`getBoundingClientRect` for its own scripts can neither feed Sullam a false reading nor tell that it
is being read (`server/browser/page.ts`; `scripts/browser-check.mts` tries such a page in a real
browser when `SULLAM_BROWSER_PATH` is set).

## Known limits and release hardening

The prototype is fine for demos and pilots on managed computers. Before a public release:

1. **Developer ID signing, hardened runtime and notarisation.** Today the app is signed ad hoc,
   so macOS warns on first open and cannot vouch for it.
2. **Electron fuses: done in stage 14 (0.9.1).** The packed app has `RunAsNode`,
   `EnableNodeOptionsEnvironmentVariable` and `EnableNodeCliInspectArguments` switched off, so no other
   program can start the signed binary as plain Node, with Node options or under a debugger and borrow
   what macOS allowed Sullam (the microphone, Calendar, files, and soon the screen). How:
   - the server runs as an Electron `utilityProcess` (`desktop/main.mjs`), talking over its parent port
   - the local model and voice helpers are utility processes too, started by the app from a fixed list,
     each with a message port to the server (`server/parent.ts`)
   - `run_code`'s JavaScript and the sample local agent use the Mac's own Node (Homebrew or an
     installer) when there is one; without it, `run_code` offers Python only
   - `desktop/pack.mjs` flips the fuses before signing and stops if one is still on; read them with
     `npx @electron/fuses read --app release/Sullam-darwin-arm64/Sullam.app`
   - an installed build refuses to start with `--remote-debugging-port`, `--remote-debugging-pipe` or
     `SULLAM_USER_DATA`: those are honoured only by a trial build (`SULLAM_PACK_TRIAL=1`), which is
     never installed

   Still open: a copy of the app with its files edited after signing (item 3).
3. **ASAR packaging with integrity checks**, so the app's files cannot be edited after signing.
4. **Size.** About 630 MB (it was about 880 MB). Downloading the speech model on first use instead
   of shipping it would bring the app to about 380 MB; `SULLAM_SHIP_MODELS=none` builds that today.
5. **Automatic updates** are not wired up yet.
6. **Gemini CLI** is detected only if it is installed; it was not installed on the test computer,
   so that path is untested.
7. **"Continue with ChatGPT"** follows OpenAI's preview rules for locally hosted apps. The tool
   format for plan-backed calls has not been checked against a real sign-in, and a commercial
   release may need an OpenAI client id (`oaiapp_…`).
