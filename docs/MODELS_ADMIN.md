# Models, Admin and Integrations

What this area owns, how to call it, and how to add a model provider. Code: `server/providers/*`,
`server/admin/*`, `server/integrations/*`, `web/pages/admin/*`.

## Models

- **Connection**: one provider account or model server (kind, address, sealed key, residency,
  max data class, `owner` for personal ones). **Model name (alias)**: what people see ("Auto"),
  pointing at one model on one connection, with an optional fallback alias.
- Seeded: `conn_demo` "Sullam Demo (offline)" (demo, on-box, up to secret) and `al_auto` "Auto"
  (default). With `bootstrapModels` on, connections and aliases also come from
  `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY` (global cloud, up to
  internal) on first start. The two that carry a voice call, `XAI_API_KEY` and `GEMINI_API_KEY`, are
  also connected on a later start that first sees them, once each (the names taken are kept in the
  `models.envKeys` setting, so a removed connection is not brought back; `scripts/env-keys-check.mts`).
  The desktop app on macOS and Linux reads those two from the login shell as well. While the default
  for chat is still `al_auto` and no admin has chosen a default (the record holds no alias saved as
  default by a person, and no connection a person added with its Default switch on), the first of
  these connected with its key still set becomes the default, on any start: Internal work goes to it,
  and its fallback `al_auto` takes Confidential and Secret (while the env connection keeps its
  Internal limit). An admin's choice of default is never changed. Removing the default connection
  hands the default back to `al_auto`. Nothing calls the network at boot.
- `route({ aliasId?, purpose, dataClass, userId? })` picks the alias, refuses anything above the
  connection's max class, and lets `userId` use that person's own account (capped at internal).
  `chatStream` / `complete` / `ask` / `RouteError` are unchanged.
- Adapters (`registerAdapter`): `demo`, `openai` (Responses API; `extra.api = 'chat'` for Chat
  Completions), `azure-openai` (deployment + api-version, key or Entra token), `anthropic` and
  `anthropic-compatible` (Messages SSE, tool_use/tool_result), `gemini` and `vertex`
  (streamGenerateContent, functionCall/functionResponse, `thoughtSignature` kept in
  `ToolCall.meta`), `xai`, `bedrock` (OpenAI-compatible endpoint, bearer key), `openai-compatible`
  (vLLM, Ollama, LM Studio, OpenRouter...), and `custom-http` ("Any HTTP model API", below). All
  stream through `http.ts` (SSE, abort, exactly one `done`/`error`).
- **`custom-http`** (`server/providers/custom.ts`): for a model server with its own format.
  `extra.bodyTemplate` is a JSON template; placeholders are `{{messages}}` (role and text list),
  `{{turns}}` (the same without instructions), `{{system}}`, `{{prompt}}` (one text transcript),
  `{{last_user}}`, `{{model}}`, `{{max_tokens}}`, `{{temperature}}` and `{{num_ctx}}` (how many
  tokens this server keeps; left out when that number is not known). A template that is not
  JSON, or names an unknown placeholder, is refused on save. `extra.responsePath` says where the
  answer is (blank tries the OpenAI, Ollama, Hugging Face and Gemini shapes); `extra.stream` is
  `none`, `sse` or `ndjson` with `extra.streamPath`; `extra.tools` is `prompt` (tools described in
  the instructions, calls read back from `<tool_call>` tags, results returned as
  `<tool_result>`) or `none`; `extra.auth` puts the key in `x-api-key` or `Authorization:
  Bearer`. Examples in the catalog: Ollama, vLLM, LM Studio, OpenRouter, Azure UAE North, OpenAI
  UAE, Ollama native, TGI `/generate` and an in-house gateway.
