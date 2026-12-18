# Sullam guide

What each part of Sullam does and how it behaves. To install and configure it, see
[INSTALL.md](INSTALL.md); for a guided tour, see [DEMO.md](DEMO.md).

## Overview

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
mention them (see [MODELS_ADMIN.md](MODELS_ADMIN.md)).

When a person corrects the agent, Sullam turns the correction into a **lesson**. The lesson is
tested against past cases, approved by two people and tried on a small sample before it goes live.
Every step is written to a tamper-evident **ledger**. Sullam is also proactive: it watches what it
was asked to watch, prepares what it is allowed to prepare, and tells each person what it noticed.
How much initiative it takes is a setting: **Off**, **Suggest** or **Autonomous**.

Sullam works with whatever AI is already there: the big cloud models, any model server with its
own API, and other agents. It reads scanned documents and recordings on its own server, so a photo
or a voice note can be searched and cited like any other file. Settings → Models names the built-in
connection in the reader's language. The English name stays the same.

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

See [PACK_FORMAT.md](PACK_FORMAT.md). `node scripts/lint-pack.mts packs/<pack>` checks a pack before it is
installed: every file parses, every reference resolves, and every label has English and Arabic.

**Sample packs.** `packs/demo-municipal` shows a filled-in installation: a fictional municipality,
"Wadi Al Noor Municipality / بلدية وادي النور"; all names, records and documents in it are invented.
`packs/starter` is the empty starting point. A pack made for one organisation stays on the computer
that builds for it: every folder in `packs/` other than these two is git-ignored, so it never enters
this repository. With such a folder in place it starts like this, and `npm test` walks it too
(`npm run test:core` runs every check that needs no such pack):

```bash
SULLAM_PACK_DIR=packs/<pack> SULLAM_DATA_DIR=./data-<pack> PORT=4320 npm start
```

**Apps** (modules) are added from **Apps** in the product. For example, the CRM app is not
installed at first, so the Investment desk starts empty until Aisha installs it. Each record type
an app brings automatically gives the agent tools to search, read and update those records under
the same permissions as a person.

