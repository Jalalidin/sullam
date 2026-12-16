# Installing and configuring Sullam

Everything needed to run Sullam: on your own computer, as a desktop app, on a phone, with Docker or on a closed network, plus models, sign-in and every setting. For a short version, see the [README](../README.md#quick-start).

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
whole demonstration runs without any API key. Its sample people and a guided tour are in
[DEMO.md](DEMO.md).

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
Privacy & Security → **Open Anyway**. See [DESKTOP.md](DESKTOP.md).

### On your phone

Sullam keeps running on your Mac; your iPhone becomes a second screen onto it, wherever you are,
through Tailscale. Turn it on in Settings → **Phone**, scan the square with the phone, add Sullam to
the Home Screen and type the six-digit code the Mac shows. A paired phone can chat, dictate and
approve; only the Mac can widen what Sullam may do. See [PHONE.md](PHONE.md).

### Install on another Mac

A release on GitHub can carry the Mac app for Apple silicon. On the other Mac, open the repository's
**Releases**, download `Sullam-<version>-mac-arm64.zip` from the newest release that has it, unzip it
and move Sullam.app to Applications. To attach the app to a release:

```bash
npm run desktop:pack      # build the app for this version
npm run release:upload    # after the GitHub release exists: zip it and attach it
```

`release:upload` refuses a client edition, so only the personal edition is ever uploaded.

## Connecting real models

Model connections are managed in **Admin → Models**. People see friendly model names such as
"Auto" or "Fast", and each name points at one model on one connection, with an optional fallback.
Every connection has a data-residency label and a highest data class it may receive, and Sullam
refuses to send anything above that class.

Supported connection types:

- Anthropic (Claude), OpenAI (GPT), xAI (Grok), Google Gemini and Vertex AI
- Azure OpenAI (deployment name plus an API key or an Entra ID token)
- Amazon Bedrock, through its OpenAI-compatible endpoint
- Any OpenAI-compatible server: Ollama, vLLM, LM Studio, OpenRouter or an internal gateway.
  Ollama often keeps only 4,096 tokens. Sullam reads that size from the server and shortens a long
  chat to fit. The connection test says when the start of a long prompt was cut.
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
connections automatically. The first of them (in the order below) becomes the default model, so chats
use it for Internal data; Confidential and Secret data still go to the built-in offline model. Once an
admin picks a default in **Admin → Models**, that choice is kept:

```bash
ANTHROPIC_API_KEY=... OPENAI_API_KEY=... XAI_API_KEY=... GEMINI_API_KEY=... npm start
# optional: ANTHROPIC_MODEL, OPENAI_MODEL, XAI_MODEL, GEMINI_MODEL
```

A Grok or Gemini key (`XAI_API_KEY`, `GEMINI_API_KEY`) is also picked up on a later start, once, so calls
work without pasting it; the Mac app reads those two from your login shell's profile. A connection you
remove stays removed. `bootstrapModels: false` switches all of this off.

**Personal accounts.** People can also add their own API key in **Admin → My AI accounts**.
Personal connections are limited to Internal data. They must use an https address on the public
internet: addresses inside the organisation's network are for IT only, and cloud metadata
addresses are never called by anyone. IT can allow named hosts with `SULLAM_PERSONAL_HOSTS`
(`personalHosts` in the config file).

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
API keys or their enterprise agreements. See [DESKTOP.md](DESKTOP.md) and [RESEARCH_NOTES.md](RESEARCH_NOTES.md).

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
- `oidc`: the organisation's single sign-on only, once it is on. Until single sign-on is turned on in
  **Admin → Sign-in**, and whenever it is turned off again, accounts with a password can still sign in,
  so a new install is not locked out. If the provider stops answering, run
  `npm run admin -- disable-sso` on the server (see [Getting back in](OPERATIONS.md#getting-back-in))
- `demo`: sample-person chooser with no password. For showing the product, never for real data.
- `both`: single sign-on plus the sample-person chooser

First run asks for a setup code unless only this computer can reach Sullam: the desktop app, or a
server listening on this computer (`SULLAM_HOST=127.0.0.1`) whose public address is this computer too
(`http://localhost:…`), opened here directly. Behind a reverse proxy it is asked for (see
[Behind a reverse proxy](#behind-a-reverse-proxy)). The code is printed in the server log at start, or
the first time someone opens setup, or set it yourself with `SULLAM_SETUP_CODE`. Wrong codes are
counted like wrong passwords. A missing code, name, email or organisation is asked for in the
reader's language.

Any OpenID Connect provider works: Entra ID, Okta, Keycloak, or a UAE PASS gateway. Add it in
**Admin → Sign-in**. Sullam reads the provider before it saves, and does not turn single sign-on on
if the provider does not answer. Group claims map to Sullam roles.

When a sign-in does not say which groups the person is in, nobody is lowered for it: a person Sullam
knows keeps their roles and clearance, a new person gets the defaults, and administrators get a notice
once a day per person. Microsoft Entra leaves the groups out for anyone in more than 200 groups. For a
large organisation, send app roles instead (and set the groups claim to `roles`), or send only the
groups assigned to the Sullam app.

When someone leaves, block or remove them in the identity provider, and in **Admin → People** switch
them off (it can be undone) or remove them. Either way they are signed out everywhere, their API
tokens and phones stop working, and single sign-on refuses them.

## Install with Docker

```bash
docker compose up -d                      # Sullam with the offline demo model
docker compose --profile local-llm up -d  # adds Ollama; connect it at http://ollama:11434/v1
```

Data is kept in the `sullam-data` volume. Optional search models are mounted read-only from
`./models`.

For settings that only the [configuration file](#configuration) can set, copy
`sullam.config.example.yaml` to `sullam.config.yaml` next to `docker-compose.yml` first, then
uncomment its line under `volumes:`. Do it in that order: if the file is missing when the line is
uncommented, Docker makes a folder with that name, and Sullam fails at start. Sullam reads it from
`/app/sullam.config.yaml`; to keep it elsewhere in the container, set `SULLAM_CONFIG` to that path.
The container runs as the `node` user, so the file must be readable by it.

Variables set by the image (`SULLAM_HOST`, `SULLAM_PORT`, `SULLAM_DATA_DIR`, `SULLAM_MODELS_DIR`) and
by `docker-compose.yml` under `environment:` (`SULLAM_PUBLIC_URL`, `SULLAM_AUTH_MODE`,
`SULLAM_EGRESS`) win over the file. So `egress: local-only` in the file does nothing under Compose:
Sullam runs with Compose's default, `SULLAM_EGRESS=open`. Set the Compose ones in a `.env` file next
to `docker-compose.yml` instead, for example `SULLAM_EGRESS=local-only`. The image's own ones are
fixed for the container (Compose does not pass them from `.env`), so leave the file's host, port and
folder settings out. `PORT`, where a platform sets it, wins over `SULLAM_PORT` and the file.

The image's clock is Asia/Dubai (`TZ`). Schedules, quiet hours, the usage day and reference numbers follow one office clock: that zone, or `SULLAM_TIMEZONE` / `timezone` in the settings file when one is set. An explicit `TZ` is the clock when no office zone is set, so `-e TZ=UTC` is one UTC clock on purpose.

Set `SULLAM_PUBLIC_URL` to the address people type to open Sullam, for example
`SULLAM_PUBLIC_URL=http://sullam.example.lan:4310` in a `.env` file next to `docker-compose.yml`.
Single sign-on, connector sign-in and links in messages use it. The default, `http://localhost:4310`,
works only on the computer running Docker, and the start-up log warns about it. Use an `https://`
address only when a proxy in front of Sullam serves https: otherwise browsers drop the sign-in cookie.

Without Compose, give the container a restart policy, so that Sullam comes back after a restore (see
[Keep it running on a server](#keep-it-running-on-a-server)):

```bash
docker build -t sullam .
docker run -d --init --restart unless-stopped -p 4310:4310 -v sullam-data:/app/data sullam
```

`--init` (`init: true` in Compose) starts a small init before Sullam, so the programs Sullam starts,
such as local agents and the speech helper, are cleaned up when they end. The health check uses the
port Sullam listens on, so `-e PORT=8080 -p 8080:8080` works too.

## Keep it running on a server

Restoring a backup from **Settings → Backups** stops Sullam with exit code 75, and the backup is put
in place when it starts again. The desktop app and `docker compose` (which has
`restart: unless-stopped`) start it again by themselves. With plain `npm start` or `npm run serve`,
nothing does: Sullam stays stopped until someone starts it again by hand. Nothing is lost, because the
restore finishes at that next start.

To have it come back by itself, run Sullam under a service manager. With Docker, use
`--restart unless-stopped` as above. With systemd, build once with `npm run build`, then use a unit like
this one, saved as `/etc/systemd/system/sullam.service`:

```ini
[Unit]
Description=Sullam
After=network-online.target
Wants=network-online.target

[Service]
User=sullam
WorkingDirectory=/opt/sullam
Environment=SULLAM_DATA_DIR=/var/lib/sullam
ExecStart=/usr/bin/node --import tsx server/index.ts
# 75 is how Sullam asks to be started again after a restore.
Restart=on-failure
RestartForceExitStatus=75
# 73: another Sullam holds the data folder; starting again would not help.
RestartPreventExitStatus=73
RestartSec=2

[Install]
WantedBy=multi-user.target
```

Then run `sudo systemctl daemon-reload && sudo systemctl enable --now sullam`. Run `node` directly
rather than `npm start`, so systemd sees Sullam's own exit code.

Only one Sullam can use a data folder at a time. A second one started on it stops within seconds with
exit code 73 and names the process that holds the folder; see
[One Sullam per data folder](OPERATIONS.md#running-it). On Kubernetes, give the deployment the
`Recreate` strategy, so the old pod stops before the new one starts.

## Behind a reverse proxy

A proxy such as nginx, Caddy or IIS usually serves https at the public address and passes requests on to
Sullam listening on this computer only:

- Set `SULLAM_HOST=127.0.0.1` and `SULLAM_PUBLIC_URL` to the address people type, for example
  `SULLAM_PUBLIC_URL=https://sullam.example.org`.
- Set `SULLAM_TRUSTED_PROXIES=loopback`, so wrong sign-in tries are counted for each person's computer
  rather than for the proxy.
- Finish setup before you tell anyone the address. The first run asks for the setup code printed in
  the server log (or the one you set in `SULLAM_SETUP_CODE`), because anyone who reaches the address
  could otherwise make themselves the first administrator.

## Air-gapped installs

1. On a connected machine, run `npm run models:fetch` to download the optional search models into
   `models/`. It honours `HF_TOKEN`, `HF_ENDPOINT` (for a mirror) and `SULLAM_MODELS_DIR`. Each file must
   have the SHA-256 in `models.lock.json`, so a mirror cannot change them (see `models/README.md`).
2. Copy the folder, together with `node_modules` or the Docker image, into the closed network.
3. Set `SULLAM_EGRESS=local-only` (`egress: local-only` in the config file). Sullam then only calls
   loopback and private addresses; names ending in `.internal`, `.lan`, `.local` or `.localhost`
   count as private. You can add exceptions with `egressAllow: [llm.gateway.example.gov]` in the
   config file, or `SULLAM_EGRESS_ALLOW=llm.gateway.example.gov`. Voice follows the same rule: calls and
   voice typing use the voice on this computer, and an xAI (Grok) or Gemini key is not used unless
   `api.x.ai` or `generativelanguage.googleapis.com` is allowed this way.
4. Know what the setting does not govern. It covers every call Sullam's own server makes, and Sullam's
   browser, whose every request goes through Sullam. It does not cover programs Sullam starts that
   then make their own calls:
   - local agents (Claude Code, Codex, Hermes and others started through the Agent Client Protocol)
     talk to their own vendor with their own sign-in. An agent that is not installed is never
     downloaded with npx on a local-only installation, even after an admin agreed; install it first;
   - MCP servers and connectors started as a program on this computer;
   - apps on the Mac that Sullam opens or uses on screen;
   - the computer's own updates, and `npm install` or `npm run models:fetch` when you run them.

   Block these at the network if they must not reach out.

Without the models folder, search uses a built-in keyword-and-hash method and still works.

## Configuration

Copy `sullam.config.example.yaml` to `sullam.config.yaml`, or point `SULLAM_CONFIG` at another
path. Every value in the file can also be set with an environment variable, which wins when both are
set. A variable set to nothing (`SULLAM_EGRESS_ALLOW=`) counts as not set, so the file's value is used;
to empty a list that the file sets, set the variable to a lone comma (`SULLAM_EGRESS_ALLOW=,`). Lists
(`egressAllow`, `personalHosts`, `linkAllow`, `embedOrigins`) are YAML lists in the file and
comma-separated in the environment. In a YAML list, put quotes round an item that starts with `*.`
(`linkAllow: [intranet.example, "*.wiki.example"]`): without them YAML takes the `*` as a reference to
another part of the file, and Sullam does not start. A few settings are read from the environment only: secrets and the setup code
are kept out of a file that is often under change control, and the rest are for one computer or for
tests.

Settings with a fixed set of values are read without regard to case, spaces around the value, or `_`
for `-`: `Local_Only` is `local-only` and `Off` is `off`. Sullam does not start, and says which
setting and which values it takes, when one of the safety settings below has any other value: egress,
sign-in mode, initiative and its cap, the own-level ceiling, and what is kept of a job's log. It used to
run on the default, which for egress and initiative is the most open one. It also does not start when
`SULLAM_CONFIG` names a file that is not there, or when the file is not valid YAML (the message names the
line). A key in the file that Sullam does not read (`agentloop:` for `agentLoop:`) is a warning at start,
with the key it may have meant, and so is an unknown value for `SULLAM_TOOL_TIERS` or
`SULLAM_DEMO_DATES`, which then use their default. Once it is listening, Sullam says in one line the
config file it read, the data folder, egress, initiative, the own-level ceiling and the sign-in mode.

| Variable | Config file | Default | Meaning |
|---|---|---|---|
| `SULLAM_TENANT_ID`, `SULLAM_TENANT_NAME` | `tenant.id`, `tenant.name` | `demo`, `Your organisation` | Organisation identity |
| `SULLAM_HOST` | `server.host` | `127.0.0.1` | Use `0.0.0.0` inside a container |
| `PORT` or `SULLAM_PORT` | `server.port` | `4310` | Listening port. `PORT` wins when both are set |
| `SULLAM_PUBLIC_URL` | `server.publicUrl` | `http://localhost:` and the port | The address people type: SSO callbacks, MCP and A2A cards, links in messages. An `https://` address makes the sign-in cookie Secure and turns on HSTS (browsers then insist on https for a year), so use it only behind a proxy that serves https |
| `SULLAM_DATA_DIR` | `dataDir` | `data` | Database, uploads and the secrets key. Back this folder up. |
| `SULLAM_PACK_DIR` | `packDir` | `packs/starter` | The organisation's pack (`packs/demo-municipal` is the demonstration) |
| `SULLAM_MODELS_DIR` | `modelsDir` | `models` | Optional local search models |
| `SULLAM_EMBED_MODEL` | `embedModel` | | Pins one text embedding model |
| `SULLAM_AUTH_MODE` | `auth.mode` | `auto` | `auto`, `password`, `oidc`, `demo` or `both`. Any other value stops the start |
| `SULLAM_PLAN_SIGNIN` | environment only | on in the desktop app | `1` lets each person use their own Claude, ChatGPT or Grok plan through that vendor's tool on this computer |
| `SULLAM_SETUP_CODE` | environment only | generated | Code asked for on first run unless only this computer can reach Sullam (see [Sign-in](#sign-in-sso)) |
| `SULLAM_MCP_LOCAL` | `mcp.local` (`true` or `false`) | on in the desktop app | Connectors that run a command on this computer: `1` or `0` in the environment, `true` or `false` in the file. `1` allows them and `0` switches them off. Once the variable is set, it alone decides: any other value (`false`, `off`) leaves them to the desktop app only, whatever the file says |
| `SULLAM_MCP_IDLE_S` | environment only | `600` | Seconds a connector on this computer may sit unused before it is stopped |
| `SULLAM_MAX_UPLOAD_MB` | `maxUploadMb` | `200` | Ceiling for any one upload, in MB: any number 0 or more, fractions too (`0.5`). Anything else (`200MB`, `-5`) logs a warning and `200` is used. Each kind of upload has its own smaller limit, which this can lower but never raise: a file in the message box or the Library 25 MB, a record's file 15 MB, a review's documents 60 MB together, an import 10 MB, a zip of skills 4 MB, chats brought in `SULLAM_MAX_CHAT_IMPORT_MB`. Everything else takes JSON of at most 2 MB |
| `SULLAM_MAX_CHAT_IMPORT_MB` | `maxChatImportMb` | `50` | Largest ChatGPT or Claude export one chat import reads (Settings → General → Bring your chats), in MB, the unzipped conversations file included. Same rules as the upload limit, and never more than it |
| `SULLAM_EGRESS` | `egress` | `open` | `open` or `local-only`. Any other value stops the start |
| `SULLAM_SECRET` | environment only | generated | Key that encrypts stored API keys and client secrets, in place of `dataDir/.secret.key`. `base64:<content of .secret.key>` moves the file's key here unchanged; any other value is a passphrase. A key that cannot open what the data folder keeps stops the start with a message naming the setting |
| `SULLAM_SECRET_ACCEPT` | environment only | | When the earlier key is lost: the fingerprint that the wrong-key message gives for the new key. The start then uses that key, which opens none of the stored secrets, so they must be entered again. It accepts only the key it names, and is ignored once that key is in use: remove it then |
| `SULLAM_PROACTIVITY` | `proactivity.mode` | `autonomous` | Most initiative allowed: `off`, `suggest` or `autonomous`. Any other value stops the start |
| `SULLAM_PROACTIVITY_CAP` | `proactivity.cap` | `draft` | Highest rung Sullam may reach on its own: `suggest` or `draft`. Any other value stops the start |
| `SULLAM_ACT_CEILING` | `agentLoop.actCeiling` | personal workspace `act`, team `draft` | The most a person's own level may be: `draft` never offers "Act and report", `act` allows it. Any other value stops the start |
| `SULLAM_SELF_IMPROVE` | `proactivity.selfImprove` | `true` | Whether Sullam may propose lessons and tuning at all |
| `SULLAM_PROACTIVE_GAP_MS` | (environment only) | `30000` | After a change, Sullam re-runs only the watches that read the changed list, and runs each such watch at most once in this many milliseconds; changes in between wait for the next run. Scheduled runs are not affected |
| `SULLAM_CHECK_MAX_RECORDS` | (environment only) | `100000` | Most records one check reads in a round, a page of 2,000 at a time. A round that stops there says so on Admin → Proactivity: "stopped at 100,000 of 120,000" |
| `SULLAM_LINK_ALLOW` | `linkAllow` | | Internal hosts pasted links may open, e.g. `intranet.example,*.wiki.example` |
| `SULLAM_EMBED_ORIGINS` | `embedOrigins` | | Sites allowed to show Sullam in a panel inside their own pages, e.g. `https://leasing.example.com` |
| `SULLAM_EGRESS_ALLOW` | `egressAllow` | | Hosts allowed even with `local-only` egress (also the only way to allow a metadata address) |
| `SULLAM_PERSONAL_HOSTS` | `personalHosts` | | Hosts personal model accounts may use even though they are not public https addresses |
| `SULLAM_TOKEN_SAVER` | `agentLoop.tokenSaver` | `true` | Trim what the agent resends each turn and let vendors cache the stable start of each request |
| `SULLAM_MAX_JOBS_PER_PERSON` | `agentLoop.maxJobsPerPerson` | `3` | Jobs one person can have working at once (`0` = no limit). Workflows and jobs waiting for an answer do not count |
| `SULLAM_MAX_MODEL_CALLS` | `agentLoop.maxModelCalls` | `8` | Model requests running at once across everyone (`0` = no limit); the rest wait in line |
| `SULLAM_MAX_TURNS` | `agentLoop.maxTurns` | `20` | Model turns one job may take before it must answer (2 to 40) |
| `SULLAM_WAIT_DAYS` | `agentLoop.waitDays` | `14` | A job waiting for a person's answer is stopped after this many days (`0` = never) |
| `SULLAM_LOCAL_AGENTS` | `agents.allowLocal` | `true` | Whether local agents declared under `agents.local` may run at all |
| `SULLAM_OCR`, `SULLAM_SPEECH` | `reading.ocr`, `reading.speech` | | Set to `off` to switch text recognition or speech-to-text off regardless of Admin |
| `SULLAM_SPEECH_MODEL` | environment only | | Pins one Whisper folder, e.g. `onnx-community/whisper-small` |
| `SULLAM_FFMPEG` | environment only | `ffmpeg` | Path to ffmpeg, which built-in speech-to-text uses to read recordings other than WAV |
| `SULLAM_VOICE_LIVE_BASE` | environment only | the provider's address | For tests only: where a realtime call connects (`scripts/trial/fake-live.mjs` is a stand-in that runs on this computer) |
