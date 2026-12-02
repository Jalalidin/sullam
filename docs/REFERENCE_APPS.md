# Reference apps: what Sullam's shell follows

Notes from studying three desktop assistants and a wider set of web assistants, used to rebuild
Sullam's shell as a personal agent.
**A** = the ChatGPT desktop app (the Codex-based one). **B** = the Claude desktop app.
**C** = the Grok desktop app ("Grok Bot", a desktop agent), added on 13 Nov 2026 (section 2a).

How it was studied: **O** = looked at the open window (control order and roles only); **R** = a
read-only static pass over the installed bundle with REA, plus a count of names in the main-process
files (window list, bridge and channel names, add-ons); **P** = the vendors' public help pages and the open-source Codex repository;
**M** = screens of about twenty assistant products on Mobbin (web versions, about 75 screens),
listed with links in `research/reference-apps/mobbin.md`.
Nothing was copied: no code, prompts, icons, wording or assets. No chat content or account data was
read or kept. Raw output stays in `research/reference-apps/` and never enters `app/`.
The static pass covered B in full. For A the whole archive is 761 MB (about 8 hours), so the pass
was limited to its 28 main-process files; the 10,852 web UI files were not examined. From those
files A's window options could not be read (the code is minified), so its window list rests on O.
C's installed copy (0.39.0) opens only an "update required" screen, so it was not observed; C rests
on R (its archive is 33 MB; the pass parsed 386 JavaScript files with no failures and skipped 1,
examining 340 in full and 46 in part) and on M (17 screens of its web version). As with A, the tool
could not read C's window options from minified code, so its window count comes from the name count.

## 1. The shared pattern

1. One sidebar. Top: New chat and Search. Middle: the person's work (pinned, projects, chats). Bottom: account and Settings.
2. An empty new chat is a greeting and one box. Nothing else competes with it.
3. The box has one row: `+` (attach, tools), a permission control, the model with its effort level, microphone, send.
4. Chats are grouped by project first, then by time. A project holds chats, files and standing instructions.
5. Anything beside the chat (a file, a plan, a browser, a task list) is a pane that opens on demand and closes again.
6. The title bar holds the chat's title and the pane switches. It is also the drag area.
7. Settings is one place, opened from the account at the bottom of the sidebar.
8. A small quick-entry window opens over any app from a global shortcut; the menu-bar icon offers the same.
9. Memory, connectors, skills and scheduled tasks exist, but live in Settings or the `+` menu, not in the navigation.
10. Every window is sandboxed, with no Node access in the page; the main process checks who sent each message.

## 2. Pattern by pattern

