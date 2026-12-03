# Sullam

**Your own assistant. It lives on your computer, uses the AI you already have, and asks before it
acts.** For a business: the same assistant, taught your business.

Sullam runs where you choose: on your own computer, on your organisation's servers, in its cloud
account, or on an air-gapped network. There is no central service and no public sign-up. Each
installation chooses its own models, sign-in, workflows and branding.

It is the same product at three sizes:

1. **For one person.** A private assistant on your own computer. You ask for anything in plain
   language, attach files, build skills, schedule work, and it remembers what you tell it to. No
   organisation, no systems and no set-up beyond connecting a model. It comes with eight skills
   and three workflow templates, and it asks first: in **Settings → Permissions** you let it do
   more, one kind of action at a time (change files, run code, search the web, use a connector).
2. **For a team or organisation.** The same assistant, plus people, shared documents, connected
   systems and workflows. Recurring work lives on a **desk**, and each task on a desk climbs a
   **ladder** (Watch → Suggest → Draft → Act) only when its track record passes the gates the owner
   set. Anything that leaves the organisation waits for a named person.
3. **As the foundation of an AI-native system.** A business that is rebuilding a system uses Sullam
   for the parts every such system needs (models, agent harness, tools and MCP, memory, approvals,
   sign-in, audit) and writes only its own data, rules and screens on top, as a pack.

Nothing in the core belongs to one industry. What makes an installation specific is added to it:

| Added | What it gives |
|---|---|
| A model | Full answers. An AI plan you already pay for, an API key, or a model on your own server. |
| Documents (the Library) | Answers that quote your own files, with sources. |
| Connected systems | Sullam reads and prepares changes in systems you already run, from their API description. Every operation is also an MCP tool for other AI tools. |
| Workflows and desks | Recurring work that runs by itself, within the trust it has earned. |
| Memory | What Sullam has learned about each person and the organisation, reviewable and removable. |
| A pack | A whole business domain (records, rules, letters, screens) with no change to the core. |