**Workflows** run on a schedule or when a record changes, with the same approvals and ledger.
Schedules, quiet hours and the usage day follow one office clock: Asia/Dubai in the Docker image, or `SULLAM_TIMEZONE` / `timezone` in the settings file. A slot missed while Sullam was off is recorded and the owner is told. A workflow can ask to run that one slot instead, and a goal that has already run is run once for it.
A department builds one in the step editor or describes it in a sentence, in English or Arabic.
The menu beside the sentence says how sensitive it is (Internal unless chosen, never above your
clearance), and the same holds when you describe an app: only a model allowed that class drafts it,
a sentence with personal data in it is raised as a message is, and with no such model Sullam's own
rules draft it on this server.
Steps include checks, field changes, notes, letters, waits, reminders, agent work, webhooks and
**sign-offs**: one approver, everyone, or one after another, with a deadline and an escalation
contact. Any step can run "only when" a condition holds (for example, over AED 5,000). Running
cases stay on the version they started with. A sign-off covers the figures its approver saw: the
fields on the card and those its condition reads (the record's amounts when the card shows none).
If one of them is changed afterwards by anyone but the workflow itself, the earlier sign-offs are
void, the record and the Ledger say what changed and who changed it, and the sign-off starts again.
A sign-off that covers an amount follows the four-eyes rule unless it says otherwise and gives a
reason. The person who raised it, the person it is for, anyone who changed the amount or the bank
details, and anyone who signed an earlier step are not asked. When nobody else can sign, it goes to
the escalation contact, or it stops and says so. Workflows lists where one person held both duties.

## Assistants (always on)

**Assistants** are listed at the top of the sidebar: Sullam itself first, then any helpers, each with
a picture and a dot while it works, waits for the person or has said something new. They work
without being asked, inside the person's own permissions, and ask before they send or change
anything.

- **One conversation per assistant.** An assistant's page is its conversation and nothing else: the
  person hands it work there, and what it does on its own (a goal, a watch, the phone, a hand-over)
  shows there live, then as its report. A check that found nothing leaves no trace. The assistant's
  name at the top opens its details beside the conversation: how it acts, its goals, its browser
  while it works, its journal and its files. A journal line written after its work read outside
  text waits there for the person's Keep or Drop, and no run reads it until it is kept. A line keeps
  the class of the work that wrote it, shown beside it: a run reads only lines at or below its own
  class, and only for someone whose clearance covers them. Sullam's own details also hold reminders, long work,
  the phone and the rules for adding assistants. The "+" beside "Assistants" adds a helper with a
  name, its one job and a picture; its conversation opens with a one-line greeting.
- **Chat and Work (desktop app only).** Two tabs under Sullam's name at the top of the sidebar.
  **Chat** is a plain conversation with the model: Sullam answers from what it already holds (the
  Library, records, memory, earlier chats) and the web, changes nothing and reaches nothing on the Mac
  (files, apps, the calendar, commands, the screen, its browser). A call started in Chat follows the
  same rule. The sidebar leaves out the assistants, tasks, workflows, desks, activity and apps.
  **Work** is Sullam acting, on the Mac too, each step that sends or changes something still asking
  first. A new message follows the tab; opening a place that belongs to Work switches to Work. The
  web and the phone have no tabs: there Sullam works.

- **Goals.** A standing instruction with a schedule (by hand, every few hours, daily, weekdays,
  weekly) or a watch: a shared folder, or a read-only connector tool such as an inbox or a
  calendar. A watch starts work only when something is new, and the work gets only the new items.
  Starters: a morning brief, new mail, new files in a folder. What a watch finds is kept and counted
  (the same item seen forty times is one item), so nothing is lost while Sullam is paused, busy or
  restarting.
- **Sorting what a watch finds (round 19).** On a goal with "Sort what it finds first" (on for new
  watch goals), each new item is sorted before work starts: **Can't wait** starts at once and reaches
  out, **Today** gets a draft ready and reports as usual, **Can wait** is one line in the morning
  brief, **Set aside** is counted. Code holds the floors: only one of the person's own "tell me more"
  rules, or a time Sullam can read from the item's own fields within three hours, makes something
  Can't wait; words such as "URGENT" are only content. A time within twelve hours is at least Today,
  whatever a "tell me less" rule says. If the sorting answer cannot be read, everything stays Today.
  The rules are the person's own words, on Settings → Reaching you or said in a chat
  (`set_attention_rule`); one offered by work that read outside text waits for Apply. People who had
  watches before round 19 start with sorting only noting what it would do.
- **The morning brief and one follow-up.** The brief (07:30 unless changed) says how many things need
  the person today, each with its reason and "A draft waits for your OK", then what can wait, "Checked
  and quiet: …", "Set aside: N", what could not be read, and yesterday's own work. Something already
  told during the night reads "Told you at 01:05". A quiet day stays in Updates. An item for today
  still unopened four waking hours after the brief reaches out once more.
- **Learning in the open.** Things told carry Useful / Not useful (the bell and Telegram); opening one
  counts as opened, and a day unread as ignored. Five alike from one sender offer a rule that changes
  nothing until the person taps Apply. A weekly review in Updates (Friday 16:00 unless changed) says
  what was told and how useful, what was set aside, what was asked and how it ended, and the rules on
  offer. Settings → Reaching you shows the history with its reasons, and an assistant answers "why
  didn't you tell me about …?" from it (`attention_log`).
- **Router, workers, watchdog.** Every start (schedule, watch, phone, "Run now", a task handed
  over from the box) becomes a ticket with a frozen brief. At most two run at once per person, each
  in its own background task. Every minute the watchdog stops work that runs over its time, makes no
  progress for 12 minutes or repeats the same step, and starts work cut off by a restart once more.
- **Needs you.** An assistant's approvals and questions are cards in its conversation, answered there; a
  run that did not finish offers Try again and Set aside on its own line. A card says what will
  happen and whether it can be undone, why now (the person's request, or the goal and what its watch
  found) and what the work read before it. A step that would send a card number, a bank account, an
  ID number, a password or a key outside always waits for the person, at any level, and so does a step
  that touches one of their own "off limits" lines (Settings → Tools and access, changed at the Mac
  only). A reply approved more than ten minutes earlier is not sent if the sender wrote again since.
- **Reach on the phone.** The person makes their own Telegram bot, pastes its token and sends the
  pairing code. Reports arrive there; approvals come with Approve and Decline buttons and show the
  message or the input first (anything too long to read there, or hidden by "Hide details", can only
  be declined there); a message to the bot is answered and kept in a "Telegram" chat; `/status`,
  `/pause` and `/resume` work. Sending anything outside still asks, wherever the answer comes from.
- **Quiet hours.** Nothing reaches out in the person's quiet hours except what they asked for in the
  last 30 minutes and an item their own rule marked "even at night" raised to Can't wait with a
  checked time. Requests for an OK and questions wait for the morning.

## Proactive Sullam

Each desk can have **watches** (`watch/<desk>.yaml` in the pack): deadlines about to lapse,
applications missing a document, sign-offs waiting too long, unusual volume and similar. A watch
either tells people (`notify`), prepares an action and asks (`ask`), or does it up to its ladder
rung and reports (`do`).

A change to one record runs the watches that read that list. A watch about one record reads that
record, so its finding appears or clears, and the others stay. A watch about the whole list, such
as a decision limit or a week's volume, still reads the list. **Run every watch now**, and switching
Proactive Sullam back on, queue the watches and return at once; the page updates as each one finishes.
The first round, when Sullam opens, still finishes before it answers anyone.

- **Morning briefing.** Every weekday at 07:30 each person gets "Needs your OK", "Done for you" and
  "For your information", plus a heartbeat line. Only high-severity findings may interrupt between
  briefings, never during the person's own quiet hours (Settings → Reaching you, 22:00–07:00 unless
  they change it) and at most as many times a day as an administrator sets (three to start with).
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
  learns from. A letter keeps the class of what it was written from: its card, the desk's outbox and
  the record's messages show the highest of its record's class and its work's, so a letter about a
  Confidential record is marked Confidential wherever it waits.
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