| # | Pattern | A | B | Sullam today | Decision |
|---|---|---|---|---|---|
| 1 | Single sidebar: New chat, Search, work list, account at foot | O: yes, plus a thin icon strip for other modes | O: yes, with a two-way mode switch in the title bar | **Has** (`web/shell/Sidebar.tsx`) | **Adopt.** It is the layout people already know. |
| 2 | Extra icon strip / mode switch | O: yes | O: yes | Removed (was the 10-icon rail) | **Skip.** A second level of navigation is what made the old shell feel messy; Sullam has one mode. |
| 3 | History by time, pinned first | O: pinned group | O: grouped list, "Show more" | **Has** (`web/shell/History.tsx`: Pinned, Today, Previous 7 days, Older; filter after 12 chats) | **Adopt.** |
| 4 | Projects: chats + files + instructions | O, P: central to the sidebar | O, P: named groups with "+" | **Has** (`web/shell/Projects.tsx`, `/projects`, `server/projects`): one person's chats, files and instructions, listed above the history. Desks stay the team version | **Adopt.** It is the one thing both apps build the sidebar around that a personal user will look for. |
| 5 | Empty chat = greeting + box + a few suggestions | O, P | O, P | **Has** (`web/pages/home/Home.tsx`: greeting, box, up to four chips, one status line) | **Adopt.** |
| 6 | Box row: `+`, permission, model + effort, mic, send | O | O (model, effort and permission on the line under the box) | **Has** (`web/agent/Composer.tsx`): `+`, "Answer only" chip when on, desk chip when picked, model picker with thinking level, mic, send | **Adapt.** Sullam's permission control is "Answer only" (reads, changes nothing); everything else waits for approval by the Trust Ladder, so no wider "full access" setting is offered. |
| 7 | Panes on demand beside the chat | O: built-in browser with tabs; R: the browser page has its own bridge script | O: file viewer, plan, tasks, terminal, changes | **Has** (`web/shell/Dock.tsx`, state in `web/shell/panel.ts`): one panel on the right with three tabs, Work (plan, steps, approvals, proof), Side chat and Files (attachments and the sources the answers used); plus the document reader | **Adapt.** Keep the panes that serve office work; a terminal, a code-changes view and a built-in browser are developer tools. |
| 8 | Progress as a checklist under the reply | not seen | O | **Has**: while a job with a plan runs, its checklist sits above the message box and folds to "Step n of m"; afterwards it opens from the work line and stays in the panel's Work tab. A task also shows "n of m steps" on the Agent page | **Adopt.** One checklist in view while the work runs; the detailed steps stay one click away so the chat stays readable. |
| 9 | Title bar = chat title + pane switches | O | O | **Has** (chat header with rename, pin, archive; 44 px drag row) | **Adopt.** |
| 10 | Settings in one place, from the account | O, P | O (gear at the sidebar foot), P | **Has** (`/settings`: You, Assistant, Connections, Workspace; `/admin/…` links still open) | **Adopt.** |
| 11 | Quick-entry window + global shortcut | P; R: a global shortcut is registered by the main process | R: its own window and renderer entry; a "dismiss" channel | **Has** (`web/shell/Quick.tsx`, `desktop/main.mjs`; default ⌥⇧Space, changeable or off in Settings → General) | **Adopt.** The default avoids ⌥Space, which those apps and common launchers use for the same thing (one overlap: section 2a, row 4). |
| 12 | Menu-bar / tray item | P | R | **Has** (New Chat, Quick Ask, Open, Needs You) | **Adopt.** |
| 13 | Search across chats (⌘K) | O | O | **Has** (`web/shell/CommandPalette.tsx`) | **Adopt.** |
| 14 | Memory the person can read and edit | P | P | **Has** (`/memory`, linked from Settings → You) | **Adopt**, kept out of the navigation. |
| 15 | Connectors to outside tools | P; R: a connected tool's own screen runs in a sandboxed guest page that only exchanges messages with its host | P; R: a bridge for calling a connected tool | **Has** (Settings → Connections: Integrations, Connected systems, Outside agents, API tokens) | **Adopt.** |
| 16 | Scheduled tasks | P | P; R: a "run scheduled task" bridge call | **Has** (Workflows, `/routines`) | **Adopt**, as a sidebar link because it is a selling point for businesses. |
| 17 | Skills / saved instructions | P | P | **Has** (`/` in the box, `/skills` from Settings) | **Adopt.** |
| 18 | Voice input in the box | O | O | **Has** (voice note button) | **Adopt.** |
| 19 | Find in page, About window | P | R: separate small windows | Find in page **missing**; About is the standard menu item | **Skip for now.** ⌘K covers finding a chat; add find-in-page when long documents are read in the app daily. |
| 20 | Screen control, device pairing, terminal | P (A works in code folders); R: add-ons for a terminal and a local database, a separate worker for version control | R: add-ons for a terminal and for controlling the screen; overlay windows; a pairing window | **Has, attended only** (stages 14 and 16, `server/screen/`): one app at a time, allowed by the person per task, a panel and Esc to stop, every start and end in the ledger; in the person's own Safari and Chrome, site by site with risky steps always asked; no terminal pane, no pairing window | **Adapt.** Connected systems with approvals stay first; the screen is for what they cannot reach, while the person watches. |
| 21 | Window safety: isolation, sandbox, no Node in pages, sender checks | P (Electron guidance); R: 17 sender checks; one small bridge, with nearly every feature sent as a message over a single pair of channels (27 channel names in all) | R: all three set on its windows; 76 sender checks | **Has** (`desktop/main.mjs`: sandboxed windows, `keepInside`, sender checks on every channel) | **Adopt.** |
| 23 | A side question that does not enter the main chat | not seen | O: a side-chat column beside the conversation | **Has**: a side chat is its own conversation that is given the main one's recent messages and the person's memory; it is listed in the panel, can run while the main chat works, and "Keep as a chat of its own" moves it into the history | **Adopt.** |
| 24 | Branch a conversation and continue separately | P | O, P | **Has**: "Branch" under any answer and in the chat menu copies the conversation up to that answer into a new chat marked "Branched from …"; the original is untouched | **Adopt.** |
| 25 | An agent that works by itself, listed apart from chats | P (cloud agent tasks) | O (sessions that keep running) | **Has** (`/agent`, `web/pages/agent/`): a task runs in the background with a plan and a longer step budget, ends with a notification, and is listed under Tasks at the top of the sidebar and by Needs you / Working / Finished on the page | **Adapt.** It works through the connected systems, integrations and the AI tools on the computer, and still asks before it sends or changes anything. |
| 22 | Approval modes for an agent (read-only, ask, act) | P (open-source Codex) | O: a mode chip under the box | **Has**, stronger: per-action rules, approvals, ledger | **Adapt.** One visible switch ("Answer only"); the rest is the Trust Ladder in Settings. |

