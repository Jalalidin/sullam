# Sullam's core: what we keep, what we add, in what order

Written 25 Nov 2026. The decision behind this roadmap and the projects studied for it are in
`docs/RESEARCH_NOTES.md` §17. Each stage below is committed on its own when the checks pass; the
status column says where it stands.

## The decision

Sullam keeps its own agent engine and gets stronger in place. It does not move onto OpenManus,
opencode, Hermes Agent or any other whole agent.

- What makes Sullam different lives in the engine: the Trust Ladder, approvals, the ledger, data
  classes that choose the model, picking up after a restart, and steps written in plain English
  and Arabic. None of the projects studied has these.
- Every whole agent would bring a second program with its own storage (Python, or a binary of over
  100 MB), built for one person or for writing code.
- The engine is already split along clean lines: starting work (`server/agent/api.ts`), tools
  (`server/agent/tools.ts`), model vendors (`server/providers/types.ts`, `router.ts`). The missing
  parts fit behind those lines.
- What we take from them is ideas, open formats (Agent Skills, MCP) and one library (the official
  MCP client). Coding agents such as opencode and Codex join as outside agents over ACP, as
  add-ons that use what is installed on the computer.

## What the engine lacked on 25 Nov 2026

- Two answers could be written at once in one conversation.
- An answer cut off at the model's output limit was accepted as finished.
- A time limit held only for agents' own tasks.
- The model's working record was deleted when work ended, so nothing could be replayed, and only
  chat work carried on after a restart.
- Nothing checked how much a model can hold, so long work on a small model failed with an error.
- No helpers working side by side, no browser, skills only by hand with `/`, memory matched by
  words rather than meaning, connectors without sign-in, no cost figures, and Claude lost its
  reasoning between the steps of a task.

## Stages