See [PACK_FORMAT.md](PACK_FORMAT.md) for the watch format and [RESEARCH_NOTES.md](RESEARCH_NOTES.md) for the research behind
it (Meta Muse, ChatGPT Pulse, OpenClaw heartbeats, Grok Automations, ambient agents).

## Memory

Sullam keeps a short list of notes about each person between conversations (Memory in the left
rail). It is small on purpose: one sentence per note, read at the start of every conversation.

- **Saved when asked.** "Remember that I prefer short answers" saves one note, with a link back to
  the conversation it came from. "What do you remember about me?" lists them and "forget …" removes
  one for good, once Sullam knows exactly which: when more than one note could be meant, it lists
  them and asks, and it removes none on a few shared words. Notes can also be added, edited, pinned
  and removed on the page. A forgotten note's words also leave the work that copied them (the step
  that saved it, the memory later work read, and Sullam's replies); the step still shows that a note
  was saved and forgotten. The person's own messages stay as they wrote them until they delete the
  conversation. Restoring an older backup keeps a forgotten note forgotten; the backups made before
  it still hold it until newer ones replace them (Sullam keeps the newest seven by default).
- **About you.** A free-text brief the person writes. Sullam reads it first.
- **Memory review.** Sullam re-reads recent conversations next to what it already remembers and
  proposes changes: merge two notes that say the same thing, replace a note when something newer
  was said, add something said but never saved. Each change shows its reason and the person's own
  words. Nothing changes until the person ticks what to keep and applies it, and an applied review
  can be undone. A review runs when asked, or overnight (02:00 to 05:00) after a day with new
  conversations. Overnight is a per-person setting: **Ask me** (default), **Apply**, or **Off**.
  A review reads only the conversations and notes the person's clearance covers, and is sent to a
  model at the highest class among them that a model allowed for the person may take. Anything above
  that is left out, and the review says how many. A note it writes takes the highest class of the
  notes and the conversation it came from, and its Ledger line records the class it was read at.
  The review reads only the person's own lines of each conversation, not Sullam's replies or what a
  routine or another program sent. A merge uses only the words of the notes it merges, and an add,
  a replace or a retire quotes what the person said. A change to a pinned note or an instruction,
  and a retire with nothing the person said behind it, start unticked with the reason beside them:
  they happen only if the person ticks them, and with **Apply** such a review waits for the person.
- **Shared notes.** In a team installation an administrator keeps notes and a brief that every
  conversation reads ("We close the books on the 25th"). Personal notes are never visible to
  anyone else.
- **Sensitive details.** A note about health, religion or belief, ethnic origin, political views,
  sexual life or biometrics is not saved, from a conversation, the Memory page, "About you" or the
  memory review, unless the person turns that kind on under Sensitive details on the Memory page;
  such a note then shows a lock with its kind. ID and passport numbers, visa or immigration status
  and criminal records are never kept.