- **What a local server keeps.** On test, or when the model list is read, an OpenAI-compatible or
  custom HTTP connection is asked how many tokens that same host keeps. The Models page shows the
  number. Under 32,000, and when the server itself reported it, the page says the context is cut
  and that Sullam needs at least 32,000. The connection test sends a long prompt with a fact at
  the start: "Context is cut" when the model cannot repeat it, "Context ok" when it can. When a
  server keeps far fewer tokens than the request was estimated at, each administrator is told
  once and the next request is shortened. A tool call written as tags or a JSON block is run.
  Reasoning written in think tags is not saved with the answer. A finished answer is kept when
  the server never closes the stream. A server that refuses tools, or a system message, is asked
  again without them, and that is remembered. The chat says, once, that this model cannot search
  the Library or use tools.
- **Purposes.** Aliases have a purpose (`agent`, `chat`, `draft`, `vision`, `grader`, `embed` or
  `transcribe`) and the router falls back along a fixed list (an `agent` request may use a `chat`
  alias, and so on). `transcribe` ("Speech to text") has no fallback, because chat models cannot
  listen; Admin → Reading files uses it when the speech engine is "a model". The OpenAI-style
  adapters (OpenAI, and compatible servers such as vLLM and Speaches) and Azure call `/audio/transcriptions` with `response_format: verbose_json` to get timings.
