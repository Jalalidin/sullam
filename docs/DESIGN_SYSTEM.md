# Sullam colour system

Sullam is installed for many different clients, and each one brings its own brand colour. The colour
system has to look calm and modern with any of those colours, in Arabic and English, in light and dark,
and it must never fail an accessibility check because a client picked a bright logo colour. This note
explains what changed, the rules, and how the system is built.

## 1. What was wrong

The first prototype mixed several unrelated colour ideas:

| Problem | Where | Why it hurt |
|---|---|---|
| Near-black rail (#16191f) beside warm cream paper (#f4efe5) | App frame | Two temperatures fighting; the rail read as a different app |
| Saffron (#c8711f) used for "needs you" counts, the active rail marker and the background glow | Everywhere | 3.5:1 on white, so it failed as text; it also pulled attention away from the brand |
| Saffron icons on black tiles | Apps, Routines | The yellow-on-black pairing the UAE Design System lists as a wrong combination |
| Red "Urgent" pills for things that were only due soon | Morning briefing | Red lost its meaning as "stopped or failed" |
| Purple for information | Learning, info notes | A fourth hue with no link to the brand |
| A teal-to-orange gradient on the sign-in art; a red tile for every PDF | Sign-in, Library | Decoration that competed with content, and red that meant nothing |
| Grey label text at 3.4:1 on cards | Meta lines | Below the 4.5:1 WCAG AA minimum |
| 74 hard-coded colour values across the stylesheets | All CSS | A client's brand colour could not reach them |

## 2. Principles

1. **Black, white and grey.** Sullam's own look has no hue at all: ink, paper and true greys. Red is
   the one exception, kept for what has stopped, failed or is about to be destroyed. A client may
   supply one brand colour; it then takes the place of the ink in Sullam's identity and of the spark,
   and everything else (tints, the dark theme) is derived from it.
2. **Neutral first.** About 60% neutral surfaces, 30% ink, 10% brand. Build the screen in greys, then
   add colour only where it carries meaning. This is the order the UAE Design System recommends.
3. **Strength means something.** Ink says *act here*, *selected* and *Sullam did this*. The spark,
   which is ink at full strength (the darkest ink on paper, pure white on the black tile), says
   *alive*: Sullam's presence, what is running now, where the keyboard is. Done, waiting and "for your
   information" are greys, told apart by their words and icons; red means the same thing for every
   client.
4. **Never colour alone.** Every status also has a word, an icon or a shape.
5. **Contrast is checked by machine.** Text pairs reach 4.5:1 and marks reach 3:1 in both themes for
   every preset, or `npm test` fails.

## 3. Three layers

| Layer | File | What it holds |
|---|---|---|
| 1. Primitives | `web/lib/palette.ts` → generated `web/styles/palette.css` | Twelve-step scales: `--gray-1…12`, `--brand-1…12`, `--spark-1…12`, `--green-*`, `--iris-*`, `--red-*`, `--blue-*` |
| 2. Roles | `palette.css` (generated from `ROLES` in `palette.ts`) | What components use: `--paper`, `--surface`, `--ink`, `--accent`, `--sullam`, `--spark`, `--attention`, `--ok`, `--danger`, `--info` and their `-soft`, `-line`, `-text` variants |
| 3. Component tokens | `web/styles/tokens.css` | Sidebar, focus ring, selection halo, the black tile, presence, the dawn wash, highlight, shadows and the phone's safe-area insets, all built from roles |

Pages use roles and component tokens only. They never use a primitive step or a colour literal.

### How the scales are made

The engine works in OKLCH, where equal steps look equally far apart (unlike HSL, where yellow at 50%
looks much lighter than blue at 50%). The steps follow the Radix model:

| Steps | Use |
|---|---|
| 1–2 | App and page backgrounds |
| 3–5 | Component backgrounds: normal, hover, pressed |
| 6–8 | Borders and separators, from subtle to strong |
| 9 | Solid fill (the brand colour itself in light theme) |
| 10 | Solid fill on hover |
| 11 | Low-contrast text and icons |
| 12 | High-contrast text |

The grey scale is true neutral: no tint, so the brand never muddies the frame and photographs and
documents look right. The light-theme brand scale is pinned so step 9 is exactly the client's colour.

**Ink and the spark.** A brand with almost no chroma (below `NEUTRAL_C`, 0.02) is ink. Its scale is
grey, and in the dark theme its solid step is the text colour itself, so "Sullam did this" reads as
firmly as a primary button. With an ink brand the spark scale is the grey scale with its solid step
moved to the strongest ink (`sparkScale` in `palette.ts`), and on the black tile it is pure white
(`SPARK_GLOW`). With a client's colour the spark scale *is* the brand scale, so a branded installation
shows exactly one colour.

## 4. Roles and when to use them

| Role | Meaning | Typical use |
|---|---|---|
| `--paper`, `--paper-2` | The page and the rail | App background, navigation rail |
| `--surface`, `--surface-2`, `--surface-3` | Cards and controls | Cards, inputs, hover and pressed states |
| `--ink` … `--ink-4` | Text from strongest to faintest | Titles, body, meta lines, placeholder icons (ink-4 is for icons only) |
| `--line`, `--line-2`, `--line-3` | Borders | Card edges, dividers, strong separators |
| `--accent`, `--accent-ink` | Act here | Primary buttons and the text on them |
| `--accent-soft`, `--accent-text`, `--accent-line` | Selection, "needs you" | Selected rows, counts and unread dots |
| `--sullam`, `--sullam-soft`, `--sullam-text`, `--sullam-ink` | Sullam's own work | Its drafts and actions, citations, the autonomy ladder. Ink by default; the client's colour when there is one |
| `--spark`, `--spark-soft`, `--spark-line`, `--spark-text` | Alive | The top rung of the mark, the orb's ring, a live dot, the step running now, the keyboard focus ring |
| `--attention`, `--attention-soft`, `--attention-ink` | Waiting or time-sensitive | Soft pill with dark text: "Due in 2 days", "Held by the cap" |
| `--danger`, `--danger-soft`, `--danger-solid` | Stopped, failed or overdue | Emergency stop, failed step, overdue |
| `--ok`, `--ok-soft` | Done | Completed steps, "Sent" |
| `--info`, `--info-soft` | Learning or for your information | Lessons, tuning suggestions, FYI cards |

Rules:

- Category tiles (Apps, Routines, Library, desk icons) are neutral grey tiles. Only things Sullam made or did get the identity tint.
- Selected filter chips use the soft tint, not a black fill. A selected option gets the neutral halo (`--select-halo`); the spark halo (`--focus`) is only for the field being typed in, beside its accent border. Keyboard focus is the spark outline from `base.css` (2px, 2px out, or 2px in where a list clips its rows); a component never swaps it for the halo or removes it, so it reaches 3:1 and still shows in Windows high contrast.
- Your own chat messages sit in a grey bubble.
- **The mark sits on the black tile** (`--brand-deep`) wherever it has a background: the orb, Sullam's avatar, the sign-in card. The tile is the app icon in miniature and is the same in both themes, with the top rung in the spark at full strength (`--spark-on-dark`). A mark with no tile uses the surrounding text colour, top rung in `--spark`.
- **The spark is a rung, a ring or something moving.** It is never a button, a badge, a banner or a fill with words on it, and it never sits beside a warning icon, so "alive" cannot be read as "careful". A mark that is switched off or stopped is one flat colour: no spark means not alive. Each stylesheet has a budget of spark uses in `scripts/check-colors.mts`; a new use is added there on purpose, with its reason.
- **The presence in a call** is the black tile grown large, with one of three looks drawn on it:
  Ember (white smoke with a brighter heart), Ladder (the mark, its rungs moved by the voice) and
  Face (white eyes and a mouth). Its colours are read from `--brand-deep`, `--brand-deep-ink` and
  `--brand-glow`, so it is the same in both themes: white on black, brighter where it is most alive
  (the heart, the top rung, the mouth).
- Dark fills are kept only for short-lived toasts and code blocks.
- Waiting, done and "for your information" have no colour: a soft grey pill with ink text, or a small dot beside a word, each with its own icon. Waiting is the strongest of the three (`--attention` is full ink), because it is the one that asks for the person. Avatars are greys too; people are told apart by their initials.
- A link in running text is ink with an underline (`styles/base.css`), since it has no blue to mark it.
- Red is only for stop, failure, overdue and destroying something. "Urgent" that is merely soon is not red.
- Solid danger fills always carry white text.

## 5. Contrast (the default look: ink #191919, black, white and grey)

Printed by `node --import tsx scripts/check-colors.mts --report`; do not type these by hand.

| Pair | Light | Dark | Minimum |
|---|---|---|---|
| ink on paper | 16.99 | 15.15 | 7 |
| ink-3 on surface-3 (faintest text on the darkest card) | 4.95 | 5.56 | 4.5 |
| ink-4 on surface (icons) | 3.36 | 3.63 | 3 |
| accent-ink on accent (primary button) | 17.58 | 15.88 | 4.5 |
| sullam-ink on sullam (what Sullam did) | 17.58 | 15.88 | 4.5 |
| spark on surface (a rung, a ring, a dot) | 17.58 | 14.21 | 3 |
| spark on surface-3 (the tightest pair) | 15.15 | 12.54 | 3 |
| spark-text on spark-soft | 8.04 | 9.55 | 4.5 |
| attention-ink on attention-soft | 15.15 | 11.38 | 4.5 |
| ok on ok-soft | 8.04 | 8.43 | 4.5 |
| danger on danger-soft | 6.81 | 6.99 | 4.5 |
| info on info-soft | 8.04 | 8.43 | 4.5 |
| white on danger-solid | 6.60 | 6.60 | 4.5 |
| the spark on the black tile (icon, orb, sign-in) | 16.48 | 16.48 | 3 |

The colour check covers these pairs and more for all eight presets in both themes, plus white initials
on every avatar colour, a scan for colour literals, the copies of the palette outside `web/`, the
spark budget and a search for tokens that are used but never defined: several thousand checks.

## 6. Client branding

Settings → Branding takes one colour. The screen shows its twelve-step scale, the text colour the engine
chose for it and the contrast it reaches, and a live preview in light and dark before anything is saved.

- **Text on the brand colour is chosen automatically.** White if it reaches 4.5:1, otherwise near-black.
  A client cannot pick a combination that fails.
- **Presets:** Sullam ink (the default, no colour), Lagoon (the teal Sullam wore before 0.6.0), Civic
  blue, Palm green, Maroon, Indigo, Slate and Gold (AE Gold 600, #92722a).
- **No colour stored means the default.** An installation that never chose a colour stores none, so a
  change to the default look reaches it. (Before 0.6.0 the old teal was stored as if chosen; a
  migration removed it.)
- **UAE federal clients:** the UAE Design System says its brand gold #B68A35 must not be used behind
  components, because white on it fails contrast; components use AE Gold 600 (#92722A), which reaches
  4.5:1 with white. Ministries must use the core palette unchanged; authorities may substitute their own
  brand colour at the 600 step. Sullam's Gold preset follows this.
- **Status colours do not change** with the brand, so "red means stopped" holds at every client and
  training material, screenshots and the contrast check are the same everywhere.
- **When the brand shares a hue with a status colour** (Indigo with waiting, Palm green with done, Civic
  blue with learning, Maroon with stopped), the two are told apart by icon and wording, not by colour.
  A later option is to nudge the status hue away from the brand for those clients.
- The browser's theme colour follows the tinted page background of the chosen brand.

## 7. Dark theme

- Dark is not inverted light. Surfaces get lighter as they come forward (paper, then surface, then
  surface-3) instead of relying on shadows.
- Brand and status fills are lighter in dark so they stay visible, and text on them switches to
  near-black where white would fail.
- Soft tints are deep, low-chroma versions of the hue, not transparent overlays, so they read the same
  on any card.

## 8. Changing colours

1. Edit `web/lib/palette.ts` (scales, status hues, roles or presets).
2. Run `npm run palette` to regenerate `web/styles/palette.css`.
3. Run `npm run appicon` if the spark or the icon tile changed: the icons are drawn from the same
   file (`scripts/gen-appicon.mts`, with the ladder's shape in `web/lib/mark.ts`).
4. Run `npm test`. The colour check fails if `palette.css` or an icon file is stale, if any role pair
   drops below its minimum for any preset in either theme, or if a page or stylesheet outside the three
   colour files (`palette.ts`, `palette.css`, `tokens.css`) uses a colour literal. Black in a CSS mask
   is allowed, because there it only sets transparency. It also fails if one of the few pages drawn
   outside `web/` (the welcome window, the launcher on a client's site, the sign-in return page, the
   window's first paint) uses a colour the palette does not produce.

## 9. Desktop chrome

The desktop app reuses every page; `web/styles/desktop.css` only changes the frame, and only when
`html.desktop` is set (by `web/lib/desktop.ts`, when the window bridge exists).

- **Title bar.** A 44 px row (`--titlebar`) runs across every column. It is where the window is
  dragged, and on a Mac the traffic lights sit in it at 16,19 (hidden-inset title bar). Buttons,
  links and fields inside a drag area opt out, or they would not take clicks.
- **Glass on the left, paper on the right.** On a Mac the sidebar is translucent over the
  system sidebar material (`--glass`, `--glass-line` in `tokens.css`), as in the ChatGPT and
  Claude apps. Everything that holds content stays opaque, so documents read as paper.
- **Scrolling pages** get a frosted title strip; full-height pages (conversations, editors) use
  their own top bar as the title bar.
- **Window chrome is not text:** the sidebar header and page titles cannot be selected.
- **Windows and Linux** draw their caption buttons over the top-right corner, so the top bar keeps
  150 px free there.
- **My AI accounts** (personal and prototype use only; never shown on client-facing screens) uses
  provider cards (`.subs-card`): a mark, the provider and its maker, one
  main action and a short honest note. "Continue with ChatGPT" is a full-width ink pill, the one
  filled button on the screen; other providers offer a quieter "Use it" row and an API-key link.
  Provider marks are tinted from the palette, not copied from vendor logos.
- **The welcome screen** (`desktop/welcome.html`) is outside the web app, so it repeats the ink, paper
  and spark colours from the palette rather than reading `tokens.css`. The colour check keeps the
  copies in step.
- **The app icon** is the ladder on a black tile with the top rung in the spark: `desktop/assets/icon.*`
  for the Mac, `web/public/` for the browser tab and a phone's Home Screen. All of them are written by
  `npm run appicon`; none is edited by hand. At 16 and 32 pixels the rails are left out and every bar
  sits on whole pixels.
- **Quick ask** (`web/shell/Quick.tsx`, `quick.css`, the window in `desktop/main.mjs`). A small
  box that opens over any app from a global shortcut (default ⌥⇧Space; changed or switched off in
  Settings → General) or from the menu-bar icon. Its window has no frame and is see-through, so the
  card is all there is to see: the chat box with its usual row, and a 36 px foot (the mark, "Open
  Sullam", Esc). The window is taller than the card so the box's menus have room to open
  downwards. Sending opens the main window on the new chat; Esc or a click beside the card puts
  it away. Opened in a browser as `/#/quick` it sits on the normal paper background.

## 10. Home, sign-in and the chat box

- **Dawn wash.** Home sits on one soft radial wash (`--dawn-1` in `tokens.css`): a pale tint of the
  spark, top left. It is mixed from the palette, so a client's brand colour changes it too, and the
  dark theme uses a quieter mix. Content cards stay opaque on top.
- **Home layout.** Home is the new-chat screen and nothing else: the greeting with the Sullam orb,
  one quiet line when something needs the person or is running (it links to Activity), a small
  Chat | Work switch (Chat by default; Work changes the box's hint to what Work can do), then the
  chat box at the centre. Under it: up to four chips (one suggestion from the work waiting, then
  skills). With no model connected, one line under the box says so and links to Settings. The
  briefing and the Needs you / Running / Recent lists live on the Activity page. On a phone the
  chips become one row that swipes sideways.
- **Sign-in.** One card: logo, organisation, one primary action. The demo account list opens
  inside the card (`.acct-pop`), with two-line rows (name; title and language) and only the
  data-class chip on the right. No list of people on the page itself.
- **Chat box.** A rounded field with one bar under it: "+" on the left, then the model and
  thinking picker, the microphone and send on the right. The desk is chosen in the "+" menu and
  shows as a chip in the bar only while it is on. Answering only is not a switch in the box: in the
  desktop app it is the Chat tab at the top of the sidebar. The same box is used on Home,
  in a conversation and in the quick-ask window. Skill chips sit above
  the text. Menus open **downwards on Home** (the box is near the top) and **upwards in a
  conversation** (the box is at the bottom), and every dropdown measures the room left in the
  window and scrolls instead of running off screen.
- **Quick and Thinking.** The model menu starts with two rows: Quick (a bolt; "Answers at once", the
  small model's name) and Thinking (a brain; "Thinks first", the model and effort). With Quick on, the
  chip in the bar says "Quick" instead of the model's name. Choosing a model or an effort below them
  means Thinking. A phone starts on Quick. On a phone the menu opens from the end of the box.
- **Sending.** The message appears in the conversation the moment it is sent, at 70 % opacity until
  Sullam's own copy arrives; the box empties at once and gets the words back if sending failed.
- **Thinking shown.** A model that shows its thinking puts its latest sentence in the work line, in
  italic ink-3 with no shimmer, until the answer starts.
- **Web.** "Search the web" sits in the + menu; while it is on, a "Web" chip with a
  globe shows in the bar, like the other chips, and it switches itself off once the message is sent.
  On a phone the bar's gaps are 4 px so a chip, the model button, the microphone and Send share one row.
- **Reaching you.** Settings → Reaching you opens with the rule as five numbered lines and today's count
  under them, then the settings, then one row per way of reaching the person. The approval card of a
  request that will lapse adds a quiet line with an hourglass: "Waits until Tue 14:30; not done if nobody
  answers by then"; once lapsed its head reads "Not done: nobody answered in time".
- **Home on a phone.** A smaller greeting, then under the message box: "Needs you" (the cards
  themselves, three at most, then "All"), "Your agents" (each agent's initials on its own tone, the
  name, what it is doing or what it last said; while it works a ring turns slowly around its face) and
  "Recent" (each chat's icon on a soft round tile, its state as a dot: ink for waiting on you, the live
  dot while working, a grey dot for an unread answer, and a bolder title when unread). Section titles
  carry their counts. Each section is one filled card with rounded corners; rows are 62 px high and
  the line between them starts after the icon.
- **A message that waits.** A grey line above the box's bar, one per message. Sent while Sullam works:
  a clock and "Sullam reads this at its next step" (it joins the work), "After your answer above" (the
  work waits for an approval or a question), or "Sends when Sullam finishes" (files, a skill or other
  settings start the next piece of work), with Stop and send now and a cross that takes the words back
  into the box. The waiting is kept on the server, so another tab or the phone shows the same lines.
  Sent with the Mac out of reach: a plug and "Not sent yet: your Mac cannot be reached".
- **An addition in the conversation.** A message that joined the work shows as the person's bubble
  after their request, and the work and answer follow it: request, addition, work, answer.
- **Sources under an answer.** When an answer used the web, its button names the first two sites and
  how many more ("reuters.com · u.ae · +2", left to right in any language) with a globe; otherwise it
  counts sources with the library icon. Either opens the list.
- **Menus.** Grouped rows with a 30 px icon tile, a title and one line of help; headings in sentence
  case, not capitals. Danger actions (Archive) are red text only, last, after a divider.
- **Sidebar.** There is one sidebar and no icon rail (`web/shell/Sidebar.tsx`; the reasons are in
  `docs/REFERENCE_APPS.md`). Top to bottom: the Sullam presence and the fold button; New chat;
  Search (⌘K); the links this person has something to open in; the tasks handed to the agent
  (up to five, with "All" after that); the chat history (Pinned, Today, Previous 7 days, Older; a
  branch carries a branch icon); the account and the bell at the foot. Agent, Library and Workflows
  are always linked. Desks, Apps and Activity are linked in a team workspace; in a personal one, Desks and
  Apps appear with the first desk and the first installed app, and Activity is behind the bell and
  Search. The sidebar stays the same from page to page: Library and Workflows keep the chat history
  and put their filters on the page (collections as chips, workflow filters in the list bar). Only a
  desk, an app in a team workspace and Settings replace the history with a list of their own. The
  sidebar folds away with ⌘\ or its panel button, and on a phone it is a drawer. Group labels
  (Projects, Tasks, Today…) are in sentence case at the small size, like menu headings. The selected
  row is a neutral fill a step firmer than hover, with no white pill or shadow, so it always reads
  stronger than the row under the pointer.
- **Projects.** One person's named group of chats and files with standing instructions
  (`web/shell/Projects.tsx`, `web/pages/projects`). The sidebar lists them between the links and
  the tasks (up to five, "+" to add, Rename and Archive in each row's ⋯; with none yet, one quiet
  "New project" row and no heading), and their chats leave the history. A project page has a chat box that starts a chat in it, its chats, an Instructions card
  and a Files card; a chat in a project shows the project as a badge in its title bar. Archiving
  hides a project and keeps everything. Desks stay the team version.
- **Side panel.** One panel on the right of a conversation (`web/shell/Dock.tsx`), opened from the
  two buttons in the chat's title bar. Three tabs: Work (the plan, steps, approvals and proof
  behind an answer), Side chat (a question beside the conversation that stays out of it) and
  Files (attachments and the sources the answers used). Side chat and Files exist only while a
  conversation is on screen and close when it is left; the panel stays open when moving between
  conversations. It is 372 px wide (420 px on wide windows), lies over the page below 1120 px and
  fills the screen on a phone.
- **Agent page.** `/agent` is the new-chat layout with a task box: a heading, one line of help, the
  box, the things the agent can use (each opens where it is set up), then the tasks grouped by
  Needs you, Working and Finished. A task opens as a conversation with a "Task" badge.
- **Workflows page.** `/routines` uses the Agent page layout (`web/pages/routines/RoutinesList.tsx`):
  a heading, one line of help, one box to describe a workflow in a sentence (Enter sends), and up to
  four chips after "Start with" (ready templates not yet added, then example sentences). The drafted
  steps appear under the box with Discard and "Save as draft". The workflows follow as one bordered
  list grouped by Needs a look (last run failed or stopped, or a run waiting mid-way), On and Off;
  each row has its icon, name, one muted line and its switch. Groups replace status filter chips;
  a filtered link shows one removable chip, and a run count appears only once there are runs. A
  workflow's own page has one labelled button (Publish, Turn on or Pause); Edit and Dry run are icon
  buttons, Run now is in the ⋯ menu, and the Check card is left out when there are no conditions.
- **Settings.** One place, opened from the account menu (or ⌘, in the desktop app). The sidebar
  shows Back and the settings list in four groups: You (General, My AI accounts, Memory, Skills),
  Assistant (Models, Reading files, Proactivity, Rule settings), Connections (Integrations,
  Connected systems, Outside agents, API tokens) and Workspace (Overview, People and roles,
  Sign-in, Branding, Emergency stop, Ledger). A person sees only the sections they are allowed to open. Old `/admin/…` links still
  work.
- **Client-facing words.** Screens a client sees never name outside AI vendors. Models appear under
  the names the administrator chose ("Auto", "Sullam Demo"); vendor names appear only in Settings →
  Models and in the personal My AI accounts screen.

## 11. Page rules

Seven rules every page follows. A change that breaks one needs a reason written beside it.

**Scales, held by `scripts/check-style.mts` (stage 9D):**

- **Corners:** `--r-2xs` 4, `--r-xs` 8, `--r-s` 12, `--r` 16, `--r-l` 24, `--r-pill`; also 0, 50% and
  inherit. No corner in pixels.
- **Spacing:** `--sp-1` 4 to `--sp-7` 48 (4, 8, 12, 16, 24, 32, 48). New rules use them.
- **Screen widths:** max-width 560 (phone), 720 (narrow), 980 (the panel lies over the page, the
  sidebar becomes a drawer) and 1120 (wide layouts fold), min-width one more; one very wide rule at
  1500. Container queries are separate.
- **Inline styles:** only for values worked out while drawing (a width in per cent, a colour from data).
  Each file is held to its count in `scripts/style-limits.json`; Settings stays under 30 in all.
  `styles/base.css` has the small helpers (`min-w0`, `block`, `wrap-any`, `self-start`, `scroll-x`, …).
- **One filled button** (`.btn.primary`), **one error component** (`LoadError`; `ErrorNote` is its
  one-line form), and tab rows and segmented controls move with the arrow keys.

1. **One type scale** (`--fs-*` in `tokens.css`): 12.5 small, 14 body, 15.5 reading text, 20 title,
   28 display, plus 11 for capital labels and counts in badges. Code is sized relative to the text
   beside it, and headings inside an answer or a library document are relative to that text. The
   sign-in headline is the one larger size.
2. **A border means "act here".** The chat box, a decision card, a list of rows, a form. Notes,
   numbers and explanations are separated by space, not boxes (`.admin-callout.plain`, `.act-stats`).
3. **Row actions are icons with a tooltip** (Copy, Test, Open in the panel). A page has at most one
   labelled main button, in its header.
4. **Every header is the same** (`PageHead` in `web/ui/index.tsx`): title, one line that says what
   the page is for, the main action on the far side. Numbers under a header show only when there is
   something to count.
5. **An empty page is one sentence and one action**, without a frame around it.
6. **Motion marks a change of state** and lasts 140 to 200 ms. Nothing moves on load, and nothing
   moves when the system asks for reduced motion. Two things are allowed more: a surface that crosses
   the screen (a bottom sheet, the menu drawer on a phone) may take up to 280 ms, with no bounce; and
   something under a finger follows the finger. That last one is the only use of the Motion library
   (`web/ui/phone-sheet.tsx`), and it is fetched on a phone only. Everything else is plain CSS.
   A scroll that a script starts takes its behaviour from `scrollBehavior()` (`web/lib/viewport.ts`),
   which jumps under reduced motion; check-style fails `'smooth'` written anywhere else.
   One thing moves all the time, on purpose: **Sullam's presence during a call** (`web/voice/presence/`).
   It is the only frame loop in the app. It moves because a voice is moving it (springs and
   attack/release followers in `web/voice/dsp.ts`, never a fixed animation), it breathes slowly when
   nobody speaks, it runs only while it is on screen and the page is visible, and under reduced motion
   it shows one still picture per moment whose brightness alone follows the voice, changing at most
   three times a second.
7. **Shape and depth.** Buttons, chips, tabs and the segmented control are pills (`--r-pill`). The
   everyday button is a soft fill (`--fill`, ink at a low strength, so it reads the same on paper, a
   card or glass) with no outline; the main action is the ink pill. Cards are filled surfaces with a
   faint edge (`--edge`) and no shadow until something clickable is hovered. Radii (`tokens.css`): 8
   for small marks, 12 for fields and menus, 16 for cards, 24 for dialogs and sheets. A label over a
   group is in normal case (`.caps` keeps its old name); small capitals stay only on the data-class
   chip and the recording mark. Pressing a button shrinks it slightly.

The conversation follows the same idea:

- **Work line.** The work behind an answer is one muted line. While it runs it names the step in
  hand with the time so far; afterwards "Worked for 12s · 3 steps" opens the steps. A quick answer
  with no steps shows no line, and "0 steps" is never printed. Stop is the send button while work
  runs.
- **Answers** have no mark or avatar. Their actions are icons (copy, try again, branch, read aloud,
  thumbs up, thumbs down, more), shown on the last answer and on hover for earlier ones. A chosen
  thumb is filled in. A thumbs down opens one line under the row, "What should be different?",
  which can be skipped. A sent message offers Copy and Edit.
- **Editing a sent message** happens in the bubble's place: the box, one line saying that what
  followed will be replaced and that the conversation as it is now is kept under Archived, then
  Cancel and Send. Afterwards the message carries "Edited · earlier version".
- **Code in an answer** has no colour, like everything else. A block names its language above the
  code. What the language itself says (keywords, types, names being defined) is heavier; what the
  author wrote as text (strings, attributes) is a shade lighter; remarks are lighter still and
  slanted. In a diff, what was added is heavier and what was removed is struck through.
- **Maths** written as TeX is typeset, left to right even inside Arabic text. A formula on its own
  line may scroll sideways; the page never does. A lone `$` is money: `$…$` counts as maths only
  when it hugs its content and no digit follows it.
- **Archive and delete.** Archive is not a danger: it asks nothing and its message offers Undo.
  Delete is the danger action: red, one question in plain words that says what goes with it, and
  no Undo. Both are in a conversation's menu and in the menu of its row in the list.
- **Decision card.** One sentence for what will happen, the values as rows (which record, how
  much, to whom), then Decline and Approve and one line saying the approval covers only what is
  shown. Once decided it becomes one muted line. Every card Sullam shows in a conversation (a
  decision, a question, what it made) has the same shape: a filled card with rounded corners, its
  icon on a soft tile, the words, then the buttons; on a phone the buttons are full-width pills.
- **Your messages** are rounded bubbles on a soft grey; answers stay open text, so long answers,
  tables and code keep the column's width. "Worked for…" is a soft pill.
- **Sources under an answer** are a row of outlined chips, one per site or document (at most three),
  then a soft pill with the count. A site shows its first letter in a small grey circle, never an
  icon fetched from the site. Pointing at a numbered citation opens a small card above the text:
  the site or kind of source, the title and the passage, at most four lines; none on a phone.
- **Failures and the connection.** A failure is a sentence (`errorText`), shown where the thing
  failed (`LoadError`, `ErrorNote`) or as a red toast. Toasts close with ×, stay while pointed at,
  and four at most are shown. A dropped connection is a dark pill under the top bar, never a banner
  that moves the page.
- **The Agent page.** The orb at 56 px, "Agent" and one line on what it is doing (with the live dot
  while it works), Pause on the far side; then what needs you, the box to hand it a task and the work
  in hand. Below that, one place at a time in pill tabs: Goals, Reminders (with noticing), Long work,
  Agents (with the phone's Telegram link) and Recent; `?tab=` opens one. A row keeps one action in
  view (Run now, Done) and the rest in its ⋯ menu. Ready-made goals are soft tiles with their icon on
  a small tile of the page's colour.
- **Task checklist.** While a task runs, its plan is pinned above the chat box and folds to
  "Step 2 of 5". When the task ends it moves into the work line.

## 12. On a phone

The same pages, laid out for a thumb. `web/styles/phone.css` holds everything a phone changes, under
three questions: how wide is it (layout), is the pointer a finger (sizes), and is it running as an
app (the screen's own edges). How the phone reaches Sullam at all is in `docs/PHONE.md`.

- **One bar at the top.** The menu button, the page's name, the call button, the bell and New chat. A
  conversation uses its own floating bar instead and carries the menu button and the call button itself;
  a meeting's header carries the menu button the same way.
- **A tab bar on the four main pages.** Chats (Home), Agent, Activity (with the count of what needs
  you) and Library, in a floating pill over the bottom edge on frosted glass (`web/shell/TabBar.tsx`).
  The chosen place is a filled pill. It is shown on those four pages only: never in a conversation,
  in Settings, behind a dialog or the menu, or while the keyboard is up, because there the message
  box, the keyboard and the home bar own the bottom edge. The menu keeps everything else, the chat
  history above all, which no tab bar can hold. Pages under it leave room for it at the end. The Agent
  page is one conversation, so its message box sits just above the bar and goes back down when the
  keyboard is up and the bar hides.
- **The menu (drawer).** Search is a pill at the top and New chat the ink pill under it; then the
  places, the projects, the chats with their Needs you, Working and Unread chips, and you and the
  bell in a soft card at the foot.
- **The keyboard does not cover the message box.** The app is kept exactly as tall as what can be
  seen (`web/lib/viewport.ts`), so the box sits on the keyboard and the conversation stays above it.
- **Fields are 16 px** where a finger is the pointer; anything smaller makes an iPhone zoom the page.
  Rows, fields and menu items are at least 44 px tall there, buttons 40. A control that is drawn
  small (the switch, a colour swatch, a short link beside a sentence) keeps its look and gets an
  invisible fingertip of room around it.
- **Words get the width.** In a list, the text takes the whole row and its actions sit under it
  (memory notes), a row of ready-made choices is swiped sideways instead of stacked (the Agent page's
  goals, the suggestions under the message box), and a conversation's bar keeps only the menu, the
  call button and the options: side chat and the side panel are inside the options there.
- **Dialogs come up from the bottom** below 720 px and can be dragged away by the grip or the title.
- **A conversation's bar floats.** Round buttons in the corners (the menu, the call, ⋯) and the
  title in a pill, all on frosted glass (`--glass-bar`); the conversation scrolls under them behind a
  fade from the page. A tap on the title opens the conversation's options. On a phone the steps of an
  answer open in place; the work panel is in that menu. On a wide screen the bar has a small Chat |
  Work switch; on a phone the switch is the menu's first row, and Work alone shows a round mark in the
  bar (Chat, the usual mode, shows nothing).
- **The reply box rests as one pill**: +, the field, the microphone and Talk or Send. Tapping into
  the field opens the full box with the model chip; anything chosen for the message (a file, a skill,
  Web) keeps it open.
- **Menus are action sheets.** Below 720 px every menu (`Dropdown` in `web/ui/overlays.tsx`) comes up
  from the bottom edge over a dimmed page, with a grip and 52 px rows, and can be pulled down like a
  dialog. It is placed in an overlay of its own, so a frosted bar around its button cannot clip it.
  On a computer it stays a small menu beside its button.
- **Dark surfaces stay near-black, not black.** Pure black smears when it scrolls on an OLED screen
  and leaves no room for "surfaces lighten as they come forward". True black is kept for the icon tile.
- **Nothing depends on hover**, and hints about keys are hidden where there is no keyboard.
- **A call has three sizes**, remembered per device (`web/voice/view.ts`): full screen (the phone's
  default), a strip under the top bar with the conversation still in view, and the bar in the message
  box. The chevron, Esc or a swipe makes it smaller (down on the full screen, up on the strip); the
  phone button in the top bar or a tap on the presence brings it back. Only the red button ends it.
  An empty message box shows a black **Talk** pill where Send would be.
- **A call can be followed without looking.** Each moment has a short, quiet sound, and in the iPhone
  app a tap (`web/voice/cues.ts`): the line is up, Sullam starts hearing you (once a turn, the softest
  of all), something needs you (a firmer tap), mute and unmute (two notes falling, then rising), the
  end (the opening pair, falling) and a call that failed (lower, with a warning tap). Sullam speaking
  has none: its voice is the cue. One switch in Settings → Voice turns them all off on that device.
- **Captions show both sides.** On the full screen, one quiet line of what the other side said last
  ("You …" or the name) sits above the two lines of what is being said now, so a missed sentence can
  be read back. It only ever holds what was said before those lines (Sullam's "On it." never sits
  over the question it answered); between turns it holds whatever was said last. While typing, only
  the two lines stay. Neither is a live region: a screen reader hears
  the moment ("In the call", "Needs you", "Muted"), not every word.

## 13. Research behind it

- **Radix Colors:** twelve steps with a fixed job per step, and a grey tinted toward the brand hue.
- **Linear's redesigns:** generating themes from a few inputs in a perceptual colour space (LCH), and a
  calmer, more neutral interface where colour is kept for meaning.
- **Material 3 colour roles:** components name a role, not a colour, so themes swap underneath.
- **Evil Martians on OKLCH:** predictable lightness across hues, and colour math the browser can do.
- **UAE Design System:** start neutral and add colour to the important elements; AE Gold 600 for
  components; no AE black on AE gold; WCAG 2.1 AA as the minimum.
- **GOV.UK Design System:** a small fixed set of functional colours, and never relying on colour alone.

Sources:
- [Radix Colors: understanding the scale](https://www.radix-ui.com/colors/docs/palette-composition/understanding-the-scale)
- [Radix Colors: composing a palette](https://www.radix-ui.com/colors/docs/palette-composition/composing-a-palette)
- [How we redesigned the Linear UI](https://linear.app/now/how-we-redesigned-the-linear-ui)
- [Linear: behind the latest design refresh](https://linear.app/now/behind-the-latest-design-refresh)
- [Material 3 colour roles](https://m3.material.io/styles/color/roles)
- [Evil Martians: OKLCH in CSS](https://evilmartians.com/chronicles/oklch-in-css-why-quit-rgb-hsl)
- [UAE Design System: colour system](https://designsystem.gov.ae/guidelines/colour-system)
- [GOV.UK Design System: colour](https://design-system.service.gov.uk/styles/colour)