## 2a. The third app and the wider set

| # | Pattern | C | Wider set (M) | Effect on section 2 |
|---|---|---|---|---|
| 1 | One labelled sidebar | M: four links, then folding Projects and History groups, avatar at the foot | Every app; 245–275 px wide; collapsed it is an icon strip | Confirms row 1. Sullam's is 264 px. |
| 2 | Home = heading + box | M: wordmark and box, no greeting, no chips | 0 to 8 chips; the leading app shows none | Confirms row 5. Sullam keeps a greeting and at most four chips. |
| 3 | Box row | M: attach on the left; mode, microphone, send on the right; a chosen mode is a removable chip | Same in nearly all | Confirms row 6. Sullam shows a chip only for a choice that is not the default (Answer only, a desk, a skill). |
| 4 | Quick entry | R: a launcher-style window and a chat that pops out into its own small window, each with its own bridge; frameless, always on top; a tray icon; default ⌥Space | Not shown on the web | Confirms rows 11 and 12. **One overlap:** C also keeps ⌥⇧Space for a capture key that is active only while one of its features is on, and that is Sullam's default. Settings → General already says when another app holds the shortcut and offers others. |
| 5 | Projects | M: a project is an instructions card, a files card and its chats, shown as a second column | A, B, C and most of the set have them | Strengthens row 4, now built the same way: instructions and files beside the chats. |
| 6 | Scheduled tasks | M: own tasks as rows (name, schedule, last result), template cards below; detail in a right panel with pause, test run and past results | Templates plus own list with an on/off switch | Reference for the Workflows page, which the plan leaves as it is. |
| 7 | Settings | M: a modal with six flat sections | A full page with its own list, or a modal with 6 to 8 items | Row 10 stands: Sullam has too many sections for a modal. |
| 8 | Chats that wait for the person | not seen | One app gives them their own sidebar group; the question is answered on a card in the chat | Sullam marks them with a dot and answers in the chat and the panel; tasks that wait are grouped under "Needs you" on the Agent page. |
| 9 | Work outside the window | R: agents run in a separate coordinator process with a local command runner; a viewer for a remote screen; the page is handed a start-up snapshot | Not shown on the web | Row 20 changed in stage 14: attended screen control, one app at a time. The part that fits was built as row 25: tasks that run in the background on the Sullam server. The start-up snapshot is the same idea as A's (section 3). |
| 10 | Window safety | R: 8 windows, every one isolated with no Node in the page, 7 of them sandboxed (name count); the tool found 2 bridges with 66 members and 1 sender check | Not shown on the web | Confirms row 21. |

Example apps to show when pitching, for personal use and for business, are in section 5 of
`research/reference-apps/mobbin.md`.

## 3. Where this changed the plan

- **Activity keeps its name.** The plan proposed "Inbox"; neither app uses an inbox, and Activity also lists running and finished work.
- **The permission control stays visible** in the box row (row 6) instead of moving wholly into the `+` menu.
- **Projects** (row 4) was the largest gap left. It was outside the plan and was added after it, on 15 Nov 2026.
- **Ideas noted, not built.** The owner kept the approved plan on 13 Nov 2026. Five ideas from the wider set stay as reference in section 4 of `research/reference-apps/mobbin.md`: a "Customize" sidebar link for skills, memory and connections; a "Needs you" group at the top of the history; a chip for Work mode; a row of templates on the Workflows page; a one-screen first-run setup.
- **A small idea for later:** A's main process hands the page the sidebar's first contents at start-up, so the list is drawn at once. Sullam's sidebar asks the server after it opens (`web/shell/History.tsx`); keeping the last list for the next start would do the same.

## 4. What sets Sullam apart (keep it)

The three apps are assistants for one person or for a developer. None offers: desks a team shares,
approvals that climb a ladder as trust is earned, a tamper-evident ledger, Arabic-first right-to-left
screens, or packs that add an organisation's workflows and systems. Sullam now opens like those apps
and keeps these underneath; they appear when a team, a pack or a connected system exists.