An organisation has two ways in. It can **keep its existing system** and connect it (the API
becomes tools, and a one-line script puts Sullam inside the system's own pages). Or it can **build
the new system on Sullam**. Both end in the same place: the organisation's work running as agent
workflows on its own data and its own memory.

Sullam runs in a browser or as a **desktop app** for Mac. The desktop app either opens the Sullam
an IT team installed or runs a private Sullam on the person's own computer. The private copy can
also use personal AI accounts already signed in on that computer; client-facing screens never
mention them (see `docs/MODELS_ADMIN.md`).

When a person corrects the agent, Sullam turns the correction into a **lesson**. The lesson is
tested against past cases, approved by two people and tried on a small sample before it goes live.
Every step is written to a tamper-evident **ledger**. Sullam is also proactive: it watches what it
was asked to watch, prepares what it is allowed to prepare, and tells each person what it noticed.
How much initiative it takes is a setting: **Off**, **Suggest** or **Autonomous**.

Sullam works with whatever AI is already there: the big cloud models, any model server with its
own API, and other agents. It reads scanned documents and recordings on its own server, so a photo
or a voice note can be searched and cited like any other file.

**Sample data.** `packs/demo-municipal` shows a filled-in installation: a fictional municipality,
"Wadi Al Noor Municipality / بلدية وادي النور"; all names, records and documents in it are invented.
`packs/starter` is the empty starting point. A pack made for one organisation stays on the computer
that builds for it: every folder in `packs/` other than these two is git-ignored, so it never enters
this repository. With such a folder in place it starts like this, and `npm test` walks it too
(`npm run test:core` runs every check that needs no such pack):

```bash
SULLAM_PACK_DIR=packs/<pack> SULLAM_DATA_DIR=./data-<pack> PORT=4320 npm start
```

## Quick start

Requirements: Node.js 22.5 or later (Node 24 recommended). No database server is needed, because
Sullam uses the SQLite database built into Node.

```bash
npm install
npm run serve          # builds the web app, then starts on http://127.0.0.1:4310
```

Open http://127.0.0.1:4310. A new installation starts empty (the `packs/starter` pack) and asks one
question first, "Who is it for?":

- **Just for me**: your name, then connect a model. About a minute. Sullam opens as a personal
  assistant: Home (what needs you, today and what happened while you were away), the Agent (with
  everything that runs by itself, goals and workflows in one list), Library, Skills and Memory, and no
  organisation screens. Settings can turn it into a team installation later, without losing anything.
- **For my team or organisation**: name it and create the first administrator. That person then
  connects a model and adds people, documents, systems and workflows.
- **Look around with sample data**: loads the municipal demonstration with sample people, records
  and documents. Nothing in it is real, and an administrator can start fresh later.

To open the demonstration directly, start with `SULLAM_PACK_DIR=packs/demo-municipal`. A data folder
keeps the pack it was first started with. The built-in **Sullam Demo** model works offline, so the
whole demonstration runs without any API key. Its sample people are:

| Persona | Role |
|---|---|
| Aisha | Administrator |
| Khalid | Section head, owner of the Licensing desk |
| Noura | Licensing officer (works in Arabic) |
| Sara | Owner of the Citizen Inquiries desk |
| Yousef | Owner of the Investment desk |
| Omar | Auditor (read-only ledger access) |

For development, `npm run dev` runs the API with auto-reload alongside the Vite dev server.

### Desktop app

```bash
npm run build && npm run desktop     # opens the Sullam window (development run)
npm run desktop:pack                 # writes release/Sullam-darwin-arm64/Sullam.app
# A client edition: its own name, profile and data, and only that client's pack inside.
npm run build && SULLAM_SHIP_PACKS=<pack> SULLAM_APP_NAME="Sullam <Client>" node desktop/pack.mjs
```

The first launch asks where Sullam should run: **On this computer** (a private server with its
data in the app's folder) or **My organisation's server** (an https address). Packaging downloads
Electron once; offline, set `SULLAM_ELECTRON_ZIP_DIR` to a folder that already holds the Electron
zip. The packaged app is not notarised yet, so the first time macOS blocks it: System Settings →
Privacy & Security → **Open Anyway**. See `docs/DESKTOP.md`.

### On your phone

Sullam keeps running on your Mac; your iPhone becomes a second screen onto it, wherever you are,
through Tailscale. Turn it on in Settings → **Phone**, scan the square with the phone, add Sullam to
the Home Screen and type the six-digit code the Mac shows. A paired phone can chat, dictate and
approve; only the Mac can widen what Sullam may do. See `docs/PHONE.md`.

### Install on another Mac

Every release on GitHub carries the Mac app for Apple silicon. On the other Mac, open the repository's
**Releases**, download `Sullam-<version>-mac-arm64.zip` from the newest one, unzip it and move
Sullam.app to Applications. To publish it with a release:

```bash
npm run desktop:pack      # build the app for this version
npm run release:upload    # after the GitHub release exists: zip it and attach it
```

`release:upload` refuses a client edition, so only the personal edition is ever uploaded.

## A ten-minute demo with the sample municipality

This walk-through uses the optional municipal sample (`SULLAM_PACK_DIR=packs/demo-municipal`). It
shows a filled-in team installation; none of it is needed to use Sullam, and a personal or empty
installation shows the same Home, Memory, Skills and Library without it (one person finds workflows
on the Agent page).

1. **Noura → Home.** Before anyone asks, the "Sullam noticed" briefing is waiting. Sullam drafted
   the missing-site-plan letter for TL-2026-0425 and the expired-certificate letter for
   TL-2026-0415 by itself, in English and Arabic, and is holding both unsent. It asks before
   sending the final reminder for TL-2026-0389, and mentions the lease ending on TL-2026-0413 for
   information only. The heartbeat line says how much it looked at and what it kept quiet about,
   with reasons (TL-2026-0426 is an amendment that does not change the premises, so Policy 3.4
   needs no site plan). Press **Edit** on the 0415 letter, add a sentence and approve the edited
   letter: exactly that text goes to the outbox, and the record and Ledger say who changed it.
   Click a rule link ("Trade Licence Policy v3.0, Section 7.2"): the whole policy opens beside the
   briefing at that section, highlighted. Click the Sullam orb on the left
   rail to open its panel: what it is working on today, its next rounds, what it may do, and what it has
   learnt.
2. **Khalid → Home → the chat box.** Type "/" for skills ("/policy fee waivers for seniors"),
   "@" to mention a record, document, desk or colleague, and "+" for files and photos, the
   Library, skills, the desk, and (under More) a link, a screenshot, a desk task or a workflow.
   The picker on the right chooses the model, then that model's own thinking levels (for example
   Claude's effort levels or GPT's reasoning levels). Ask or Work sets whether Sullam only answers
   or may also prepare changes for approval. In the conversation, "⋯" renames, pins, copies,
   archives or turns it into a workflow. ⌘\ folds the sidebar away.
3. **Aisha → Admin → Proactivity.** Choose Off, Suggest or Autonomous; the installation's ceiling
   is shown and cannot be exceeded. Each watch shows its mode, autonomy and last round, and can be
   dry-run. Khalid waved away the renewal-spike alert three times, so Sullam suggests raising its
   threshold from 1.5× to 2×; Aisha applies it with one click. The cap ("sending always needs a
   person") cannot be raised from the screen. Switching to Off asks for confirmation; Home then
   shows "Proactive help is off" with a Turn on button.
4. **Khalid → Desks → Licensing.** Run "Renewal decisions". Watch the live job panel: it shows the
   steps, the sources it reads and the agent's progress. Fourteen renewals arrive in Reviews.
5. **Reviews.** Accept the routine ones in bulk. TL-2026-0408 stays open because it needs a
   section-head decision.
6. **Train.** Lesson L-1 ("seniors' fee waivers must cite Section 4.2") came from an officer's
   edit. Test it against past cases, approve it (Khalid, then Aisha), then run the canary. It
   goes live.
7. **Ladder.** The task now meets its gates. Khalid moves it from Suggest to Draft with one click.
   Trying to move it to Act is refused: "Client policy: no autonomous sends in 2026".
8. **Noura, in Arabic.** Ask in chat: "Draft a decision for TL-2026-0411". Then say "send it". Sullam
   asks which language to use, then asks Khalid to approve the send.
9. **Khalid approves** from Home or Activity. The letter goes to the outbox.
10. **Workflows and sign-offs.** Khalid's Needs you also holds two fee-waiver sign-offs, each with
    "Due in…". On TL-2026-0412 the card shows the reason, fee, age and kind, a time bar that turns
    amber then red, and Approve or Decline (declining needs a reason). Approving adds the note and
    tells Noura. TL-2026-0410 is over AED 5,000, so after Khalid it moves to Mariam, the Director.
    In **Workflows → New**, the example "Fee waiver → sign-off → escalate" turns one sentence into
    the same workflow. A sign-off that runs late goes to the escalation contact; it is never
    approved by the clock, and "Skip the wait" cannot pass it.
11. **Attachments.** In a new chat, press **+** (or drag a file onto the window, or paste a
   screenshot) and add a spreadsheet, a site-visit note and a link. Ask a question: the answer
   cites the exact row or paragraph, and "Open the exact place" jumps there. Keep a useful file
   with **Add to the Library**.
12. **Scans and recordings.** Noura asks about TL-2026-0416. The answer cites the scanned site
    inspection notice and the inspector's voice note. Both were read on this server (text
    recognition for the scan, speech-to-text for the recording) and are marked "machine-read",
    with the engine and how sure it was. The voice note opens with a player and a timed transcript.
    In **Admin → Reading files**, Aisha picks the engines and uses **Try a file** on any scan or
    recording.
13. **Other AI and other agents.** In **Admin → Models → Connect a model**, choose **Any HTTP model
    API** and the "In-house gateway" example: the request body is a template, so a model server
    with its own format works without code. In **Admin → Outside agents**, the sample "Letter
    checker" runs on this server. On the Licensing desk, Noura asks "Draft a decision for
    TL-2026-0416 and ask the letter checker to check it": Sullam drafts, hands the letter over, and
    when the checker asks to save its report, Noura is asked first.
14. **Omar → Ledger.** Every step above is there, with who did it and why, and the chain verifies.
15. **In the desktop app (team only, not part of a client demo).** Open Sullam.app and choose **On
    this computer**. Press ⌘, for **My AI accounts**: "Continue with ChatGPT" sits next to Claude, Grok and Gemini, and the tools
    already signed in on this Mac (Codex, Claude Code, Grok Build) appear with a **Use it**
    button. ⌘1 to ⌘7 move between sections, and the Dock badge shows what needs you.

## Connecting real models

Model connections are managed in **Admin → Models**. People see friendly model names such as
"Auto" or "Fast", and each name points at one model on one connection, with an optional fallback.
Every connection has a data-residency label and a highest data class it may receive, and Sullam
refuses to send anything above that class.

Supported connection types:

- Anthropic (Claude), OpenAI (GPT), xAI (Grok), Google Gemini and Vertex AI
- Azure OpenAI (deployment name plus an API key or an Entra ID token)
- Amazon Bedrock, through its OpenAI-compatible endpoint
- Any OpenAI-compatible server: Ollama, vLLM, LM Studio, OpenRouter or an internal gateway
- Any Anthropic-compatible endpoint
- **Any HTTP model API**: a model server with its own request format (an in-house gateway, Hugging
  Face TGI, Ollama's native API and so on). The admin writes the request body as a JSON template
  with placeholders such as `{{messages}}`, `{{last_user}}` and `{{model}}`, and says where the
  answer is in the reply. Plain JSON, server-sent events and line-by-line streams all work. Tools
  are described in the instructions and read back from the text, so even a model without tool
  support can search the Library.
- Speech-to-text models (the "Speech to text" purpose): vLLM, Speaches, OpenAI or Azure
- The built-in offline demo model

Quick option: set keys in the environment before the first start, and they become admin-managed
connections automatically:

```bash
ANTHROPIC_API_KEY=... OPENAI_API_KEY=... XAI_API_KEY=... GEMINI_API_KEY=... npm start
# optional: ANTHROPIC_MODEL, OPENAI_MODEL, XAI_MODEL, GEMINI_MODEL
```

**Personal accounts.** People can also add their own API key in **Admin → My AI accounts**.
Personal connections are limited to Internal data. They must use an https address on the public
internet: addresses inside the organisation's network are for IT only, and cloud metadata
addresses are never called by anyone. IT can allow named hosts with `SULLAM_PERSONAL_HOSTS`.

**Personal AI subscriptions (desktop app).** Providers let a person's own plan be used only by an
app on that person's own computer, so these options appear in the desktop app's **My AI
accounts**, which opens with one card per provider:

- **ChatGPT:** "Continue with ChatGPT" signs in with OpenAI in the system browser and uses the
  person's plan, following OpenAI's rules for locally hosted apps.
- **Claude, Grok and Gemini:** these providers do not let other apps sign in with a plan. Sullam
  instead works through the provider's own tool already signed in on the computer (Claude Code,
  Grok Build, Gemini CLI, and Codex for ChatGPT too), or takes an API key. Claude Pro and Max plans
  are not allowed in other apps; a Console sign-in or API key is.

Plan-backed connections are personal: limited to Internal data and never picked by automatic
routing. On a shared server there is still no subscription login; organisations connect through
API keys or their enterprise agreements. See `docs/DESKTOP.md` and `docs/RESEARCH_NOTES.md`.

**UAE data residency.** The in-country options are Azure OpenAI in UAE North, OpenAI's UAE
endpoint (needs sales approval) and models hosted on the client's own servers. Claude through AWS
Bedrock in the UAE region is processed outside the UAE.

## Sign-in (SSO)

The sign-in screen is a single card. People sign in with their work email and password, or with
the organisation's single sign-on button when one is configured. An administrator adds people in
**Admin → People** with a temporary password; each person chooses their own at first sign-in.
Passwords are stored as salted scrypt hashes, and repeated wrong tries are slowed down.

`SULLAM_AUTH_MODE` controls how people sign in:

- `auto` (the default): email and password, plus single sign-on when configured. The sample-person
  chooser appears only for a demonstration pack opened on this computer or in the desktop app.
- `password`: email and password only
- `oidc`: the organisation's single sign-on only
- `demo`: sample-person chooser with no password. For showing the product, never for real data.
- `both`: single sign-on plus the sample-person chooser

First run on a server that other computers can reach asks for a setup code. It is printed in the
server log at start, or set it yourself with `SULLAM_SETUP_CODE`.

Any OpenID Connect provider works: Entra ID, Okta, Keycloak, or a UAE PASS gateway. Add it in
**Admin → Sign-in**. Group claims map to Sullam roles.

## Install with Docker

```bash
docker compose up -d                      # Sullam with the offline demo model
docker compose --profile local-llm up -d  # adds Ollama; connect it at http://ollama:11434/v1
```

Data is kept in the `sullam-data` volume. Optional search models are mounted read-only from
`./models`.

## Air-gapped installs

1. On a connected machine, run `npm run models:fetch` to download the optional search models into
   `models/`. It honours `HF_TOKEN`, `HF_ENDPOINT` (for a mirror) and `SULLAM_MODELS_DIR`.
2. Copy the folder, together with `node_modules` or the Docker image, into the closed network.
3. Set `SULLAM_EGRESS=local-only`. Sullam then only calls loopback and private addresses. You can
   add exceptions with `SULLAM_EGRESS_ALLOW=llm.gateway.internal`.

Without the models folder, search uses a built-in keyword-and-hash method and still works.

## Configuration

Copy `sullam.config.example.yaml` to `sullam.config.yaml`, or point `SULLAM_CONFIG` at another
path. Every value can also be set with an environment variable:

| Variable | Default | Meaning |
|---|---|---|
| `SULLAM_TENANT_ID`, `SULLAM_TENANT_NAME` | `wadi-al-noor` | Organisation identity |
| `SULLAM_HOST` | `127.0.0.1` | Use `0.0.0.0` inside a container |
| `SULLAM_PORT` or `PORT` | `4310` | Listening port |
| `SULLAM_PUBLIC_URL` | | Public address for SSO callbacks, MCP and A2A cards |
| `SULLAM_DATA_DIR` | `data` | Database, uploads and the secrets key. Back this folder up. |
| `SULLAM_PACK_DIR` | `packs/starter` | The organisation's pack (`packs/demo-municipal` is the demonstration) |
| `SULLAM_MODELS_DIR` | `models` | Optional local search models |
| `SULLAM_EMBED_MODEL` | | Pins one text embedding model |
| `SULLAM_AUTH_MODE` | `auto` | `auto`, `password`, `oidc`, `demo` or `both` |
| `SULLAM_PLAN_SIGNIN` | on in the desktop app | `1` lets each person use their own Claude, ChatGPT or Grok plan through that vendor's tool on this computer |
| `SULLAM_SETUP_CODE` | generated | Code asked for on first run when the server is reachable from other computers |
| `SULLAM_MCP_LOCAL` | on in the desktop app | `1` allows connectors that run a command on this computer; `0` switches them off |
| `SULLAM_MCP_IDLE_S` | `600` | Seconds a connector on this computer may sit unused before it is stopped |
| `SULLAM_MAX_UPLOAD_MB` | `200` | Largest file upload accepted |
| `SULLAM_EGRESS` | `open` | `open` or `local-only` |
| `SULLAM_SECRET` | generated | Key that encrypts stored API keys and client secrets |
| `SULLAM_PROACTIVITY` | `autonomous` | Most initiative allowed: `off`, `suggest` or `autonomous` |
| `SULLAM_PROACTIVITY_CAP` | `draft` | Highest rung Sullam may reach on its own: `suggest` or `draft` |
| `SULLAM_SELF_IMPROVE` | `true` | Whether Sullam may propose lessons and tuning at all |
| `SULLAM_LINK_ALLOW` | | Internal hosts pasted links may open, e.g. `intranet.example,*.wiki.example` |
| `SULLAM_EMBED_ORIGINS` | | Sites allowed to show Sullam in a panel inside their own pages, e.g. `https://leasing.example.com` |
| `SULLAM_EGRESS_ALLOW` | | Hosts allowed even with `local-only` egress (also the only way to allow a metadata address) |
| `SULLAM_PERSONAL_HOSTS` | | Hosts personal model accounts may use even though they are not public https addresses |
| `SULLAM_TOKEN_SAVER` | `true` | Trim what the agent resends each turn and let vendors cache the stable start of each request |
| `SULLAM_MAX_JOBS_PER_PERSON` | `3` | Jobs one person can have working at once (`0` = no limit). Workflows and jobs waiting for an answer do not count |
| `SULLAM_MAX_MODEL_CALLS` | `8` | Model requests running at once across everyone (`0` = no limit); the rest wait in line |
| `SULLAM_MAX_TURNS` | `8` | Model turns one job may take before it must answer (2 to 40) |
| `SULLAM_WAIT_DAYS` | `14` | A job waiting for a person's answer is stopped after this many days (`0` = never) |
| `SULLAM_LOCAL_AGENTS` | `true` | Whether local agents declared under `agents.local` may run at all |
| `SULLAM_OCR`, `SULLAM_SPEECH` | | Set to `off` to switch text recognition or speech-to-text off regardless of Admin |
| `SULLAM_SPEECH_MODEL` | | Pins one Whisper folder, e.g. `onnx-community/whisper-small` |
| `SULLAM_FFMPEG` | `ffmpeg` | Path to ffmpeg, which built-in speech-to-text uses to read recordings other than WAV |
| `SULLAM_VOICE_LIVE_BASE` | the provider's address | For tests only: where a realtime call connects (`scripts/trial/fake-live.mjs` is a stand-in that runs on this computer) |

## How it is customised: packs and apps

A **pack** turns the generic product into one organisation's product. It is also how a new
AI-native system is built on Sullam: the pack holds the system's own data, rules and screens, and
the core supplies models, the agent, tools and MCP, memory, approvals, sign-in and the Ledger. It
holds:

- modules (records and their fields, statuses and actions)
- desks and their tasks, ladder gates and rules
- library documents
- workflows
- test cases and history
- names in English and Arabic

See `docs/PACK_FORMAT.md`. `node scripts/lint-pack.mts packs/<pack>` checks a pack before it is
installed: every file parses, every reference resolves, and every label has English and Arabic.

**Apps** (modules) are added from **Apps** in the product. For example, the CRM app is not
installed at first, so the Investment desk starts empty until Aisha installs it. Each record type
an app brings automatically gives the agent tools to search, read and update those records under
the same permissions as a person.

**Workflows** run on a schedule or when a record changes, with the same approvals and ledger.
A department builds one in the step editor or describes it in a sentence, in English or Arabic.
Steps include checks, field changes, notes, letters, waits, reminders, agent work, webhooks and
**sign-offs**: one approver, everyone, or one after another, with a deadline and an escalation
contact. Any step can run "only when" a condition holds (for example, over AED 5,000). Running
cases stay on the version they started with.

## The agent (always on)

**Agent** sits in the sidebar of a personal workspace, with a dot that says what it is doing:
working, needs you, or idle. It works without being asked, inside the person's own permissions.

- **Goals.** A standing instruction with a schedule (by hand, every few hours, daily, weekdays,
  weekly) or a watch: a shared folder, or a read-only connector tool such as an inbox or a
  calendar. A watch starts work only when something is new, and the work gets only the new items.
  Starters: a morning brief, new mail, new files in a folder.
- **Router, workers, watchdog.** Every start (schedule, watch, phone, "Run now", a task handed
  over from the box) becomes a ticket with a frozen brief. At most two run at once per person, each
  in its own background task. Every minute the watchdog stops work that runs over its time, makes no
  progress for 12 minutes or repeats the same step, and starts work cut off by a restart once more.
- **Needs you.** Approvals, questions and failures from the agent and from handed-over tasks, in one
  list at the top of the Agent page, answered there.
- **Reach on the phone.** The person makes their own Telegram bot, pastes its token and sends the
  pairing code. Reports arrive there; approvals come with Approve and Decline buttons; a message to
  the bot is answered and kept in a "Telegram" chat; `/status`, `/pause` and `/resume` work.
  Sending anything outside still asks, wherever the answer comes from.

## Proactive Sullam

Each desk can have **watches** (`watch/<desk>.yaml` in the pack): deadlines about to lapse,
applications missing a document, sign-offs waiting too long, unusual volume and similar. A watch
either tells people (`notify`), prepares an action and asks (`ask`), or does it up to its ladder
rung and reports (`do`).

- **Morning briefing.** Every weekday at 07:30 each person gets "Needs your OK", "Done for you" and
  "For your information", plus a heartbeat line. Only high-severity findings may interrupt between
  briefings, never during quiet hours (20:00–07:00) and at most three times a day.
- **One-tap answers.** Approve, Always do this, Discuss, Not now and Never for this. Every answer
  goes to the ledger.
- **Guard.** Every step Sullam takes on its own passes the emergency stop, the master switch, the
  installation's cap, the watch's rung and mode, and any "Always do this" grant, in that order. In
  the demo the cap is Draft, so sending always waits for a person.
- **Editable letters.** Every letter Sullam drafts can be edited before it is approved: in the
  briefing, in a chat approval card and on the record. The recipient comes from the record and is
  locked; the subject and text (English and Arabic) can change. What the person approves is exactly
  what is queued. Save draft keeps the change for later, and Discard cancels the letter. Each edit is
  noted on the record and in the Ledger, and an edit to a desk's draft is kept as a signal the desk
  learns from.
- **Tuning.** When people keep dismissing an alert, Admin → Proactivity suggests a new threshold
  for an administrator to apply. Grants can be reviewed and revoked there too.
- **Initiative levels.** Off (answers only when asked), Suggest (every step it would take becomes
  an approval) or Autonomous (acts up to each watch's rung, then reports). `sullam.config.yaml`
  sets the ceiling; administrators choose within it and can switch proactivity off per desk.
- **What reaches me.** Each person picks Everything, Briefing only or Off from the Sullam panel.
  The choice is written to the ledger.
- **The Sullam panel.** The orb on the left rail shows whether Sullam is watching, working, waiting
  for someone, off or stopped. Its panel has Today (what it is doing and has done), Next (upcoming
  rounds), Access (what it may do on each desk and any "Always do this" grants) and Memory (lessons
  and threshold changes, proposed or adopted).
- **Self-improvement switch.** Learning from edits and answers (lessons and calmer thresholds) can
  be turned off by the installation or by an administrator. Lessons already adopted stay.

See `docs/PACK_FORMAT.md` for the watch format and `docs/RESEARCH_NOTES.md` for the research behind
it (Meta Muse, ChatGPT Pulse, OpenClaw heartbeats, Grok Automations, ambient agents).

## Memory

Sullam keeps a short list of notes about each person between conversations (Memory in the left
rail). It is small on purpose: one sentence per note, read at the start of every conversation.

- **Saved when asked.** "Remember that I prefer short answers" saves one note, with a link back to
  the conversation it came from. "What do you remember about me?" lists them and "forget …" removes
  one for good. Notes can also be added, edited, pinned and removed on the page.
- **About you.** A free-text brief the person writes. Sullam reads it first.
- **Memory review.** Sullam re-reads recent conversations next to what it already remembers and
  proposes changes: merge two notes that say the same thing, replace a note when something newer
  was said, add something said but never saved. Each change shows its reason and the person's own
  words. Nothing changes until the person ticks what to keep and applies it, and an applied review
  can be undone. A review runs when asked, or overnight (02:00 to 05:00) after a day with new
  conversations. Overnight is a per-person setting: **Ask me** (default), **Apply**, or **Off**.
- **Shared notes.** In a team installation an administrator keeps notes and a brief that every
  conversation reads ("We close the books on the 25th"). Personal notes are never visible to
  anyone else.
- **Limits.** Passwords, keys and card numbers are refused. The Ledger records that a note was
  saved, changed or removed, never what it says. Memory can be paused; paused memory is neither
  read nor written. With a connected model the review is written by that model and every proposed
  note must quote the conversation; offline, a built-in reviewer does the same job by comparison.

Memory is separate from **lessons**: a lesson changes how a desk decides and needs testing and two
approvals; a memory note is background about a person and is theirs alone to change.
`scripts/memory-check.mts` walks the whole path.

## Knowledge (the Library)

The Library takes PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), OpenDocument text, RTF,
web pages, emails (.eml), Markdown, plain text, CSV/TSV, JSON, meeting transcripts (.vtt, .srt) and
images (PNG, JPEG, WebP, GIF). Documents can also be imported from a web link (**Library → Add document →
From a link**); the page keeps a note of where it came from and a saved copy. Spreadsheets open
sheet by sheet, decks slide by slide, and emails show their sender, recipients and attachments.
Each document has a classification level, and search only returns what the person is cleared to
see. Search combines keywords with
meaning-based (vector) matching, and every answer cites the passage it came from. Clicking a
citation opens the **whole** source in a reading panel beside the conversation, scrolled to the
passage Sullam relied on and highlighted, with Contents, "Back to the cited section" and arrows to
step through the other sources. Records open with all their fields, and recordings at the cited
moment. Desk review sources and briefing rules open the same way. For images, the
optional SigLIP 2 model allows search by description. See `docs/KNOWLEDGE.md` for the model choices
and how to grow this into a vector database.

**Scans and recordings.** Files with no text of their own are read when they are added:

- **Text recognition (OCR).** Scanned PDFs, photos of documents and screenshots are read by
  Tesseract on this server (Arabic and English by default), or by a model that can see. In a
  mixed PDF only the pages without text are recognised. Low-confidence pages are flagged.
- **Speech-to-text.** Audio and video (MP3, M4A, WAV, OGG, WebM, MP4 and others) are transcribed by
  Whisper on this server, or by a speech model the organisation runs (vLLM, Speaches) or buys
  (OpenAI, Azure). The transcript keeps its timings, so a citation jumps to the moment.
- **Always marked.** Text read this way says "machine-read" wherever it is shown or cited, with the
  engine and its confidence. Confidential and Secret files are only ever read on this server or
  by a model cleared for them.
- **Settings.** Admin → Reading files picks the engines, languages and limits (pages per document,
  minutes per recording), and **Try a file** shows what an engine makes of a sample.

## The chat box, skills and sidebar

- **"/" skills.** A skill is a ready-made way of working: a short template plus instructions, such
  as `/policy`, `/brief`, `/decision` or `/minutes`. The starter pack brings eight for anyone:
  `/summarise`, `/reply`, `/translate`, `/meeting-notes`, `/explain`, `/compare`, `/research` and
  `/plan-week`. Typing "/" lists the skills the person may use;
  one message can use up to three. Packs install the organisation's skills, and people can write up
  to 40 of their own in **Skills**; only administrators can share one with everyone. A skill shapes
  the request and the instructions, never what the person is allowed to do.
- **"@" mentions.** A record adds its reference, a Library document is attached, a desk sends the
  job to that desk, and a colleague is named in the request.
- **"+" menu.** Files and photos (⌘U), the Library, skills and the desk; under **More**, a web
  link, a screenshot, a voice note, running a desk task now and making the request a workflow.
  Pasting or dropping a file attaches it.
- **Microphone.** Click it and talk: the words appear in the box as you speak, in English or
  Arabic. Click again or press Enter to finish, Esc to cancel. The speech model runs on this
  computer unless a connected speech model is chosen.
- **Talk.** The button beside the microphone starts a call: you talk, Sullam answers out loud, and
  anything that needs your documents, systems or an action runs as the same job a typed message
  would, with the same approvals. Nothing is approved by voice. With a realtime speech key
  (Settings → Models) the call uses that model's voice; without one it uses the dictation model and
  the computer's own voice. Settings → General → Voice call sets the name, the voice, and whether
  speaking over Sullam interrupts it.
- **Meetings.** "+" → Start a meeting (also in ⌘K, the menu bar and the tray). After you confirm
  that everyone was told they are being transcribed, Sullam listens to the microphone, and to this
  computer's sound if you share it for an online call, and writes the transcript as people speak.
  Ask about the meeting while it runs by typing beside the transcript, with one-click questions
  (summary so far, decisions, action items, start a document), or by saying "Sullam, …". When it
  ends Sullam writes a summary, decisions and action items with who and when. Everything is
  editable, a line of the transcript included, and the meeting stays a conversation you can keep
  asking in. Only the words are kept, never the sound. Computer sound uses the system's sharing
  picker: on Windows the whole computer's sound can be shared; on macOS it depends on what the
  picker offers.
- **Model and thinking.** The picker shows the names the administrator chose ("Auto" by default).
  The thinking control then offers the levels that model really has: effort levels for Claude,
  reasoning levels for GPT and Grok, thinking levels for Gemini, and none for models without
  them. Data classes still decide which models a job may use, whatever is picked.
- **Ask or Work.** Ask only answers. Work may prepare changes, which still wait for approval.
- **Conversations.** "⋯" renames (or double-click the title), pins, copies as text, opens the desk,
  turns the request into a workflow, or archives it. The work log under each answer shows the skill,
  the steps and the sources, and how long it took.
- **Work that finishes properly.** For work with a clear finish, the plan states it ("Done when").
  Before the answer is shown, a separate model call checks it against those points; a missing point
  goes back for one more round, and anything still missing is listed under "Not finished yet". Work
  that reaches the step limit offers **Continue**, which carries on with the same plan. Work cut off
  by a restart carries on when Sullam starts again: nothing is approved or done twice, and an action
  that may already have happened is asked about.
- **The web.** Sullam searches the web for news, prices and anything outside your own files, opens
  the best pages and cites them like any source. It searches with the model the chat runs on (an
  API's own search, or the signed-in AI app on this computer), then any other model that can, then a
  search key (Brave Search, Tavily or your own SearXNG server) under **Settings → Tools and access**.
  Only the search words and page addresses leave the computer, and never from a conversation that
  holds confidential material.
- **Your folders.** In the desktop app, share a folder (**+ → Share a folder…** or **Settings → Tools
  and access**) and Sullam lists, finds and reads the files in it: PDF, Word, Excel, slides, images,
  recordings and text, cited like any source. It saves, changes or moves files there only when you
  approve each change, after showing the text before and after, and keeps the earlier version. Key
  and password folders, system folders and Sullam's own data are never opened.
- **Files.** Ask for a Word document, an Excel workbook (with formulas), a web page, a drawing, or a
  Markdown, CSV or JSON file and Sullam makes it in the conversation. The file shows under the answer:
  **Open** previews it (a web page or drawing runs in a closed frame), **Save as…** keeps a copy, and
  in the desktop app Sullam can save it into a shared folder once you approve. It never replaces a
  file that is already there.
- **Working things out with code.** For totals, statistics, a chart or a cleaned-up table, Sullam
  writes a short Python or JavaScript program and runs it on your computer in a closed box: no
  internet, it sees only its own folder, and it stops after a minute unless it asks for longer. It
  shows you the program first; **Always allow** stops the asking, and Settings → Tools and access
  turns that back. What the program writes comes back as files under the answer.
- **Connectors on this computer.** In the desktop app, **Settings → Connections → Add** takes a
  connector that runs on your computer (an MCP server started by a command such as `npx -y <package>`)
  or one on the web. Paste the JSON block from its instructions, or type the command and its
  variables. Sullam starts it with only what a program needs and its own variables (none of Sullam's
  keys), lists its tools with a risk level, asks before any tool that is not marked as only reading,
  and stops it after 10 minutes unused.
- **Long conversations and old chats.** A long conversation is summarised as it grows, so early
  facts stay known without resending everything. ⌘K finds a conversation by the words in it, and
  Sullam can search your earlier chats itself and link to them.
- **Sidebar.** ⌘\ or the panel button folds the conversation list away; the icon rail stays.
  Menus open downwards on Home and upwards in a conversation, and stop at the window edge.

## Attachments in conversations

The **+** button in every chat box adds files, a photo from the camera (on a phone), a web link,
pasted text or documents already in the Library. Files can also be dropped anywhere on the window,
and screenshots pasted straight in. A long paste becomes a "Pasted text" attachment instead of
filling the box.

- **What happens.** Each attachment is read once, split into parts (pages, sections, sheets and
  row ranges, slides) and shown as a card with its size and what was found. The answer cites the
  part it used, and the preview sheet opens at that place. Later messages in the same conversation
  can look back into earlier attachments.
- **Limits.** 25 MB per file, 15 MB per link, 10 attachments per message, 200,000 pasted
  characters. Very long files are read selectively: the opening, the parts that match the
  question, and an even spread.
- **Images.** A model that can see (Claude, GPT, Gemini, Grok, or a vision model on the client's
  own servers) looks at photos directly. The offline demo model says that it cannot.
- **Links.** Sullam fetches the page or file itself. Addresses inside the organisation's network
  (this machine, private ranges, cloud metadata) are refused unless an administrator lists the host
  in `SULLAM_LINK_ALLOW`. Every redirect is checked again, and fetches have size and time limits.
- **Privacy.** Only the person who added an attachment can open it. Each attachment carries a
  classification (people cannot mark above their own clearance), and a confidential attachment
  moves the whole job to the models allowed for confidential data. Adding, reclassifying and
  filing attachments are written to the ledger, and the proof pack lists what was attached.
- **Keeping it.** **Add to the Library** files an attachment as a document, for the person only or
  for everyone, in the file's own language.

## Connecting a system you already run

Sullam works in the systems an organisation already has, so nothing is rebuilt or migrated. This
is the first of the two ways in; the second, building a new system on Sullam as a pack, is in
"How it is customised".

1. **Connect** (Admin → Connected systems → Connect a system). Give the address of the system's API
   description (OpenAPI 3 or Swagger 2, as a link or pasted text). Sullam lists the operations it
   found, sorted into "can read" and "can prepare changes" by HTTP method, and the administrator
   switches on only the ones Sullam may use. The key is stored encrypted on this server and is never
   shown to a model.
2. **Ask.** People ask in plain words and Sullam answers from the live system, with each call in
   the Ledger under the person's name.
3. **Act.** An operation that changes data waits for a person's approval until that kind of work
   has earned more trust. The call carries an idempotency key and the acting person's login
   (`X-User-Id`), so the system's own records show who did it. A refusal by the system is shown in
   the system's own words.
4. **Automate.** "Every working day at 7:30, check … and send me the list" in a conversation
   becomes a scheduled workflow. It runs in the background under the asker's access, changes
   nothing without approval and sends the result as a notification. It is listed under Workflows.
5. **Embed.** One line in the other system's pages puts a Sullam panel inside it, and the page can
   tell Sullam what is on screen (`window.Sullam.setContext('Contract LC-2026-0142')`):

   ```html
   <script src="https://<this server>/embed.js" data-system="Leasing System" defer></script>
   ```

   Only the origins named in `SULLAM_EMBED_ORIGINS` may show the panel. On a different site in
   production the panel needs single sign-on and a session cookie the browser will send across
   sites (`SameSite=None; Secure`, https on both sides).

6. **Share with other AI tools.** Every operation switched on is also an MCP tool at
   `https://<this server>/mcp` (the address is shown on the Connected systems page). An assistant
   that speaks MCP uses the system through Sullam with a personal token, under the same approvals,
   limits and Ledger entries. A system's API becomes agent tools once, for every AI tool the
   organisation uses.

**Try it without any real system.** A practice "Property Leasing System" with fictional sample
data ships in `practice/`. It speaks the same contract as a typical line-of-business back end: a
bearer key, wrapped answers (`{success, code, message, data}`), refusals with HTTP 200, and
`Idempotency-Key` on writes. A real back end connects the same way, from its own OpenAPI address.

```bash
SULLAM_EMBED_ORIGINS=http://localhost:4400 SULLAM_PACK_DIR=packs/demo-municipal npm start
npm run practice:leasing     # http://localhost:4400, API description at /api/openapi.json
```

The practice key is printed when the practice system starts. `scripts/systems-check.mts` walks the
whole path (connect, ask, act with approval, schedule, embed, disconnect) against it.

## Agents and integrations

- **Outside agents** (Admin → Outside agents). Sullam's agent can hand a sub-task to another agent,
  each one appearing to it as a single tool:
  - **Local agents** that speak the Agent Client Protocol (ACP) and run on this server, such as
    Claude Code, Codex or Gemini CLI. IT declares the command in `sullam.config.yaml` under
    `agents.local`; administrators can switch them on and set limits but never change the
    command. Each job gets its own working folder, Sullam gives the agent no file or terminal
    access of its own, and every permission the agent asks for is put to a person first.
  - **Agent gateways** with an OpenAI-style API, such as OpenClaw or Hermes Agent.
  - **Workflow webhooks**: n8n, Dify, Flowise or anything that takes a JSON request. The body is a
    template, so no code is needed.
  - **Another organisation's agent** over A2A. Its answer is quoted as coming from outside.
  - Every outside agent has a residency (this server or cloud), a highest data class, the desks
    and roles that may use it, a risk level and an optional "ask first". A conversation that has
    handled confidential information is never handed to an agent cleared only for Internal.
- **MCP server and client.** Sullam can call tools on outside MCP servers and, in the desktop app
  (or with `SULLAM_MCP_LOCAL=1`), on connectors that run on the same computer. It also exposes its
  own tools to other agents (Bearer token).
- **A2A server.** Sullam publishes an agent card so other agent systems can hand it work. That work
  runs as a job for the token's owner, and is never passed on to another outside agent.
- **Outbound webhooks.** Off by default.

Every tool call, whether made by a person, by Sullam's agent or by an outside agent, passes the
same permission, data-class and approval checks.

## Security model

- Roles and clearances decide what each person sees. The agent never sees more than the person it
  works for.
- Risky actions, such as sending, paying or deleting, always stop for an approval card. The
  approver sees a preview and the evidence first.
- API keys and client secrets are encrypted at rest. The browser only ever sees the last four
  characters.
- The ledger is hash-chained, and auditors can verify it.
- **Admin → Emergency stop** stops every agent from changing anything, at once. **Admin → Reset
  demo** restores the original pack before a new demo.
- Every page carries a strict content policy, and every answer says no sniffing, no framing and no
  referrer outside. Cookies are `Secure` when the public address is https, and expired sessions
  are cleared every six hours.
- Uploaded web pages and other active files always download; they never run inside Sullam.
- Office files are checked before they are unpacked, so a "zip bomb" is refused in milliseconds.
- Live updates only carry topics the person may see, and a slow browser is told to reload rather
  than let the server's memory grow.
- One person can have at most three jobs working at once by default, so nobody can flood the
  models.

See `docs/OPERATIONS.md` for the details and the measurements.

## Speed and resource use

- The web app loads about 230 KB of compressed JavaScript at first; admin screens load only when
  opened. The server sends ready-compressed files and lets browsers cache them for a year.
- Database statements are prepared once and reused, and the busiest lookups have indexes.
- Large PDFs are read one page at a time, so a 1,500-page file never pauses the server for more
  than about a tenth of a second.
- Speech-to-text runs in a separate helper process and text recognition in its own worker
  thread, so a long recording or a thick scan never slows down other people's work.
- `SIGTERM` stops cleanly: Sullam stops taking requests, closes open connections, stops workflows,
  watches, helpers and local agents, then closes the database.

## Project layout

```
server/        API, agent harness, desks, library, apps, routines, models, admin
web/           React app (English and Arabic, light and dark, desktop and phone)
desktop/       Desktop app: window, menus, welcome screen, local server launcher, packaging
packs/         Organisation packs (demo-municipal is the fictional example)
practice/      A practice line-of-business system (fictional data) for trying Connect a system
scripts/       Model download, checks run by `npm test`, and `trial/`: scripts that drive a trial copy of the desktop app
docs/          Design notes (below)
```

## Checks

```bash
npm run typecheck
npm test        # pack checks, private-name check, colour contrast, the agent loop, connected systems, memory, voice, the agent core, phone access, web search, folders, then both demo stories end to end
npm run build   # builds the web app and writes compressed copies of it
```

## Documents

- `docs/BUILD_GUIDE.md`: architecture and product rules
- `docs/CUSTOMER_PATTERNS.md`: what government and enterprise clients need
- `docs/PACK_FORMAT.md`: how to describe an organisation
- `docs/MODULES_ROUTINES.md`: apps and workflows
- `docs/KNOWLEDGE.md`: library and search
- `docs/MODELS_ADMIN.md`: model connections, admin and integrations
- `docs/DESIGN_SYSTEM.md`: colour system, client branding and the contrast check
- `docs/OPERATIONS.md`: security hardening, speed and memory, with measurements
- `docs/DESKTOP.md`: the desktop app, personal sign-in, its security and release hardening
- `docs/PHONE.md`: Sullam on your phone: setting it up, what a phone may do, how it is protected
- `docs/ARCHITECTURE.md`: the parts, how a question travels, where each area lives
- `docs/AUDIT.md`: what was checked, what was found, what was done
- `docs/TEST_PLAN.md`: how every feature is tested
- `docs/RESEARCH_NOTES.md`: provider sign-in, data residency, embeddings, speech, harness,
  proactive agents, token efficiency, outside agents, text recognition, the desktop app, and
  memory, voice and recent open-source releases

## Known limits of this prototype

- Real-model adapters have been tested against recorded responses, not against live accounts.
- Claude through Vertex AI isn't wired up yet. Bedrock is only supported through its
  OpenAI-compatible endpoint.
- There is no outbound mail connector, so approved letters wait in the outbox.
- Workflow waits can count working days on the pack's calendar (weekend and public holidays), and
  watches use the same calendar. Sign-off deadlines still count calendar hours.
- Watches are rules plus simple patterns, not a learned model. The cap is fixed at installation.
- A letter lesson learns a sentence people added (with its policy section); it does not learn
  rewording or removed text.
- A record cited as a whole opens with every field; one field is highlighted only when the citation
  names it. On narrow screens, a source opened from a desk review replaces the review panel.
- Scheduled workflows missed while the server is off are not run afterwards.
- Sign-off approvers are roles or named people; there is no delegation calendar ("out of office")
  yet, so escalation covers absence.
- Built-in speech-to-text needs ffmpeg and about 1.5 GB of memory in its helper process, and
  recordings are transcribed while they upload. Whisper can mishear names (in the demo, "Sufra"
  becomes "Suffer a"), which is why machine-read text is always marked.
- Outside agents: ACP version 1 only, and A2A without streaming. Cloud-based local agents (Claude
  Code, Codex, Gemini CLI) send what they are given to their vendor; their residency says so.
- The webhook Test button sends a real task to the workflow.
- "Any HTTP model API" connections use tools through the prompt only, and are text-only.
- A personal account's address is checked against the network when it is saved, not on every
  call.
- Older Office files (.doc, .xls, .ppt) must be saved in the newer format first.
- Links behind a sign-in page cannot be read; Sullam sees only what an anonymous visitor sees.
- Attachments added to the chat box but never sent stay on the server until removed.
- Desktop app: Mac only so far, about 930 MB, signed ad hoc and not notarised. It still allows
  its binary to run as plain Node, which a release build should switch off (see
  `docs/DESKTOP.md`). Gemini CLI was not installed on the test computer.
- "Continue with ChatGPT" follows OpenAI's preview rules; plan-backed tool calls have not been
  checked against a real sign-in, and a commercial release may need an OpenAI client id.
- Skills are templates plus instructions; they cannot add new tools or permissions.
- Sample records show only their creation in History. Earlier changes, such as a workflow setting
  a status, appear in the run history and the ledger instead.