- **Nobody present.** A workflow step whose answer reaches other people (on a record, written into
  one, or sent on by a later step to anyone but its owner) reads only the shared notes, never its
  owner's own notes, brief or conversations, and saves nothing. A task a person scheduled for
  themselves reads their memory, but a note it saves waits under To review, and it forgets nothing.
- **Class.** A note keeps the class of the work it came from. One saved in Confidential or Secret work
  waits under To review, marked with its class, until the person keeps it; then it is read only in
  work at that class or above, and only for someone whose clearance covers it. Asked what it
  remembers, Internal work says how many notes are kept at a higher class, not what they say. The
  Memory page shows each note's class. A class can be chosen when adding a note and changed later,
  never above the person's own clearance, and the Ledger records the change, not the note. Notes kept
  before notes had a class take the highest class of the conversation and work they came from.
- **Limits.** Passwords, keys and card numbers are refused. The Ledger records that a note was
  saved, changed or removed, never what it says. Notes, briefs, an agent's name, instructions and
  journal, and a desk's rules reach the model as plain text: anything in them that reads as a tag or
  as a role ("system:") is written so it cannot start or end a part of Sullam's instructions. Memory
  can be paused; paused memory is neither read nor written. With a connected model the review is written by that model and every proposed
  note must quote the conversation; offline, a built-in reviewer does the same job by comparison.

Memory is separate from **lessons**: a lesson changes how a desk decides and needs testing and two
approvals; a memory note is background about a person and is theirs alone to change.
`scripts/memory-check.mts` walks the whole path.

## Knowledge (the Library)

The Library takes PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), OpenDocument text, RTF,
web pages, emails (.eml), Markdown, plain text, CSV/TSV, JSON, meeting transcripts (.vtt, .srt) and
images (PNG, JPEG, WebP, GIF). Documents can also be imported from a web link (**Library → Add document →
From a link**); the page keeps a note of where it came from and a saved copy. If a file cannot be
read, the sheet says so next to the button, in the reader's language, without scrolling to the end. Spreadsheets open
sheet by sheet, decks slide by slide, and emails show their sender, recipients and attachments.
A Word file keeps the clause numbers Word shows, such as 14.2, 14.2(a), Article 5 and Schedule 1.
Typed numbers do too, including المادة with Latin or Arabic-Indic digits. Asking for a clause
returns that clause, and a term defined in the contract comes with it. Someone who cannot see
the document cannot see the clause.
A message that asks for answers at another address shows that address too.
A long list of recipients is shortened so the message itself stays in view. A forwarded message and a calendar invitation are read, and a part that cannot be read says why. An attachment can be opened on its own. Filing it in the Library or on a record, or turning the message into a record, waits until the person agrees, and the card names the data class.
Each document has a classification level, and search only returns what the person is cleared to
see. The person who added a document, or an administrator, can withdraw it or change who can see it.
Withdrawing removes the file and the text from search. A citation that used it says the document was
withdrawn, and does not repeat the text. Changing who can see it takes effect for search at once.
A document added in one language stays in search when a later version exists in the other language,
and says so. It is not closed on its own. Adding the other language does not close the first.
A new document that cancels, supersedes or amends an earlier circular by its number and year asks
what to do: end the earlier one, make this a new version of it, or leave it, because it is not the
same document. Nothing is closed until that choice.
Search combines keywords with
meaning-based (vector) matching, and every answer cites the passage it came from. Clicking a
citation opens the **whole** source in a reading panel beside the conversation, scrolled to the
passage Sullam relied on and highlighted, with Contents, "Back to the cited section" and arrows to
step through the other sources. Records open with all their fields, and recordings at the cited
moment. Desk review sources and briefing rules open the same way. For images, the
optional SigLIP 2 model allows search by description. See [KNOWLEDGE.md](KNOWLEDGE.md) for the model choices
and how to grow this into a vector database.

**Spreadsheets without headers.** When the opening rows clearly contain the same mix of text and
values, the Library can keep the first record and use names such as Column 1 and Column 2.
Grouped Excel headings and recognizable year, month and numbered headings keep their names.
An explicit header helps when all cells are text or the opening row could be read either way.

**Scans and recordings.** Files with no text of their own are read when they are added:

- **Text recognition (OCR).** Scanned PDFs, photos of documents and screenshots are read by
  Tesseract on this server (Arabic and English by default), or by a model that can see. In a
  mixed PDF only the scanned pages are recognised, including a scan that carries a printed footer
  or stamp. Low-confidence pages are flagged, and a file attached to a chat says which pages were
  not read, so the answer is not taken for the whole file.
- **Speech-to-text.** Audio and video (MP3, M4A, WAV, OGG, WebM, MP4 and others) are transcribed by
  Whisper on this server, or by a speech model the organisation runs (vLLM, Speaches) or buys
  (OpenAI, Azure). The transcript keeps its timings, so a citation jumps to the moment.
- **Always marked.** Text read this way says "machine-read" wherever it is shown or cited, with the
  engine and its confidence. Confidential and Secret files are only ever read on this server or
  by a model cleared for them. In a chat, "+" → **Add a sensitive file** marks a file Confidential
  or Secret before it is read, and a file attached in a conversation that already holds Confidential
  material is read at that class. Raising a file's class before you send it reads it again at the
  new class; when no engine may, it goes without the text read earlier.
- **Settings.** Admin → Reading files picks the engines, languages and limits (pages per document,
  minutes per recording), and **Try a file** shows what an engine makes of a sample.

## The chat box, skills and sidebar

- **"/" skills.** A skill is a ready-made way of working: a short template plus instructions, such
  as `/policy`, `/brief`, `/decision` or `/minutes`. The starter pack brings eight for anyone:
  `/summarise`, `/reply`, `/translate`, `/meeting-notes`, `/explain`, `/compare`, `/research` and
  `/plan-week`. Typing "/" lists the skills the person may use;
  one message can use up to three. Packs install the organisation's skills, and people can write up
  to 40 of their own in **Skills**; only administrators can share one with everyone. A skill shapes
  the request and the instructions, never what the person is allowed to do. Sullam proposes a skill
  only from Internal work: a skill is read by work of any class, so what it says must be fit for it.
- **"@" mentions.** A record adds its reference, a Library document is attached, a desk sends the
  job to that desk, and a colleague is named in the request.
- **When a page cannot load.** A page the server refuses, and a request that never answers, say so
  and offer Retry, in the reader's language.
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
  (summary so far, decisions, action items, start a document), or by saying "Sullam, …". A request
  heard while this computer's sound is shared could be anyone on the call, so it waits on screen
  until you press **Run it**; those lines carry a headphones mark. What is said in a meeting is not
  only yours, so its conversation counts as having read outside text: "Always allow" is not offered
  there, and a request said aloud is not counted as your own words. A meeting has a class, chosen
  when you start it (Internal, Confidential or Secret, never above your own clearance) and shown
  beside its name: only models allowed that class hear it, write its notes and answer in it. If
  none is set up, Sullam says so and you can write the notes yourself. The class can be raised from
  the meeting page, never lowered; the activity record notes starting, raising, the notes being
  written and a refused model by class and by where the model runs, never what was said. When it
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
- **Deleting a conversation.** "⋯" → Delete removes it for good, with its side chats, the copies kept
  from before edits, and its notifications. On a personal installation the files attached in it and
  the work behind its answers go too, except what a branch made from it still shows. Activity keeps a
  one-line record of each action taken, such as what was sent and what was agreed to or turned down,
  and those lines cannot be changed afterwards, so they stay. The lines that say a piece of work
  started or finished name its kind ("a request in a conversation"), not the words of the request;
  Activity shows the request's title beside them only while the work itself is still there. On a team
  installation the record of the work stays in Activity and the Ledger for whoever must answer for it:
  which tools ran, who approved them, and the size of what each was given, not the words. A step that
  saved a note, wrote a file or drafted a message no longer holds or quotes them, as when old work's
  step details are trimmed after 30 days.
- **Bringing your chats in, and taking them out.** Settings → General → Bring your chats takes the
  export ChatGPT or Claude sends you (the .zip, or the conversations.json inside it, up to 50 MB unless
  `maxChatImportMb` says otherwise). Each conversation comes in as one of yours, with its title and
  dates and a mark saying where it came from, holding only what you and that assistant said along the
  branch you left it on. You choose how sensitive they are, never above your clearance. Sullam reads
  them as background, never as your request or as its own answers: a step you ask for in one still
  waits for you, and memory does not learn from them. The same file brought in twice adds nothing.
  **Remove this import** deletes what one import brought in (a branch you made from one stays); it
  goes a part at a time, so Sullam keeps working meanwhile, and one Sullam starts work in while it goes
  stays until you remove the import again. One import per person, brought in or removed, runs at a time. **Download your
  chats** saves all of your conversations as one file that another Sullam can bring in, as sensitive
  as they were. Conversations you brought in are yours alone: an administrator who opens one or asks
  for its files gets "Conversation not found", and following it live shows nothing. Sullam's own work in them stays in the
  job records, approvals and the ledger.