- **Seeing a model think.** Claude, OpenAI (Responses) and Gemini send the model's thinking only when
  the request asks for a summary of it. The harness's chat turn sets `thinkingSummary`; the router keeps it
  only while `models_policy.showThinking` is on (the default; Settings → Models → While a model works), and
  other calls (`complete()`: titles, checks, OCR) never ask. When it is kept, the adapters ask:
  Claude `thinking: {type: 'adaptive', display: 'summarized'}` on every model that thinks, OpenAI
  `reasoning.summary: 'auto'` beside the level, Gemini 2.5 and later `thinkingConfig.includeThoughts`.
  A connection that refuses it is asked again without it, and its later requests for that model leave it
  out (until the server restarts). The summary streams to the line under the
  question (`message.thinking`) and never into the answer. Gemini bills all the thought tokens a model
  produces whether or not the summary is returned, so asking for it adds no charge
  ([thinking](https://ai.google.dev/gemini-api/docs/thinking)).
- **Where personal accounts may point** (`personalUrlProblem` in `server/integrations/egress.ts`):
  https only, and a public address after DNS lookup. Private, loopback and link-local addresses
  are for IT connections. Cloud metadata addresses (169.254.x, `metadata.google.internal`,
  100.100.100.200, `fd00:ec2::254`) are refused for everyone unless listed in
  `SULLAM_EGRESS_ALLOW` (`egressAllow` in the config file). `SULLAM_PERSONAL_HOSTS` (`personalHosts`)
  lists exceptions for personal accounts.
- Secrets are sealed with `config.seal()`; the browser only ever gets `keyHint` (`sk-…1234`).

## Personal sign-in (desktop app)

**Scope.** Personal AI accounts are for the team's own work and for prototype demos. They are not
a client feature and are never advertised to clients: the sign-in screen, Home, chat answers,
attachments and the desktop welcome screen do not name outside AI vendors. Vendor names appear only
in **Admin → Models** (where IT connects what the organisation chose) and on the person's own **My
AI accounts** screen. A client installation normally turns `planSignIn` and `personalKeys` off.

Code: `server/accounts/*`, `server/config.ts` (`thisComputerAgents`), screens
`web/pages/admin/MyAccounts.tsx` and `SignInCards.tsx`. Background: `docs/DESKTOP.md` and
`docs/RESEARCH_NOTES.md` sections 1 and 10.

- **"Continue with ChatGPT"** (`server/accounts/chatgpt.ts`, connection kind `chatgpt-plan`)
  follows OpenAI's Sign in with ChatGPT guide for locally hosted apps: Authorization Code with
  PKCE in the system browser, a loopback callback at `/auth/callback`, the ID token checked against
  OpenAI's keys, and the `chatgpt.tokens.use.direct` scope before any model call. Calls use the
  Responses API with `store:false` and streaming. Tokens are sealed in the person's connection
  row, refreshed one at a time and revoked on sign-out. The connection belongs to that person:
  capped at Internal, never chosen by automatic routing, and listed only on their own **My AI
  accounts**.
- **Policy.** `models_policy.planSignIn` turns it on or off; the default is on in the desktop app
  (`SULLAM_DESKTOP=1`) and off on a server. It also needs `personalKeys`. When off, the card says
  so and `POST /api/accounts/chatgpt/start` answers 403.
- **Tools on this computer.** In desktop mode only, `thisComputerAgents()` looks for Codex, Claude
  Code, Grok Build, Gemini CLI, goose and opencode, and adds each one found as a local ACP agent
  (`this-computer-<id>`, marked `thisComputer`). None is used until it is added. Sullam starts the tool
  and talks to it; it never reads the tool's credential files. An administrator (on a personal
  installation, the person using it) switches one on with **Use it**, and from then on it is an
  ordinary outside agent (see Outside agents) with cloud residency. If the tool is not signed in,
  the person is told which command to run once in Terminal.
- **Claude, Grok, Gemini.** These providers do not let other apps sign in with a plan, so their
  cards offer the provider's own tool on this computer, or an API key (Anthropic, xAI or Gemini).
  The Claude card says that Pro and Max plans are not allowed in other apps.

## Endpoints

| Path | Who | What |
|---|---|---|
| `GET /api/models/available` | signed in | `{aliases[{id,name,name_ar,purpose,maxClass,residency,kind,personal,isDefault}], picker, personal}` |
| `GET /api/models/catalog` | signed in | provider kinds, presets, fields, purposes |
| `GET /api/models/admin`, `GET /api/models/routing` | `models` | connections + aliases; class → model preview |
| `PUT /api/models/policy` | `models` | `{userPicker, personalKeys, planSignIn, showThinking}` (setting `models_policy`) |
| `POST/PATCH/DELETE /api/models/connections[/:id]` | `models` | add (optionally with a first `alias`), edit, remove |
| `POST /api/models/connections/:id/test`, `GET .../:id/models` | owner or `models` | tiny prompt with latency; list models |
| `POST /api/models/draft/test`, `POST /api/models/draft/models` | signed in | same, before saving |
| `POST/PATCH/DELETE /api/models/aliases[/:id]` | `models` | model names |
| `GET/POST/PATCH/DELETE /api/models/mine[/:id]` | signed in | "My AI accounts" (personal API keys) |
| `GET /api/accounts` | signed in | `{desktop, plan{allowed,usageUrl,agentName,callback}, chatgpt[], thisComputer[], canManageAgents}` |
| `POST /api/accounts/chatgpt/start`, `GET .../attempt/:state` | signed in | start "Continue with ChatGPT" (returns the OpenAI address to open); poll its result |
| `POST /api/accounts/chatgpt/:id/signout\|welcomed`, `DELETE /api/accounts/chatgpt/:id` | owner | sign out (revokes with OpenAI), dismiss the welcome note, remove |
| `GET /auth/callback` | public (loopback) | OpenAI's redirect back after sign-in |
| `GET /api/admin/overview` | `admin` | health: models, people, sign-in, emergency, ledger, integrations |
| `GET /api/admin/users`, `PATCH /api/admin/users/:id`, `POST .../:id/signout` | `identity` | roles and clearance |
| `GET/PUT /api/admin/branding` | `branding` | publishes `global branding.changed` |
| `GET/POST /api/admin/emergency` | `emergency` | setting `emergency_stop`, publishes `global emergency.changed`, ledgered |
| `POST /api/admin/reset` | `admin` | `resetAll()` |
| `GET/PUT /api/admin/identity`, `POST .../check`, `POST .../map` | `identity` | OIDC settings, discovery check, "try it" group mapping |
| `GET /api/auth/oidc/start?return=`, `GET /api/auth/oidc/callback` | public | OIDC + PKCE (jose); creates or links users, sets the session cookie |
| `GET/PUT /api/integrations/info\|policy`, `.../tokens`, `.../servers[/:id[/connect\|disconnect]]`, `.../egress?url=` | `admin` | exposure policy, API tokens, outside MCP servers |
| `POST /mcp` | Bearer token (scope `mcp`) | MCP JSON-RPC: initialize, ping, tools/list, tools/call (2025-11-25, 2026-07-28) |
| `POST /a2a`, `GET /.well-known/agent-card.json` | Bearer token (scope `a2a`) / public | A2A message → Sullam job; agent card |
| `GET /api/agents`, `GET /api/agents/presets` | `admin` | outside agents (no tokens returned) and ready-made presets |
| `POST /api/agents`, `PUT/DELETE /api/agents/:id` | `admin` | add, edit, remove an outside agent (ledgered) |
| `POST /api/agents/:id/enable`, `POST /api/agents/:id/test` | `admin` | switch on or off; start a local agent or call the address and report |
| `GET/PUT /api/library/reading`, `POST /api/library/reading/try` | `admin` | text-recognition and speech settings; try an engine on a sample file |

Public setting `sso_public` = `{enabled, label{en,ar}}` for the sign-in screen. ⌘K provider `admin`
returns actions such as "Connect a model" and "Emergency stop".

## Settings screens

`/settings/:section?` (the older `/admin/:section?` links still open the same screens). The
sections are listed in four groups in `web/pages/admin/shared.tsx`: You (`general`, `me` for My AI
accounts, `memory`, `skills`), Assistant (`models`, where `?add=1` opens "Connect a model",
`reading`, `proactive`, `parameters`), Connections (`integrations`, `systems`, `agents`,
`tokens`) and Workspace (`overview`, `users`, `identity`, `branding`, `emergency`, `ledger`,
`reset`). `general` and `me` are open to everyone. Each section checks its own permission and is
loaded only when opened. Where these notes say "Admin → …", read "Settings → …".

## Outside agents

Code: `server/agents/*`, screen `web/pages/admin/OutsideAgents.tsx`. Each enabled agent becomes
one tool, `agent_<name>`, offered to Sullam's agent when the job's desk and the person's role are
allowed.

| Kind | What it talks to | Notes |
|---|---|---|
| `acp` | A local program speaking the Agent Client Protocol v1 over stdio | Declared by IT under `agents.local` in `sullam.config.yaml` (id, name, command, args, env, description); `$NAME` in `env` reads the server's environment. No file or terminal capability is offered; every `session/request_permission` becomes an approval for the person; each job gets `dataDir/agent-work/<jobId>`; the process group is killed on stop |
| `openai-agent` | An agent gateway with a Chat Completions API (OpenClaw, Hermes Agent) | Token in the header; the answer is quoted as the agent's |
| `http` | A workflow webhook (n8n, Dify, Flowise) | JSON body template with `{{task}}`, `{{context}}`, `{{user}}` and `{{job}}`; a template that is not valid JSON is refused; the Test button sends a real task |
| `a2a` | Another organisation's A2A v1 agent | Reads the agent card on Test; the answer is quoted as from outside |

Every agent has `residency` (`on-premises` or `cloud`), `maxClass`, `desks`, `roles`, `risk`
(`read`, `draft`, `write` or `external`, which sets when the policy asks a person), `askFirst` and
`timeoutS` (5–900 s; for a local agent the clock stops while a person decides on its request). A cloud agent starts at Internal with
"ask first"; giving it Confidential needs an explicit yes. Work that arrived over A2A or MCP is
never passed to an outside agent. Changes, tests and hand-offs are ledgered (`agents.*`).

## Proactivity

The `proactivity` block in `sullam.config.yaml` sets what the installation allows; admins choose
within it on Admin → Proactivity and each person chooses what reaches them.

| Key | Env | Default | Meaning |
|---|---|---|---|
| `mode` | `SULLAM_PROACTIVITY` | `autonomous` | Ceiling: `off`, `suggest` (notices and asks before every step) or `autonomous` (works on its own up to the cap). |
| `cap` | `SULLAM_PROACTIVITY_CAP` | `draft` | The most Sullam may do alone: `suggest` (nothing) or `draft` (prepare drafts). Record changes and anything sent out always wait for a person. |
| `capNote.en` / `capNote.ar` | – | client policy text | Shown beside the cap so people know why. |
| `selfImprove` | `SULLAM_SELF_IMPROVE` | `true` | Whether Sullam may propose lessons and tuning. Turning it off keeps lessons already adopted. |

Watches live in the pack (`watch/<desk>.yaml`, see `PACK_FORMAT.md`).

## Agent loop and outside agents (installation settings)

| Key | Env | Default | Meaning |
|---|---|---|---|
| `agentLoop.tokenSaver` | `SULLAM_TOKEN_SAVER` | `true` | Cache-friendly requests, desk-scoped write tools, shortened history and masked old tool results (`docs/OPERATIONS.md`) |
| `agentLoop.maxJobsPerPerson` | `SULLAM_MAX_JOBS_PER_PERSON` | `3` | Jobs one person can have working at once; `0` = no limit. Routines and waiting jobs do not count. Over the limit, `/api/chat` answers 429 |
| `agentLoop.maxModelCalls` | `SULLAM_MAX_MODEL_CALLS` | `8` | Model requests running at once across everyone; the rest wait in line, first come first served. `0` = no limit |
| `agentLoop.maxTurns` | `SULLAM_MAX_TURNS` | `20` | Model turns one job may take before it must answer with what it has (2 to 40) |
| `agentLoop.waitDays` | `SULLAM_WAIT_DAYS` | `14` | A job waiting for a person's answer is stopped after this many days, and the person is told. `0` = never |
| `agentLoop.eventLog` | `SULLAM_EVENT_LOG` | `true` | What the model is shown is kept as an append-only log and read back after a restart. Off: the whole view is saved after every step instead, and nothing is kept after the job ends |
| `agentLoop.keepTranscripts` | `SULLAM_KEEP_TRANSCRIPTS` | `internal` | After a job ends: `all` keeps the full log, `internal` keeps it for work up to Internal and an outline for Confidential and above, `none` keeps nothing; any other value stops the start. Every full log becomes an outline after 30 days, with the step details. The owner reads it in `GET /api/jobs/:id/transcript`; an admin or auditor needs clearance for the job's class, and the reading is in the ledger |
| `agentLoop.compactAt` | `SULLAM_COMPACT_AT` | `0.5` | Share of the model's window at which long work makes room (old results shortened, then the earlier steps summarised); `0` turns it off |
| `agentLoop.flushBeforeCompact` | `SULLAM_FLUSH_BEFORE_COMPACT` | `true` | An agent's own work gets one turn to save notes (journal, memory, through the usual gates) before its earlier steps are summarised |
| `agentLoop.loopGuard` | `SULLAM_LOOP_GUARD` | `true` | A step asked for three times running (or two steps in turn) is not run again; an action already done in the job is not done twice. The resident watchdog stays behind it |
| `agents.allowLocal` | `SULLAM_LOCAL_AGENTS` | `true` | Whether declared local agents may run at all |
| `agents.local` | – | the sample Letter checker | Local ACP agents IT allows; `false` removes the sample too |

## Adding a provider

1. Add the kind to `ProviderKind` in `server/providers/types.ts`.
2. Write `server/providers/<name>.ts` exporting a `ProviderAdapter`: `chat()` yields `text`,
   `reasoning`, `tool_call`, `usage`, then exactly one `done` or `error`. Wrap it in
   `guardStream(label, req.signal, ...)` and use `openStream()` + `readSSE()` from `http.ts` (they
   handle abort, idle timeouts and readable errors). Add `listModels()` and, if the vendor has it,
   `embed()`.
3. Add a `PROVIDERS` entry in `server/providers/catalog.ts` (label, group, default residency and
   max class, key and fields, whether people may use it for personal accounts).
4. `registerAdapter()` it in `server/providers/index.ts`. The admin picker shows it automatically.

## Usage and limits

Every request to a model is counted where it is sent (`chatStream` in `server/providers/router.ts`),
once, when it ends, also when it fails or is stopped: one row per day, person, account, model, source and
purpose (`usage_days`, `server/usage/store.ts`). "You" is what the person asked for (their chats, with
the titles, summaries and checks that go with them, and meeting notes); "own" is what Sullam starts by
itself (agents' runs and watches, noticing, the nightly memory review, scheduled workflows, other apps
and agents asking). Requests that no one person made (desk replies, workflows' letters, reading scans)
are counted without a person. Web searches and the Grok and Gemini voices are not counted.

Each person sets two daily limits in Settings → Usage: Sullam's own work (300 to start with) and
everything (none to start with). At the first, new work of Sullam's own waits for midnight on this
computer's clock; at the second, new chats wait too. A plan that says its usage limit was reached is
named on the page with the time.

Each request is also priced when it is made, at the model's list price then (`cost_micro`, millionths
of a US dollar): what was read from the vendor's cache and what was written to it at their own rates.
The page shows the estimate for today and the last seven days in dollars, with dirhams at the fixed rate
of 3.6725. A plan's requests say "part of your plan"; a model on this computer "no charge per request";
requests to a model whose price is not known are counted apart and named.

Each person can also set a monthly spending limit in US dollars (none to start with; 10, 25, 50 or 100
on the page). It counts this calendar month's estimated cost of priced requests only, so plans and
models on this computer never reach it. Crossing 80% tells the person once; reaching it tells them once
more, and until the 1st (or until they raise it) new chats and Sullam's own work wait, as at the daily
limit for everything. Work already running finishes.

## Claude on the clouds, and its thinking

- **Amazon Bedrock**, interface "Anthropic Messages (Claude)": Sullam calls
  `https://bedrock-mantle.{region}.api.aws/anthropic/v1/messages` with the Bedrock API key as a bearer
  token. Model ids start with `anthropic.` (`anthropic.claude-sonnet-5-5`). In the UAE region Claude is
  offered on the global endpoint only, so requests may be served in another region: label the connection
  accordingly. Fable 5.2 is not on this endpoint.
- **Google Vertex AI**: a Claude model id (`claude-sonnet-5-5`) on a Vertex connection goes to
  `publishers/anthropic/…:streamRawPredict` with the project, the location (`global`, `us`, `eu` or a region)
  and a sign-in token; an API key does not work for Claude there.
- **Thinking.** Claude's thinking is kept with each tool call and sent back unchanged within the work, on
  Anthropic, Bedrock and Vertex connections (`extra.keepThinking: false` turns it off). A gateway that speaks
  the Anthropic API gets it only with `extra.keepThinking: true`. Those conversations only grow: earlier
  results are not shortened and the tools stay the same on the last turn.

## What each model holds and costs

`server/providers/facts.ts` answers, for any model on any connection: how many tokens it can hold, how
many it can write in one reply, whether it sees images, calls tools and reasons, and its list price.
In order, the first that knows wins:

1. An administrator's figures, from ⋯ → Size and price on a model name in Settings → Models.
2. A lower ceiling learned when the provider said a request was too long (it only ever lowers).
3. The provider's own model list (a vLLM server's `max_model_len`, Anthropic's list), saved when the
   models are listed.
4. The bundled snapshot `server/providers/model-facts.json`, distilled from models.dev (MIT) by
   `npm run models:facts` on the build machine. Sullam never fetches it at run time.
5. A newer model of a family the snapshot knows: its size and abilities, never its price, marked
   "estimated from its family".
6. A cautious default of 16,000 tokens, marked unknown on the Models page.

Names are matched however a vendor spells them (`anthropic.claude-sonnet-5-5` on Bedrock,
`claude-sonnet-4-5@20250929` on Vertex, `models/gemini-3.8-flash`). The facts decide which models see
images (the name rule is kept for models they do not know), the smaller model of an account when no name
says "small", and Claude's cap on one reply (up to 32,000 tokens for a known model, where 4,096 was sent
before). `scripts/facts-check.mts` fails when a cloud model named by a preset or a plan tool is missing
from the snapshot: run `npm run models:facts` and commit the new file.