| Stage | What it gives | Status |
|---|---|---|
| **Round 1: safe ground** | | |
| 1A | A test bench for every model vendor adapter; a trial of one vendor library against a fixed bar | Done 25 Nov: 29 cases; the library failed the bar (RESEARCH_NOTES §17), our adapters stay |
| 1B | Loop guards: no repeated steps, cut-off answers continued, a time limit for all work, failed tools marked, no action done twice | Done 25 Nov |
| 1C | What each model can hold and what it costs; cost on Settings → Usage | Done 25 Nov |
| **Round 2: long tasks stay on track** | | |
| 2A | One piece of work per conversation; a message sent while Sullam works joins at the next step | Done 26 Nov |
| 2B | A kept record of every step (sensitive work keeps an outline only) | Done 26 Nov |
| 2C | Every kind of work carries on after a restart | Done 26 Nov |
| 2D | Claude keeps its reasoning between steps; Claude on Amazon Bedrock and Google Cloud | Done 26 Nov |
| 2E | Making room in long work: summarise the earlier steps and carry on | Done 26 Nov |
| **Round 3: more autonomy** | | |
| 3A | Narrow "always allow" for a site or a folder; organisation rules that forbid or force asking | Done 26 Nov |
| 3B | Knowing when it is really done: why something is not finished; checked long work; limited continuation | Done 26 Nov |
| 3C | Helpers: independent parts worked on side by side, read-only, merged with sources | Done 26 Nov |
| **Round 4: self-improving** | | |
| 4A | Memory chosen by meaning | Done 26 Nov |
| 4B | Skills in the standard SKILL.md format, picked up by Sullam itself | Done 26 Nov |
| 4C | Skills with scripts, run only in the code box | Done 26 Nov |
| 4D | Skills and notes Sullam proposes after real work, held for review | Done 26 Nov |
| **Round 5: reach** | | |
| 5A | Coding agents (opencode, Codex, Goose, Hermes, Gemini, Claude Code) as add-ons | Done 26 Nov |
| 5B | Connectors on the official MCP library: sign-in, the newest standard, documents, questions | Done 26 Nov |
| 5C | Browser: read pages as they really appear, in a separate browser | Done 26 Nov |
| 5D | Browser: act with approval; never passwords or payments | Done 26 Nov |
| **Round 6: firm ground** (branch `quality-pass`, plan "rounds 6 to 9") | | |
| 6A | The token measure shows where every token goes | Done 26 Nov |
| 6B | Core checks side by side, every failure listed; two old failures fixed at their cause | Done 26 Nov: about 60 s |
| 6C | Only the tools offered for the work run; helpers make nothing | Done 26 Nov |
| 6D | Backups daily and before updates, with a checked restore | Done 26 Nov |
| 6E | First cut of the engine file (runtime, prompt, tool running) | Done 26 Nov |
| 6F | Smaller requests: core tools in full, the rest listed and used through call_tool | Done 27 Nov: personal with everything on 7,686 → 3,912 tokens |
| 6G | Reuse between messages: the same instructions all conversation; on a plan a follow-up sends only itself | Done 27 Nov |
| **Round 7: answers you can check and continue** (all done 27 Nov) | | |
| 7A | Feedback you can rely on: plain failures, the connection bar, toasts, long conversations a page at a time | Done 27 Nov |
| 7B | Sources at a glance: a row of the sites used, and where a numbered citation comes from | Done 27 Nov |
| 7C | Questions to ask next, from the account's small model, with a switch | Done 27 Nov |
| 7D | What shaped an answer: skills, memory asked, earlier chats read; notes in mind | Done 27 Nov |
| 7E | Keep and find: download, print, turn into a document; the sidebar searches what was said | Done 27 Nov |
| 7F | Pictures you attach reach the model on the Claude plan (tried first, then built) | Done 27 Nov |
| **Round 8: a home that is alive, and fewer ideas to learn** (all done 27 Nov) | | |
| 8A | Home on the Mac: what needs you, today, working now, while you were away, your agents | Done 27 Nov |
| 8B | One list of what runs by itself for one person; Workflows leaves the sidebar | Done 27 Nov |
| 8C | A readable activity record: plain labels, its own name for one person | Done 27 Nov |
| 8D | Voice page, keyboard shortcuts, What Sullam can do, Make Sullam yours | Done 27 Nov |
| 8E | sullam://ask opens quick ask with the words in it; an "Ask Sullam" Shortcut | Done 27 Nov; tried in the installed app 28 Nov |
| **Round 9: seeing the work, and a consistent finish** | | |
| 9A | Watch Sullam's browser; "I'll do it myself" on a browser approval | Done 28 Nov |
| 9B | Sullam looks at a page as a picture (browser_look), on models that see pictures | Done 28 Nov |
| 9C | Select words in an answer to ask or check; Use clipboard in quick ask | Done 28 Nov |
| 9D | One design language, check-style, Arabic Mac menus | Done 28 Nov |
| 9E | The engine's second cut; docs brought up to date; version 0.7.0 | Done 28 Nov; installed 28 Nov |
| **Rounds 10 to 15: Sullam on the owner's Mac** | | |
| 10 | The microphone never waits in silence; what macOS allows, in Settings; answers fit the question (0.7.2) | Done 29 Nov |
| 11 | Calendar, Reminders, Notes and Contacts on this Mac, through a small Swift helper (0.8.0) | Done 30 Nov |
| 12 | Mail through the Mac's Mail app, then IMAP accounts; suggested connectors (0.8.0) | Done 30 Nov |
| 13 | Commands in a box and "free, asks on risky steps" (0.8.0); the home folder, copy and Trash, opening, AppleScript to one app, where an address came from, the outside-text badge (0.9.0) | Done 30 Nov |
| 14 | Hardening (no RunAsNode: the server and helpers as utility processes, fuses off), then attended screen control (0.9.1) | Done 1 Dec |
| 15 | Cost, disk and the phone: smaller requests, the nightly review on the small model, a monthly limit, no copies of files read, a Today card, Share, a send queue (0.9.3; 0.9.2 took Sullam's key out of the keychain) | Done 2 Dec |
| 16 | The person's own Safari and Chrome through the screen: page addresses, site by site per task, risky steps always asked, the helper re-checking the page before each step, cards with the real reason, screen steps approved at the Mac (0.10.0) | Built 2 Dec; real browsers not yet tried |
| 17 | Commands that keep running (a local server, a watcher): started with a card, listening on this Mac only, listed with Stop, ended for sure when Sullam quits (0.10.1) | Built 3 Dec; not yet tried in your folders |
| 18 | Chat mode and Work mode: a mode per conversation, Chat by default; Chat answers and does small things in the person's own apps with fewer tools; "Continue in Work" when a request needs more; Work keeps the panel beside (0.11.0) | Built 12 Dec; not yet tried with a connected model |
| **Round 16: takes a task and runs it** | | |
| 16A | How far Sullam goes, per person: Draft or "Act and report", raised at the computer only; the rules in one place; the "same step twice" guard counts the page | Built, in review |
| 16B | The second check: a separate model decides steps that reach outside, from the person's own words; pauses after repeated refusals; "Do it anyway" once, at the computer | Built, in review |
| 16C | The ready check: the model is told what is off and offers a "Turn on" card; the browser on by default in a personal workspace | Built, in review |
| 16D | The browser on a real Chrome through Playwright: frames, components, new tabs, file fields, the page's own questions | Built, in review |
| 16E | The browser acts: send, apply and submit under the second check; paying and a site's human check never | Built, in review |
| 16F | Hand-over that does not block; a window to sign in yourself | Built, in review. A sealed store for logins the model never reads is not built |
| 16G | Questions that do not block: the recommended answer is assumed and shown with "Change" | Built, in review |
| 16H | Assistants made directly at Act, said in the reply; missions with terms, parked steps and a daily limit, shown in the chat and on the Agent page | Built, in review |
| 16I | "Prepare only" for sites whose terms forbid automation (Indeed and LinkedIn to start): Sullam fills everything in and the last step is the person's | Built, in review |
| 16J | An acceptance check against a stand-in job site; a measured trial of the engine on the Claude plan | Planned |
| **Round 19: knows when to speak** | | |
| 19A | Nothing a watch finds is lost: found items are kept (one row, counted), a decision log, and the reach rule's reason on every notification | Built 13 Dec, in review |
| 19B | Seven safety fixes: one yes is one send; an address counts as the person's only from their own words; scheduling after outside text asks; one label on everything read; keys masked in errors; Telegram shows what will run, on the one rule for what leaves Sullam (`resident/outside.ts`, #920); paying is the person's own click | Built 13 Dec, in review |
| 19C | Sorting between "something is new" and "start work": the person's rules in their words, floors and ceilings in code, shadow first for people who already had watches | Built 13 Dec, in review |
| 19D | The morning brief says what needs you, what was checked and what was set aside; one follow-up; only the person's own "even at night" rule comes through quiet hours | Built 13 Dec, in review |
| 19E | The approval card says everything: why now, what was read, whether it can be undone; what goes out is looked at; off limits in the person's words; the never list; Telegram shows what runs; an old yes is looked at again | Built 13 Dec, in review |
| 19F | Learning in the open: Useful / Not useful, rules proposed from outcomes and applied only by the person, the weekly review, the history page, "why didn't you tell me?" answered from the log | Built 13 Dec, in review |
| 19G | A fixed set of found items with the level each should get; replay of today's sorting over a copy of a real data folder | Built 13 Dec, in review |

Two rounds carry the number 16, because they were built on two lines of work that were joined
afterwards: row 16 (the person's own Safari and Chrome, 0.10.0; "stage 16" in the code) and rows
16A to 16J ("takes a task and runs it"; "round 16" in the code).

Rounds 3 to 5 can change order. After each round the owner sees what changed and how to try it,
and says go before the next.

## Choices made

1. A message sent while Sullam works joins the work at its next step; the owner may also steer
   their own agent's running task. The ledger records that it happened, not the text.
2. Kept records: full for work up to Internal; Confidential and above keep the outline only, as the
   step log does today.
3. Background work that runs out of steps may continue by itself up to three times, inside the
   daily limit for Sullam's own work.
4. Helpers only read. One approval on the main task covers its helpers' web use.
5. Cost is shown in US dollars with a dirham view at the fixed rate, always marked as an estimate.
6. Connector sign-in: one shared sign-in by an admin first; per person later.
7. Skills Sullam proposes: one admin approves a skill with text only; two people when it carries
   scripts.
8. Browser on a server install: the admin installs Chromium; sites that need signing in are on the
   desktop app only at first.
9. Round 16: five things stay the person's at every level: paying; a site's check that a person is
   there (never solved, handed over); passwords and codes, which the model never sees; permanent
   deletion; and any change to Sullam's own permissions, rules, second check, record or emergency stop.
10. The second check reads only the person's own words, facts the code gathered and the step itself,
    never page or tool text, so what Sullam read cannot argue its own case.
11. A mission's terms are written by the model from the person's request and can only narrow it; the
    daily limit and the sites are held by code, not by the model.
12. The browser does not hide that a program drives it. Sites whose terms forbid automation get
    "prepare only": Sullam fills everything in and the person presses the last button.
13. Round 19: quiet hours stay absolute. The only thing that comes through is an item the person's own
    rule marked "even at night" raised to Can't wait, with a time code could check. None of the
    products compared (Claude Duet as described, ChatGPT's dots, Grok's bot, Meta's Muse) documents a
    built-in urgent class that overrides a night window. Requests for an OK and questions still wait.
14. Round 19: paying is prepared by Sullam and pressed by the person, even after an OK.
15. Round 19: sorting decides levels from facts code gathered; the model's words never make an item
    Can't wait by themselves ("URGENT" in a subject line is content). Rules come only from the person,
    or are offered (by work that read outside text, or by the weekly review) and wait for Apply.

## For the owner to decide outside the code

- **Claude plans.** Sullam starts Claude Code's own sign-in and uses the plan as a plain model
  (`server/providers/cli.ts`). Our notes (§1b) say no claude.ai sign-in without Anthropic's written
  approval; Anthropic's legal page allows a person to sign in to the unmodified Claude Code
  themselves. Whether Sullam's use fits is a legal reading. Unchanged by this roadmap.
- **Claude on Amazon in the UAE.** The UAE region offers only the global endpoint, so requests may
  be served abroad. Decide whether such a connection may be called in-country.

## Not in this roadmap

- Rebuilding on another agent.
- A vendor library under the adapters, unless the trial in 1A passes its bar.
- A browser extension, tabs in the background, payments, CAPTCHAs. (Other apps, the screen and the person's own Safari and Chrome came in stages 14 and 16, attended.)
- Slides and PDF, pictures, backup (listed in `docs/REVIEW_2026-11.md`).

## Design notes

These are the notes the stages are built from. Line numbers are as of commit 9525bb6.

Seams: `server/agent/api.ts` (`startJob`, `StartJobInput`, `StartedJob`, mandate);
`server/agent/tools.ts` (`ToolDef`, registry); `server/providers/types.ts` (`ProviderAdapter`,
`StreamEvent`, `ChatMessage`); `server/providers/router.ts` (`route`, `chatStream`, `ask`,
`complete`); events in `server/events.ts`; tables in `server/agent/store.ts`. Loop: `runLoop`
`harness.ts:1288-1466`, `answerCalls` 1487, `runTool` 545, `checkpoint` 1113, `finish` 946-991,
`checkDone` 1625, `planResume` 2223, `startChatJob` 2020. Tests script the demo adapter with
`[S:tag]` and `script(tag, turn, req)` (`scripts/agent-check.mts`).

**1A Vendor bench.** `scripts/provider-check.mts`: a fake vendor on 127.0.0.1 that checks request
bodies and replays recorded streams. Cases: plain text; thinking and its signature with a tool call;
redacted thinking; parallel tool calls; a failed tool marked as an error; usage with cache reads and
writes; cache marks, and a gateway that refuses them; a refused `temperature` dropped; a busy reply
whose sentence matches `TRANSIENT` (`harness.ts:55`, `providers/http.ts`); a stall; a stop; a
blocked host under `SULLAM_EGRESS=local-only`. A library trial (`@ai-sdk/anthropic`) is adopted only
if it passes 11 of 12 cases with at most 120 lines of glue, at most 6 new packages and 5 MB, imports
in under 100 ms, cannot reach a host without `assertEgress`, and ships no plan sign-in.

**1B Guards.** Every message added to the model's view goes through one function. A repeat guard in
`answerCalls` keeps the last six call signatures; a third identical call, or A-B-A-B, is not run and
its result asks for another way; after two such nudges the job takes the last-turn path. An
identical non-read call that already succeeded is not run again. A reply that stopped at the output
limit is continued (at most twice). A deadline of start + `maxMinutes`, minus time waiting on a
person, holds for every job. `ChatMessage.isError` is set for failed tools and sent to Anthropic as
`is_error` and to Gemini as an error. Error results are never masked. The resident watchdog's loop
check stays as the backstop.

**1C Model facts.** `server/providers/facts.ts`: context window, maximum output, sees images, tools,
reasoning, price, known or not, and where the facts came from. Order: admin override, then a lowered
ceiling learned from a "too long" error, then the vendor's own model list, then a bundled snapshot
(`model-facts.json`, made from models.dev by `npm run models:facts` on the build machine), then a
cautious default. Usage rows gain cache writes, cost in millionths of a dollar fixed when recorded,
and a count of unpriced requests. Plans show "part of your plan"; models on the computer show "no
charge per request".

**2A Queue and steer.** A live job on a conversation receives new messages instead of a second job
starting. Modes: join at the next step (chat default), after the answer (forced when the message
carries files, skills or other settings), stop and send now, refuse (voice, A2A, MCP), wait (long
work parts). Table `thread_queue`, event `thread.queue`. The message box drops its own "held while
busy" copy and shows the server's queue.

**2B Event log.** Table `job_events`, append only: start, model, tool, inject, mask, compact, ctl,
check, end. The model's view is a pure fold over the events. Written beside `job_state` for one
release and compared at resume. `agentLoop.keepTranscripts` = all, internal (default) or none.
Trimmed with the step details after 30 days.

**2C Resume all.** Any job with a start event resumes unless it asked not to. The watchdog's clock
starts again from the resume.

**2D Vendor fixes.** Anthropic thinking blocks and signatures are kept and replayed within a job;
models that bind thinking to an unchanged history are never masked mid-job. Bedrock uses the
documented address and ids; Vertex reaches Claude.

**2E Making room.** Budget from the model's window. First mask old results, then keep the head (instructions,
history, request) and the last two turns whole and replace the middle with one summary: a part
built by code (request, additions, plan, done, failed, sources) and a part written by a smaller
model at the job's data class. More than 85% after three tries ends with Continue. Long work parts
treat a full window as time up. Agent tasks get one quiet turn to save notes first, through the
normal memory gates.

**3A Narrow grants.** A grant may carry a resource (`tool#site:example.com`,
`tool#folder:<id>/reports/`). Organisation rules can deny or force asking. Sending outside always
asks.

**3B Typed outcomes.** The finish check says for each missing point whether it needs the person,
more work, or cannot be done. Long work is checked before it is called finished.

**3C Helpers.** Tool `ask_helpers`, one to six tasks. A helper is a job without a conversation, at
the Watch rung, with the parent's reading tools only, 8 turns and 5 minutes, at the parent's data
class. It never raises an approval or a question. Three at once, twelve per job.
As built: helpers run at most half the installation's model requests at once (never fewer than one) and
two on an AI plan; the asking job holds no model slot while they work, so a limit of one still finishes.
Only the sources a helper's findings cite join the parent's, renumbered (a real run showed a helper sees
30 to 70 search hits and page parts). The findings are kept whole in the parent's view (never shortened
to a stub, since asking again would start new helpers). A person who chose "Ask every time" for the web
is asked once, on the call. After a restart the call is made again and finished helpers are reused.
`agentLoop.helpers` (0 switches the tool off). Also from the real runs: a reply on a plan that is only a
tool call's JSON, without its action block, is now read as that call (`ToolTagParser`), and a small
model's name at the start of a title is dropped.

**4A Memory by meaning.** When the notes do not all fit, shared words and meaning are merged; pinned
notes first; nothing reordered when they fit. As built: the built-in feature-hashing embedding was tried
for meaning and left out (on one-line notes a lunch request ranked a flights note first); without a
local model, meaning is the ideas a note shares with the request, from a short list about a person's
life and work in both languages, with Arabic possessive endings folded. With a local text model, its
vectors are kept per note and fingerprint (`147_memory_vectors`) and used once every note has one; the
request's vector is waited for at most 400 ms per job, and nothing is asked of the model when the
notes all fit. `recall_memory` uses the same ranking. The block keeps its old limits (about 4,400
characters of notes and briefs). `measure-recall.mts`: 12 of 12 requests that share no word with
their note, against 1 of 12 the old way; the 20 of 20 bar holds.

**4B Skills in the open format.** The list of skills is the `load_skill` tool's note in the
instructions, so it is written once per job and costs nothing when the person has no skills. As
built: instructions may be 20,000 characters (the format recommends under 5,000 tokens); a skill
chosen with "/" keeps its 4,000-character place and says where the rest is. Names follow the format
(up to 64 characters). The secret check is narrower than memory's (`holdsSecret`: key shapes, private
keys, written-down passwords, card numbers), since a skill about a password policy is fine.
`allowed-tools` is kept for export and never trusted. Pack skill folders are supported, checked by
`lint-pack.mts` and `check-pack.mjs`.

**4C Skill scripts.** As built: `run_code` takes `skill_script` instead of code (not `skill:` file
names), so the approval card shows the script itself as the program; a new `ToolDef.fix` hook pins it
(text, path, SHA-256) before the step and card are made, and the run refuses a script changed or
removed since. Scripts run from a hidden folder of the box with the skill's files beside them, with
`script_args`. No new approval rule: "Always allow" for running code covers skill scripts too, as for
any program.

**4D Proposals.** As built: Sullam proposes only text skills of the person's own (never scripts), so
the "two people for a skill with scripts" rule has nothing to apply to yet; sharing a skill with the
organisation stays an administrator's act. A correction is reviewed at once, long work one time in
three, four a day at most; confidential work never. The review reads step titles and the start of the
answer, not the documents read. A note from a review waits under Memory → To review ("Sullam learned
this from your work"). The overnight tidy needs no model: alike skills (word overlap 0.6 or more) and
skills never used in two months. A proposal made after outside content was read is marked on its card.

**5A Outside coding agents.** As built: `server/agents/acp-registry.json` is a snapshot of the public
ACP registry (`npm run agents:registry`, build machine only; Sullam never fetches it), pinning Claude
Code's and Codex's adapters (Codex moved to `@agentclientprotocol/codex-acp`) and recording how
Gemini, Goose, OpenCode and Grok start in ACP mode; Hermes (`hermes acp`) is added by hand, as it is
not in the registry. On the desktop an adapter installed on the computer is used as it is; otherwise
npx runs the pinned version, and the agent may not start (Test, Sullam's agent) until an admin agreed
to that exact package and version (`config.allowDownload`, ledger `agents.download_allowed`); a new
snapshot with another version asks again. Presets name fixed versions; an IT-declared npx agent with no
version is flagged on the list. A refusal reaches agents that name their own option ("deny"); a yes is
only ever "once". `usage_update` (context used and size, cost) and a prompt's `usage` are kept with
the hand-off in the ledger and the step line. Tested with fake agents; on this Mac only Claude Code is
installed, so a real run would download its adapter (asked, not done).

**5B Connectors on the library.** As built: `@modelcontextprotocol/client` 2.4 (Apache-2.0) drives every
connector through `server/integrations/mcpSdk.ts`; `mcpClient.ts` keeps its exports and the registry.
**Changed from the plan:** the library is on by default (`SULLAM_MCP_SDK=0` brings back the hand-written
client for one release), because sign-in, documents and questions need it and every existing connector
check passes on it. Local connectors keep `stdio.ts` (a raw mode feeds the library) and the plain 2025
handshake: the library's probe for the newest revision would close many local programs. Outside
servers try revision 2026-07-28 first and fall back. Every request, sign-in traffic and redirects
included, goes through `guardedFetch` (the network rule on each hop). Sign-in (`mcpAuth.ts`, table
`mcp_auth`, migration 150): the library discovers and registers; Sullam seals the client, tokens and
PKCE verifier, hands out and checks `state` (15 minutes, once), and the browser returns to
`/oauth/mcp/callback` (open without the launch token on the Mac). One shared sign-in per server, by an
admin. A refresh is done by the library; a refused one marks the server "asks you to sign in" again.
Documents: a server with resources gets `…__documents` and `…__read_document` (reading; a read
document is a numbered source). Questions: only during a call made for one person: one choice (up to
four) or one short answer becomes a question on the step; a link becomes an approval card ("open the
link yourself"); several fields, more than four choices, and anything that looks like a password or
card number are declined, and the result says so. No sampling. Found while building: Sullam's own
`/mcp` left `resultType` out of results on revision 2026-07-28, which the library refuses; fixed.

**5C-5D Sullam's browser.** As built: `server/browser/` (`driver.ts`, `proxy.ts`, `page.ts`, `tools.ts`,
`index.ts`) and `desktop/browser.mjs`. On the Mac the pages are hidden windows of the app's main process,
one profile per person (`persist:agent-<user>`), reached over an `ipc` slot added to the server's start and
driven with the DevTools protocol through `webContents.debugger`; on a server, a Chromium at
`SULLAM_BROWSER_PATH` started headless with `--remote-debugging-pipe` and a profile per person in the data
folder. Both send every request through `proxy.ts` (loopback included), which applies the pasted-link
checks and connects to the address it checked. Reading: `browser_open`, `_read` (with "more"),
`_back`, `_wait`, `_screenshot` (kept a week, shown on the step to its owner only; the model does not
see it); a page is the visible text after scripts ran plus up to 120 numbered controls, and a numbered
source. They join the web row of the ladder ("Ask every time for the web" covers them) and the outside
content list. Acting: `browser_click`, `_type`, `_select`, `_press` (real mouse and key events),
`_hand_over` (Mac only: shows the window, asks the person to say Done). Acting is risk `write` with a
`fix` that records the site and the control on the card; one "Always allow on <site>" (`@browser_act`)
covers plain steps; anything that would pay, sign in, delete, upload, accept or send (English and Arabic
words, Enter, typing with submit) names no place, so it is always asked. Password, card and code fields
and file fields are refused. A confidential conversation never reaches it. Off until an administrator
chooses Read pages or Read and act (Settings → Tools and access); `SULLAM_BROWSER` caps it; from the phone
it can only be switched off. No table: the profile is the state, and "Forget its sign-ins" clears it.
Trial profiles (`SULLAM_USER_DATA`) now use a mock keychain and may fix the launch token
(`SULLAM_TRIAL_LAUNCH_TOKEN`). Not done: the model seeing pictures; uploads; sign-in sites on servers.

**Round 19 Sullam knows when to speak.** Drawn from "Build Your Own Duet", an independently compiled
note (October 2026, not by Anthropic) that splits a proactive agent into an attention loop (watch,
judge, speak) and a work loop (prepare, gate, learn), with defences under both.
Watch: `server/resident/events.ts` (migration 270): `resident_events` (one row per goal and key,
counted, with status, level, why, route, ticket and notice) and `resident_decisions` (append only: a
look that found or failed, each item sorted, each held or dropped summary, each brief and follow-up,
rules and outcomes). A look writes its events and its seen state in one transaction, then offers
them; a refused ticket leaves them waiting with the reason (`watchers.ts`).
Judge: `server/resident/sort.ts`, one batched call per look on the background model (`withBackground`,
counted as `sorting`), items fenced as outside text. `hold()` sets the floors: Can't wait only by a loud
rule or a checked time within 3 hours; a time within 12 hours is at least Today whatever a quiet rule
says; an unreadable answer keeps everything for Today. Per goal `resident_goals.sorted` (273), per person
`prefs.sorting` (on, shadow, off). Rules: `attention-rules.ts` (272), tool `set_attention_rule`.
Speak: `reach.ts` `judge()` returns its reason (`notifications.push_reason`, 271); the brief and the
follow-up in `remind.ts` read what sorting stored and call no model.
Gate: `approvals.why_json` and `undo` (274), filled in `toolrun.ts` (`whyNow`, `requestApproval`);
`outbound.ts` (`sensitive`, off limits); `rules.ts` `NEVER`; `ToolDef.undo` and `ToolDef.recheck`
(`mail_send`); `telegram.ts` `whatRuns`.
Learn: `review.ts` (outcomes, proposals after five alike, the weekly review in `prefs.review`, `explain`
for the `attention_log` tool); `GET /api/resident/decisions` for `web/pages/agent/history.tsx`.
Checks: `scripts/attention-check.mts` (with the fixed set in `scripts/fixtures/attention/set.json`),
additions to `resident-check`, `reach-check`, `act-check`, `agent-check`, `browser-check`, `mcp-check`,
`phone-check`, `route-access-check` and `skills-check`. The fixed set is held two ways: each of its 28 items
must get its level from the offline model, and every level the model could propose, with and without the
person's rules, must come out inside the floors. Replay by hand: `scripts/attention-replay.mts <data folder>
[--offline]` (offline switches every other model off in the copy, since a background choice the person may
not pick falls back to the default model).
Not built: a cost per task and a monthly limit (Round 15); a health and finance consent tier; treating
files in shared folders as outside text; a recheck for `calendar_change` (it needs the event as it was
when the card was shown).