- **Work that finishes properly.** For work with a clear finish, the plan states it ("Done when").
  Before the answer is shown, a separate model call checks it against those points; a missing point
  that more work could meet goes back for one more round, and anything still missing is listed under
  "Not finished yet". A point only you can supply (a signature, an approval, a sign-in) is not sent
  back: it is listed under "Needs you" straight away. Work
  that reaches the step limit offers **Continue**, which carries on with the same plan. Work cut off
  by a restart carries on when Sullam starts again: nothing is approved or done twice, and an action
  that may already have happened is asked about.
- **The web.** Sullam searches the web for news, prices and anything outside your own files, opens
  the best pages and cites them like any source. It searches with the model the chat runs on (an
  API's own search, or the signed-in AI app on this computer), then any other model that can, then a
  search key (Brave Search, Tavily or your own SearXNG server) under **Settings → Tools and access**.
  There an administrator can also take **Search words only from what people type**: a search Sullam
  wrote then waits for the person's OK, and only the search before answering, made with the words of
  their own question, goes without one. Only the search words and page addresses leave the computer, and never from a conversation that
  holds confidential material. Once a conversation has read outside text, search words that carry
  names or numbers from what else Sullam read there (a Library document, a record, a file, a note),
  and from neither you nor the web, wait for your OK on a card that shows the words, and so do search
  words holding an address from nowhere. Every search that goes out is in the Ledger, with its words,
  the engine that received them and the class of the work. For a question about something current,
  Sullam searches with your question's words before the model starts, and the step says "Searched the
  web before answering". Turn that off with **Search the web first** under **Settings → General**;
  **Web** on a message still searches first.
- **Your folders.** In the desktop app, share a folder (**+ → Share a folder…** or **Settings → Tools
  and access**) and Sullam lists, finds and reads the files in it: PDF, Word, Excel, slides, images,
  recordings and text, cited like any source. It saves, changes or moves files there only when you
  approve each change, after showing the text before and after, and keeps the earlier version. Key
  and password folders, system folders and Sullam's own data are never opened.
  A change to a file that other programs run by themselves (a folder's `.envrc`, an editor's tasks,
  git and CI hooks, `package.json`, Python's start-up files, login items) always shows a card, even
  with "Always allow" for file changes.
- **Files.** Ask for a Word document, an Excel workbook (with formulas), a web page, a drawing, or a
  Markdown, CSV or JSON file and Sullam makes it in the conversation. The file shows under the answer:
  **Open** previews it (a web page or drawing runs in a closed frame), **Save as…** keeps a copy, and
  in the desktop app Sullam can save it into a shared folder once you approve. It never replaces a
  file that is already there. A file takes the class of the work that made it, and its Library copy
  keeps that class. In an Excel workbook, amounts and dates written the usual way ("AED 45,000",
  "١٬٢٥٠٫٥٠", "15/12/2026", day first) are real numbers and dates that add up, shown as written.
  In a Word file, and in an answer, a date, a phone number or an ID written inside Arabic text stays
  in the order you wrote it.
- **Working things out with code.** For totals, statistics, a chart or a cleaned-up table, Sullam
  writes a short Python or JavaScript program and runs it on your computer in a closed box: no
  internet, it sees only its own folder, and it stops after a minute unless it asks for longer. It
  shows you the program first; **Always allow** stops the asking, and Settings → Tools and access
  turns that back. What the program writes comes back as files under the answer. In a conversation
  that has read text from outside (a web page, a connected app), Sullam asks again even where you
  chose Always allow, and the card says what was read.
- **Connectors on this computer.** In the desktop app, **Settings → Connections → Add** takes a
  connector that runs on your computer (an MCP server started by a command such as `npx -y <package>`)
  or one on the web. Paste the JSON block from its instructions, or type the command and its
  variables. Sullam starts it with only what a program needs and its own variables (none of Sullam's
  keys), lists its tools with a risk level, asks before any tool that is not marked as only reading,
  and stops it after 10 minutes unused. **Always allow** lasts only while what it was given for holds:
  when an administrator raises a connector's risk, or lowers your roles or clearance, Sullam takes it
  back and asks again, and a tool that sends outside asks every time, so its card does not offer it.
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
  characters. A long file attached to a question is read selectively: the opening, the parts
  that match the question, and an even spread. A request to translate, proofread or reformat a
  long file is read from the start, in order, and the answer says which parts were left.
- **Images.** A model that can see (Claude, GPT, Gemini, Grok, or a vision model on the client's
  own servers) looks at photos directly. The offline demo model says that it cannot.
- **Links.** Sullam fetches the page or file itself. Addresses inside the organisation's network
  (this machine, private ranges, cloud metadata) are refused unless an administrator lists the host
  in `SULLAM_LINK_ALLOW` (`linkAllow` in the config file). Every redirect is checked again, and
  fetches have size and time limits.
- **Privacy.** Only the person who added an attachment can open it. Each attachment carries a
  classification (people cannot mark above their own clearance), and a confidential attachment
  moves the whole job to the models allowed for confidential data. The conversation keeps that
  class: its next messages, work handed from it to another assistant and a mission started from
  it all start there, and its reports coming back keep it there. Adding, reclassifying and
  filing attachments are written to the ledger, and the proof pack lists what was attached.
- **Keeping it.** **Add to the Library** files an attachment as a document, for the person only or
  for everyone, in the file's own language.

## Connecting a system you already run

Sullam works in the systems an organisation already has, so nothing is rebuilt or migrated. This
is the first of the two ways in; the second, building a new system on Sullam as a pack, is in
"How it is customised".

1. **Connect** (Admin → Connected systems → Connect a system). Give the address of the system's API
   description (OpenAPI 3 or Swagger 2, as a link or pasted text). Sullam lists the operations it
   found, each with what it is taken to do (reads, changes data, reaches people outside) and why: a
   GET reads unless its name says it changes something (cancel, delete, approve, send, pay…), any
   other method changes. The administrator can change that for each operation, now or later on the
   connection, and each change is written to the Ledger with the old and new value. A description
   may mark an operation with `x-sullam-risk: read | write | external`. It may always make an
   operation stricter; a description the administrator pasted may also make it looser, but one
   fetched from a link only suggests that, and the operation counts as a change until the
   administrator accepts it. "May only read" keeps every operation that changes off, and Sullam
   gets no tool for it until it is lifted. The administrator switches on only the operations Sullam
   may use. The key is stored encrypted on this server and is never
   shown to a model. It is only ever sent to the address it was typed for (scheme, host and port).
   Connecting a description with the same name again replaces the connection only after the
   administrator confirms it, with the address it has now shown beside the new one; if the address
   changes, the key is asked for again, and the Ledger entry lists the old and the new address.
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

   Only the origins named in `SULLAM_EMBED_ORIGINS` (`embedOrigins` in the config file) may show
   the panel. On a different site in production the panel needs single sign-on and a session cookie
   the browser will send across sites (`SameSite=None; Secure`, https on both sides).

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
  (or with `SULLAM_MCP_LOCAL=1` or `mcp.local: true`), on connectors that run on the same computer. It also exposes its
  own tools to other agents (Bearer token).
  - Each connector, and each live connected system, is **cleared for** a data class: Internal unless an
    administrator chooses Public or Confidential (Settings → Integrations, Settings → Connected
    systems). Secret material never leaves through an integration. In work above that class its tools,
    its document reader and the system's operations are refused before anything is sent, and the
    Ledger keeps the refusal. In Confidential work with a connector cleared for Confidential, Sullam
    asks every time, names the class on the card, and offers no "Always allow". A live call for a
    record above what the system is cleared for is held, whoever or whatever asks for it, and a
    workflow's web call holds any record above Internal by the same rule. A draft Sullam writes into
    a mail account signed in inside Sullam carries Internal material at most; Mail on the Mac is the
    person's own app.
  - What a connector says about its tools is kept as it was when the connector was first connected:
    each tool's name, description, input and marks. When the connector later lists a tool that is
    new, or no longer as it was, Sullam does not offer that tool until an administrator approves it
    under Settings → Integrations. The page shows what changed and flags words that read as
    instructions to the agent. Approving a changed tool takes back the "Always allow" people gave the
    old one. A declined tool stays off until the connector changes it again, and the Ledger keeps
    each step.
- **A2A server.** Sullam publishes an agent card so other agent systems can hand it work. That work
  runs as a job for the token's owner, and is never passed on to another outside agent. It belongs to
  the token that sent it: a `contextId` is accepted only for a conversation that token started (any
  other, or an unknown one, is refused and nothing starts), `tasks/get` and MCP `job_status` find only
  that token's work, and an answer stays in Sullam when anything in its conversation is above what
  Sullam shares with outside agents. A follow-up that names a finished task is told to send a new
  message with the same `contextId`, and `ListTasks` lists the token's own tasks (newest first, 1 to 100 a page, by
  conversation or state) so an agent can find one again.
- **Outbound webhooks.** Off by default.

Every tool call, whether made by a person, by Sullam's agent or by an outside agent, passes the
same permission, data-class and approval checks.

## Security model

- Roles and clearances decide what each person sees. The agent never sees more than the person it
  works for. When an administrator lowers someone's clearance, their own conversations, meetings,
  work and made files above it close to them too: listed by class alone ("A Secret conversation"),
  not found by search, not opened, continued or copied. An administrator cleared to it can still
  read it.
- Each piece of work has a data class, and only models approved for it are used. Sullam raises it
  by itself when it sees personal data: an Emirates ID, Saudi ID or iqama, passport, IBAN or card
  number (each only with its check digit right), a list of many people's contacts in what you send,
  or mail its sender marked confidential («سري»). It looks in what you type and attach and in what
  every tool brings back, before the next model reads it. With no model approved for the new class,
  the work stops and says why, and nothing is sent. A pack can tune this (`docs/PACK_FORMAT.md`, What
  raises the data class).
- Risky actions, such as sending, paying or deleting, always stop for an approval card. The
  approver sees a preview and the evidence first. A letter, a saved file and a short program name
  what they will do in the reader's language. Only the person the card is assigned to (or
  someone in the role or desk it names) can answer it, and only the person whose work it is
  answers its questions. An administrator sees that a card waits and for whom, not what it would
  do, and can stop the work.
- API keys, client secrets and custom header values are encrypted at rest. The browser only
  ever sees the last four characters of a key, and only the names of headers.
- The ledger is hash-chained, and auditors can verify it. An entry about something above a reader's
  clearance (a Secret document, a Confidential record, a file or page from Confidential work, the
  start of a Secret question) shows them who did it, when, its kind and its class, and nothing it
  names; the same holds in its CSV export and as entries arrive live. Someone cleared to it sees it in
  full. A change to a record is written with the fields that changed, never what was typed into them;
  the record's own history keeps the values.
- **Admin → Emergency stop** stops every agent from changing anything, at once. While it is on,
  Sullam reads only what it holds and what is on this computer (the Library, records, memory, earlier
  chats, shared folders, the person's own apps on this Mac); the web, Sullam's browser, connected apps,
  live systems and outside agents are not reached. A card that was
  already waiting cannot be approved while the stop is on (it can still be declined); once the stop
  is released it can be approved as before. **Admin → Reset
  demo** restores the original pack before a new demo.
- Every page carries a strict content policy, and every answer says no sniffing, no framing and no
  referrer outside. Cookies are `Secure` when the public address is https, and expired sessions
  are cleared every six hours.
- Uploaded web pages and other active files always download; they never run inside Sullam.
- Office files are checked before they are unpacked, so a "zip bomb" is refused in milliseconds.
- Live updates only carry topics the person may see, and a slow browser is told to reload rather
  than let the server's memory grow.
- One person can have at most three jobs working at once by default, so nobody can flood the
  models. The refusal is in the reader's language, and it opens the work already going.

See [OPERATIONS.md](OPERATIONS.md) for the details and the measurements.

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


## Known limits

Sullam is a pre-release (0.x). These are the limits known today:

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
  [DESKTOP.md](DESKTOP.md)). Gemini CLI was not installed on the test computer.
- "Continue with ChatGPT" follows OpenAI's preview rules; plan-backed tool calls have not been
  checked against a real sign-in, and a commercial release may need an OpenAI client id.
- Skills are templates plus instructions; they cannot add new tools or permissions.
- Sample records show only their creation in History. Earlier changes, such as a workflow setting
  a status, appear in the run history and the ledger instead.
