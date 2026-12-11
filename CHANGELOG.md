# Changelog

Every finished update gets a version number, an entry here, a `vX.Y.Z` git tag and a GitHub release with the same notes.

- **0.x: before release.** New features bump the middle number (0.3.0); fixes only bump the last (0.2.1). Published as pre-releases.
- **Releases.** A big release, once confirmed, also gets a release number: Release 1 is 1.0.0, Release 2 is 2.0.0.

## [Unreleased]

## [0.11.0] - 2026-12-12 (pre-release)

Sullam has two modes: **Chat**, for answers and small things, and **Work**, for using your files, apps and commands.

### Added
- A Chat | Work switch above the message box on Home. New conversations start in Chat, from Home, the quick-ask window, a project or a page.
- **Chat** answers, looks things up (the web, your Library, memory, earlier chats, and your mail, calendar, reminders, notes and contacts when they are switched on), makes files, drafts emails, and adds to or changes your calendar, reminders and notes, each with its card as before. It does not use your files and folders, apps, the screen, browsers or commands, and sends or deletes nothing. This is enforced: Chat's work is not given those tools, and a call to one is refused.
- When a request in Chat needs Work, the answer ends with **Continue in Work**. One click switches the conversation and carries on.
- **Work** is what every conversation did before: everything Sullam may do, each change still asked first. On a wide window the work opens in the side panel beside the conversation.
- The mode belongs to the conversation. Switch it in the conversation's bar, or on a phone from its menu, where Work also shows a small mark in the bar. The next message uses the new mode; work already running finishes as it started, and a message that switches waits for it. Under the box, Chat says what it does and links to Work.

### Changed
- Chat sends Sullam smaller requests: fewer tools and shorter instructions, about 12% less with nothing switched on and more with your Mac's apps, commands and browser on.
- Conversations from before 0.11.0 stay in Work. A task always works; a side chat is always Chat; a branch keeps its conversation's mode. Desk starters and calls start in Work as before.

## [0.10.1] - 2026-12-03 (pre-release)

Sullam can start a command that keeps running, like a local web server, read what it says later, and stop it.

### Added
- `run_command` with `keep: true` starts a command that keeps running in Sullam's closed box. It always asks first: the card shows the exact command and folder, and says it keeps running until stopped. There is no "Always allow" for it.
- It may listen on this Mac only, not on your network or the internet. macOS cannot hold a program to that by itself, so Sullam reads every second where each command listens, and stops one that opens to your network, saying why. It reaches another program on this Mac (a local database) only when the card names that port, and never Sullam's own.
- Sullam reads what a running command wrote since it last looked, and can open a page from the command's own server to check that it answers.
- "Running now" in Settings → Tools and access, and a small line above the message box in the chat, list each running command with its address and Stop. The phone can see and stop them too.
- At most three at a time. Each ends when you or Sullam stop it, when Sullam quits, after four hours, or when acting on this Mac is switched off.

### Changed
- A command that would leave something running in the background (`&`, `nohup`) without `keep` is refused with a plain hint. Before, it held the call until the time limit.
- An ordinary command now ends as soon as it is done, even when something it started still holds its output.
- Sullam's working folder for commands is one per conversation, so a later message finds what an earlier one made. Folders older than a week are cleared.
- What a running command started is ended with it, also after a crash: a small watchdog in the box ends the command when Sullam's server goes away, and the next start of Sullam ends anything an earlier run left behind.

## [0.10.0] - 2026-12-02 (pre-release)

Sullam can press and type in your own Safari and Chrome, where you are signed in, site by site and while you watch.

### Added
- A "Your own browser" switch under Settings → Tools and access → Using apps on the screen: **Look only** (the default), **Ask each step**, or **Free** on sites you allow. It can be raised only at the Mac, and set back to Look only from anywhere.
- At Free, Sullam asks once per site per task ("Use github.com in Google Chrome for this task?"). On a site you allowed it follows links on that site, presses ordinary buttons and types your own words from the chat. Paying, buying, sending, posting, signing in or out, deleting, granting access, approving or merging, a button with no label, a link to another site, Return, and text Sullam wrote itself always ask, and the card says why and shows the whole text. Nothing is remembered after the task.
- Sullam reads the page's address, so it knows which site it is on. Before each step it checks that the tab, the address and the frame are still the ones it read: if you switch tabs while a card waits, nothing is done.
- Never on a page: the address bar, tabs, menus, extensions and the browser's own settings; password, card, code and PIN fields; frames from another site; keys other than Page Up, Page Down, Home, End, Esc, Back, Forward and Reload. Pages that are not web sites, pages on this Mac or your home network, and password, banking, payment and account pages are look only. A page with a sign-in form waits for you to sign in yourself.

### Changed
- Approval cards say the real reason for a step ("This would pay or buy something", "This link goes to another site") in English and Arabic. Before, a personal workspace's card always said "Sullam asks you before it changes anything".
- After Sullam reads a web page in a task, each step in another app (Numbers, Notes, any app it may use freely) asks first, and the card for that app names the page it read.
- Steps on the screen are approved at the Mac only. They can still be declined from the phone.
- Readings of a browser show the page alone, with its address, not the tabs and toolbars around it or other windows' titles. Card numbers and codes in any app's fields are hidden from Sullam.
- The words that make a step ask (pay, send, sign in, delete…) are one list for Sullam's own browser and yours, with more words: sign out, revoke, invite, share, approve, merge, archive. AppleScript refuses every browser Sullam knows, not six of them.

## [0.9.3] - 2026-12-02 (pre-release)

Smaller requests, a monthly spending limit, no double copies of your files, and a phone that keeps what you write when the Mac is out of reach.

### Added
- A monthly spending limit in dollars (Settings → Usage), for models paid per request. You are told once at 80%; at the limit, new chats and Sullam's own work wait for the 1st of the month, or until you raise it. A "This month" bar shows the estimate against the limit. Plans and models on your Mac do not count.
- Home's Today card shows your Mac's own calendar for today, the reminders due or overdue in Reminders, and how many emails are unread in Mail, once those are switched on under This Mac. In Arabic too.
- A Share button on answers, where the device has a share sheet (iPhone, iPad, Safari): the answer goes to Messages, WhatsApp, Mail or Notes as plain text, without source numbers. The Mac app keeps Copy.

### Changed
- Every request to the model carries less. A connector's tools, Sullam's browser and your agents are one line each in Sullam's list of tools; four tools used now and then (looking up an earlier chat, listing memory, moving and saving files) moved to that list; rules that repeated a tool's own description were taken out; the folder tool is a line until you share a folder. A personal workspace as installed went from about 3,320 to about 2,760 tokens a request, and with everything on (the browser, a 20-tool connector, This Mac and working on the Mac) from about 4,970 to about 3,920.
- Emails are shorter before the model reads them: besides quoted replies and signatures, Outlook's reply block, "Sent from my iPhone", a legal footer at the end, pictures from newsletters and the tracking part of long links are left out. What the sender wrote stays word for word. Notes lose invisible characters and runs of empty lines.
- The nightly memory review runs on the smaller model of the same account, at its lightest effort, and asks the main model only when the small one gives no usable answer.
- A file Sullam reads from your folders is no longer copied into Sullam's data folder: the text it read stays with the conversation, and opening the file opens the original, while it is unchanged. Copies kept by earlier versions are cleared a minute after start (and then once a day) when their original is still there and unchanged.
- A message written while your Mac cannot be reached is kept on the phone, with any others, and they go in order as soon as the Mac answers, even after the app was closed. Before, only one was kept, and only while the page stayed open.

## [0.9.2] - 2026-12-02 (pre-release)

No more Mac password questions when Sullam starts, and one Sullam on the Mac after each install.

### Changed
- Sullam's own key (the one that locks your API keys and sign-ins inside Sullam) is no longer kept in the macOS keychain. Up to 0.9.1, macOS asked for your Mac password, twice, each time a new build started, and Sullam waited, with nothing on screen, until someone answered. Now the key is a file only your Mac account can read. The first start of 0.9.2 moves it out of the keychain: macOS asks one last time, and Sullam's window says so while it waits. Someone who wants it back in the keychain can set `"keychain": true` in `desktop.json`.
- If macOS ever takes more than a second and a half to answer about the keychain, the Sullam window says that macOS is asking for your password and the Dock icon bounces, instead of a start that seems to hang.
- Installing a new build (`npm run desktop:install`) replaces the installed Sullam in place: the running one quits first, the old one is kept as a zip archive rather than as a second app, and the packed app is moved rather than copied. Spotlight, "Open with" and sullam:// links find only the Sullam in Applications.
- A build being tried runs out of sight: no Dock icon, window, menu-bar icon or keyboard shortcut beside the installed Sullam.

## [0.9.1] - 2026-12-01 (pre-release)

Using apps on your Mac's screen while you watch, after closing the ways another program could borrow Sullam's permissions.

### Added
- Using apps on the screen (Settings → Tools and access → Using apps on the screen, Allow at the Mac). In a chat you start in the Sullam window, Sullam can look at an open app and press, type, scroll and choose from its menus, after you allow that app for the task. It reads the window as text first and takes a picture of it only when it needs one. A panel on top of everything says which app it is using; Esc or Stop ends it, and so do locking the screen, 15 minutes without a step, 30 minutes in all, or the end of the task. Once you stop it in a task, it does not start again there.
- Never: Sullam itself, System Settings, macOS's own questions and password windows, password managers, banking and money apps, installers, and password fields. Browsers it only looks at and scrolls (its own browser is for acting on sites); terminals it never types into; in Mail, Messages, WhatsApp, Slack, Finder and the like, each press or typing asks you first, showing exactly what.
- Not from the phone, not in work that runs on its own, and not in a confidential conversation. The phone can stop it.

### Changed
- The app's own program no longer runs as plain Node, with Node options or under a debugger, so no other program on the Mac can start it that way and use what macOS allowed Sullam (the microphone, your calendar, your files, now the screen). Sullam's server and its voice and model helpers run as the app's own background processes instead.
- JavaScript in run_code uses the Mac's own Node (from Homebrew or an installer); without one, run_code offers Python.
- An installed Sullam refuses to start with a trial profile or a debugging port; those are for builds packed for trying.
- Each new install still asks once for the Mac's password for Sullam's keychain item; the other permissions now stay from build to build.

## [0.9.0] - 2026-11-30 (pre-release)

Working on your Mac: your home folder, copying and the Trash, opening files, apps and addresses, and AppleScript in one app, with more care after outside text.

### Added
- Your home folder (Settings → Tools and access, while How freely Sullam acts on this Mac is not Off): Sullam can look through and read your files anywhere in it, with Spotlight finding them by name, kind, date or the words inside, and change them as that setting says. Desktop, Documents, Downloads and iCloud Drive open after you press Check folders at the Mac, so macOS asks there and not in the middle of a task.
- Opening on this Mac: a file in its own app, an installed app, or a web address in your browser. At Free a document, an ordinary app, or an address you gave or a search found opens without asking; an app that runs programs or changes settings (Terminal, System Settings and the like) and an address Sullam put together itself ask first. Programs, scripts and installers are never opened this way.
- AppleScript in one app (Numbers, Pages, Keynote, Notes, Finder, Office and the like) for what Sullam's other tools cannot do. It always asks and shows the script; "Always allow" is offered only for document apps. The script runs in a box: it reaches only that app, starts no program, opens no address and has no internet. Terminal, System Events, browsers, Mail, Messages, System Settings and Keychain Access are refused, and so are scripts with dialogs, typing or shell commands.
- A conversation that read outside text shows a small shield in its header saying so (on the phone, the shield alone); its tip says what changes there. A new chat starts clean.
- Settings → Tools and access lists the apps Sullam sent AppleScript to, with what macOS said last, and opens the Automation settings for one it blocked.
- Copying a file or folder, and moving one to the Trash (never a permanent delete; Finder's Put Back works). The Trash always asks. Put it back on a copy takes the copy away into Sullam's keeping; on the Trash it brings the file back where it was.

### Changed
- In a conversation that read outside text (a web page, an email), Sullam asks before it reads or opens a web address it put together itself, since the address could carry what it read to someone else. Addresses you wrote, sites you named, and links a search or a page showed open as before.
- The first web page read in a new conversation no longer counted as outside text before it was read.
- A shell's start-up and history files are refused like keys and passwords, in the folders and in the command box. Nothing is changed inside a .git folder, an app, or Sullam's own program files.
- Earlier versions of files Sullam changed are kept 90 days, then removed.

## [0.8.0] - 2026-11-30 (pre-release)

Your calendar, reminders, contacts, notes and mail on this Mac, more connectors, and commands in a closed box.

### Added
- Your own apps on this Mac (Settings → Connections → This Mac): Calendar, Reminders, Contacts and Notes, which also hold what your iPhone syncs through iCloud and the Exchange or Google accounts added to the Mac. macOS asks once for each when you press Allow. Sullam can list and search events, find free time, add, change and remove events; see what is due, add, tick off and remove reminders; find someone's email or phone; search, read, write and add to notes. Adding and changing ask once (Always allow stops that); removing always asks; every change has Undo. Events with other people invited are read-only here. Today's events and due reminders join your agenda and the morning brief.
- Mail through the Mac's Mail app, every account added to the Mac (Outlook and Microsoft 365, Gmail, iCloud, Exchange), with no keys: list and search recent mail, read a message without its quoted earlier text, open a draft on the Mac, send or reply, and mark, flag, archive or move. Sending always asks, on a card where you can edit the subject and text; the recipients are shown and cannot be changed, a reply goes only to who the message came from, and sending can never be set to "always". Search covers the subject and sender of the newest few hundred messages in each inbox. The morning brief counts unread mail when Mail is open, never what it says; a watch never starts Mail.
- Mail accounts signed in inside Sullam (Settings → Connections → Mail accounts): Gmail, iCloud or any IMAP account, with an app password you make at your provider. Adds search inside message text (the server searches), drafts that appear on your iPhone (in the account's Drafts), and works with Mail closed. The password is sealed and never shown again; adding an account happens on the Mac. Outlook and Microsoft 365 allow no app password, so they work through Mail on the Mac.
- Suggested connectors in Settings → Connections: Linear, Notion, Todoist, Jira and Confluence, GitHub, Sentry and Canva. One click fills the form; you save it and sign in with your own account there. Each was checked to work with Sullam's sign-in on 29 Nov.
- A small helper program, compiled when the app is packed with the Command Line Tools, talks to Calendar, Reminders and Contacts; Notes is asked through fixed scripts that take your words only as arguments.

- Commands on this Mac (Settings → Tools and access → How freely Sullam acts on this Mac: Off, Ask every time, Free). Sullam runs zsh command lines in a closed box: no internet, no other apps, no secret files, and writing only in its own working folder or one of your shared folders. At Free, commands in its own folder run without asking, and those in your folders after you allow the folder once; commands that can delete files ask every time. A command outside the box (network, other folders, other apps) always asks and shows exactly what runs; "Always allow" is offered only for plain commands, by their start. sudo, the keychain and anything as an administrator are refused. Free also lets Sullam change files in shared folders and run code without asking.
- In a conversation that read outside text (a web page, an email, a connector), "Free" stops counting and so does any standing permission for commands; the card says why and offers no "Always". Permissions you gave a connector or a site in Sullam's browser keep counting.

### Changed
- The desktop app passes its launch token and the key to Sullam's secrets to the server over its private channel, not in the environment, where any program could read them.
- What a conversation read from outside (the web, a connector, an attached web page, your apps, what a watch found) is recorded when it happens, so it still counts after a connector is removed or Sullam restarts, and a helper's reading counts for the work that asked it.
- Code Sullam runs in its box may not ask other apps to do things, nor reach your calendar, reminders or contacts.
- "Add to calendar" writes through the helper when the app has it.

## [0.7.2] - 2026-11-29 (pre-release)

The microphone never waits in silence, and answers are short unless the question needs more.

### Fixed
- The microphone button and calls in the Mac app could do nothing at all: when macOS did not answer about the microphone, Sullam waited for ever. The app now asks macOS itself, shows macOS's question when it has never been asked, and answers at once when macOS has said no. Opening the microphone gives up after 10 seconds with a reason, and a microphone that sends nothing but silence is reported as such.
- Microphone problems say what to do where you are: the Mac app opens the right page of System Settings; an iPhone gets Safari's own steps instead of the Mac's.
- On the iPhone, dictation starts its sound inside your tap, as calls already did, and an update of Sullam shows on the first open instead of the second.
- "Add to Apple Calendar" carries the sentence macOS needs before Sullam may ask Calendar (the app lacked it).

### Added
- Settings → Tools and access shows what macOS allows Sullam: the microphone (Allowed, Not asked yet, Blocked) with Allow, Open settings, Ask again and a five-second test with a meter, and whether the app's signature lets macOS remember these after an update.
- Answers fit the question: a fact or a quick how-to in one to three sentences, a comparison or a plan as a short list, longer only when needed. Settings → General → Answer length: Short (the default), Balanced or Detailed.
- A build signed ad hoc says so plainly when it is packed, with the step that makes macOS remember permissions.

## [0.7.1] - 2026-11-28 (pre-release)

Calls work out of the box: no key, no download to find, from the first minute.

### Added
- Calling Sullam works on a fresh installation: with no voice key and before the natural voice is here, a call uses the basic voice on this computer (its speech model and the Mac's own voice), and the call says so.
- The natural voice arrives by itself in the Mac app: about a minute after Sullam starts, the free open-source voice (about 583 MB, once, from GitHub and Hugging Face) downloads in the background and is used from the next call. Settings → Voice shows its progress, with Stop and a switch "Get it by itself". It is skipped when the disk has less than 2 GB free, tried again if it fails, and kept through app updates.
- “Ways to call” in Settings → Voice: the free voice on this computer, Gemini Live with a free Google AI Studio key, and Grok Voice with xAI's starting credits, each with a link to get a key and one to add it.
- In “Connect a model”, Google Gemini and xAI Grok carry a “Calls” tag.
- `SULLAM_SHIP_VOICE=1 npm run desktop:pack` puts the natural voice inside the app, for a computer that cannot download it.

### Fixed
- Calls through Gemini Live used a model name Google never published; they now use `gemini-3.1-flash-live-preview`, which Google lists on its free tier. A saved setting on the old name moves with it.
- A call with Grok or Gemini chosen but no key now says to add the key or choose Automatic.

## [0.7.0] - 2026-11-28 (pre-release)

Sullam does more by itself and shows its work: it plans, checks and carries on after a restart, sees pictures, uses its own browser with you watching, answers with sources you can check and suggests where to go next, keeps a daily backup, and has a home on the Mac that shows what needs you. Requests to the model are about half the size, and a follow-up on your plan sends only your new message.

### Added
- Select words in an answer to “Ask about this” (they go into the box as a quote for your question) or “Check this” (Sullam checks that part and corrects it if it is wrong). With a mouse or trackpad.
- “Use clipboard” in quick ask: shows what you copied, then Rewrite, Summarise or Translate it (to English or Arabic) in one click.
- Sullam can look at a page as a picture when its text is not enough (a chart, a map, a photo, a layout), on models that see pictures, your Claude plan included. Another model is told a picture was taken. Only the two newest pictures stay in a conversation, and the record of what the model saw keeps that a picture was there, not the picture.
- Watch Sullam’s browser: while it works on a page, the work panel shows what the page shows now, refreshed at each step, and a browser approval card shows the page it is about to act on. Only you see it, and the picture is never kept.
- “I’ll do it myself” on a browser approval, in the Mac app: Sullam’s browser window opens for you to do that step (sign in, pay, send), you press Done, and Sullam reads the page and carries on. It does not see what you type, and the record says you did the step.
- Ask from Shortcuts, Siri or a launcher: a `sullam://ask?text=…` link opens quick ask with the words in its box, ready to send but never sent by itself. docs/DESKTOP.md has a three-step “Ask Sullam” Shortcut.
- Voice has its own page in Settings: the call, its voice and how it looks.
- A sheet of keyboard shortcuts: press ? anywhere you are not typing, or find it in ⌘K and Settings → General.
- “What Sullam can do”: one sheet built from what is switched on for you now (the AI that answers, what it can reach, the skills it knows, what it does by itself, what it may do without asking), each line with a link to change it. From ⌘K and Settings → General.
- On your own Sullam, Home shows “Make Sullam yours”: connect your AI, tell it about you, give it something to do by itself, put it on your phone, add your documents. Each step is checked off as it happens; Hide puts it away.
- Home on the Mac shows, under the message box, what needs you, today’s meetings and reminders (with Done), what is working now, answers that came while you were away with their first words, and your agents. Each part shows only when it has something; a quiet day leaves the box alone in the middle. The phone’s home has the same, plus your recent chats.
- Pictures you attach reach the model on your Claude plan as pictures, not only as the text read from them: a photo, a screenshot or a chart is looked at. Plans through other tools stay text only, and say so.
- Keep a conversation: download it as a file, print it (the messages only, with its title and date), or have Sullam turn it into a Word document from the conversation's menu.
- The search box above your chats finds what was said in them, not only their names, and shows the passage that matched; older chats further down the list are found too.
- What shaped an answer: a line under it names the skill it followed, what it looked up in your memory and the earlier chats it read, each opening its page; its More menu says how many of your notes were in mind. Only you see it, not an administrator.
- Suggestions for what to ask next: up to three questions under the newest answer, written by your account’s small model; a click asks one. Turn them off under Settings → General. Usage lists them on their own line.
- Sources at a glance: under an answer, the sites and documents it used (a site by its first letter) and how many sources in all; each opens the reader at its passage. Pointing at a numbered citation shows where it comes from: the site, the title and the passage relied on.
- A bar when the connection to Sullam drops ("Can’t reach your Mac" on the phone), with Try now; it appears after a few seconds without a connection and says "Connected again" when it returns.
- Long conversations open on their latest part and load earlier messages as you scroll up, keeping your place. Copy conversation still copies all of it.
- Backups. Sullam copies your conversations, memory, settings and stored files every day and before each update, and keeps the last seven on this computer. Settings → Backups lists them, makes one now, saves a copy elsewhere, and puts one back: Sullam checks the copy, restarts with it in place, and keeps what it replaced so you can go back. Keys and passwords stay locked in a copy and open only on this computer.
- Sullam's own browser. Under Settings → Tools and access you can let it read pages, or read and act on them. It is a browser of its own, apart from yours: it reads pages as they appear after their scripts run, takes a picture of a page for you, and cites the pages it read. With acting on, it clicks, types, chooses and presses keys, asking you each time unless you choose "Always allow" on that site; paying, signing in, sending, deleting, uploading and accepting are always asked, wherever you are. It never types a password or card number: in the Sullam app for Mac it shows you its window so you do that yourself, then carries on. Every page goes through the same checks as a link you paste, so nothing inside your network is opened. "Forget its sign-ins" clears it. From the phone it can only be switched off.
- Connectors that need signing in. A connector on the web that asks for it shows Sign in under Settings → Connections; you sign in on its own page in your browser and Sullam connects it when you come back. Sullam keeps the sign-in encrypted and refreshes it; if the connector stops accepting it, the page says so with Sign in. ⋯ → Sign out forgets it.
- A connector's documents. When a connector offers documents to read, Sullam can list and read them like any source, and cite them.
- A connector can ask you something while it works: one choice or one short answer comes to you as a question in the conversation, and a page to visit as an approval card (Sullam never opens it or types there for you). A question with several fields, or one that looks like it wants a password or card number, is declined, and the answer says so.
- Connectors now run on the official MCP library, with the newest revision of the standard where the connector supports it.
- Coding agents on this computer as helpers Sullam can hand work to: Claude Code, Codex, Gemini CLI, Goose, OpenCode, Grok Build, and now Hermes Agent. When a tool needs a small adapter program from npm, Sullam names the package and its exact version and downloads nothing until you agree; a newer version asks again. Settings never starts whatever version npm has that day: the versions are fixed in Sullam, and an agent IT set up without a version is flagged. When you say no to something an agent asks, it hears no even if it words the choice its own way, and a yes is only ever for that one time. The tokens an agent reports using are shown with its answer.
- Sullam suggests skills from your work. After a task you corrected (a message while it worked, a declined or edited approval, a thumbs down), or after long work now and then, it may suggest a new skill of your own, a change to one of yours, or a note about how you like things done. Overnight it may suggest setting aside a skill you never use or one that repeats another. Each waits under Skills → To review with the full text, or the lines added and removed, and the work it came from; nothing changes until you say yes. Ask "make this a skill" and it proposes one the same way. It stops when self-improvement is switched off.
- Sullam picks skills itself. Every request sees a short list of the skills you may use, and Sullam loads the one that fits, with its files; the work log says "Use a skill". "/" still chooses one yourself.
- Skills in the open SKILL.md format used by many AI products. Skills → Import takes a zip of skill folders (or one SKILL.md); imported skills arrive switched off so you can read them first, and a file that looks like it holds a key or password stops the import. ⋯ → Export saves any skill you can see in that format, with its files. A skill's card says how many files it carries.
- A skill can carry scripts. Sullam runs one in the same closed box as any program, after showing you the script itself on the approval card with the skill's name; if the skill changes after you saw it, nothing runs.
- Memory finds notes by meaning. When you have more notes than fit in a request, the ones that mean the same come first, not only those sharing its words: "an email to my boss" brings "My manager is Khalid", a lunch booking brings an allergy, and an Arabic request brings an English note. "What do you remember about my boss?" finds them the same way. With a local text model installed, Sullam uses it.
- Helpers. When a request splits into parts that each need several look-ups (several museums, suppliers or questions), Sullam asks up to six helpers that work at the same time, three at once (two on an AI plan). Each helper only reads and never asks you anything; its findings come back with their sources, and the answer compares them. The work log shows a line per helper with "Show its steps", stopping the work stops them, and the proof of work lists them. If you chose "Ask every time" for the web, you are asked once for all of them.
- When work is not finished, the answer says why, point by point: under "Needs you" what only you can give (a decision, a file, a signature), under "Not finished yet" what more work could do, and under "Cannot be done here" what is out of reach. An agent's task that is done but needs you for a point waits under Needs you.
- A task you handed over that runs out of steps carries on by itself, up to three times and within the daily limit for Sullam's own work, as long as each time finishes a step of its plan. The conversation says "Carried on by itself after the step limit (1 of 3)".
- "Always allow" for one place only: an approval for a change in a shared folder offers "Always allow in Documents/Reports", and one on a site "Always allow on example.com". Sullam stops asking there and still asks everywhere else. Settings → Tools and access lists them, with Ask every time to take one back.
- Rules for everyone (an administrator, Settings → Tools and access): a kind of action never done, or always asked about, optionally on one site. They come before anyone's own "Always allow", and the approval card says when it is the organisation that asks.
- Long work no longer fails when it fills the model. When the model is half full, Sullam shortens old results, then replaces the steps between your request and its latest two with a summary (your request, what you added, the plan, the steps done and the sources are kept exactly; a smaller model adds where the work stands) and carries on. The work log says "Made room: summarised the earlier steps". If even that is not enough it stops with Continue. A request too big for the model fails at once and says so, instead of an error from the provider.
- Claude on Google Cloud: a Claude model on a Vertex AI connection now works, with its thinking levels.
- Send a message while Sullam works and it joins the work at its next step: "Make it shorter" changes what it is doing instead of waiting for the answer. A message with files, a skill or another model starts as soon as the answer is done. Each waiting message shows above the box with Stop and send now and a cross to take it back, and the waiting is kept by Sullam, so it shows on the phone too and survives a closed tab. From Telegram, a second message joins the work in hand, and the phone hears that once.
- Settings → Usage shows what today and the last seven days cost, estimated at list prices, in dollars with dirhams beside them. A plan's requests say "part of your plan", a model on your computer "no charge per request", and requests to a model whose price is unknown are counted apart.
- Settings → Models shows how much each model can hold and its price, and marks a model Sullam does not know. ⋯ → Size and price sets them for a private or local model.
- A call you can see. Sullam's presence fills the screen on a phone and sits in a card on the Mac, and it moves with the conversation: it leans in when you start talking, takes a breath when you stop, turns while it thinks and follows its own voice syllable by syllable. When nobody speaks it breathes slowly, never quite the same way twice.
- Three looks to choose from, in the call and in Settings → General: Ember (smoke with a bright heart), Ladder (Sullam's own mark, alive) and Face (two eyes and a mouth). With no call on they move to a recorded conversation, so they can be judged moving.
- Three sizes for a call: full screen, beside the conversation, or the bar in the message box. The chevron, Esc or a swipe makes it smaller; the phone button at the top of Home and every conversation brings it back. Only the red button ends a call.
- Type during a call, and the answer is spoken. What Sullam is working on shows under the words, and turns into "Needs you" when an approval waits; the card opens over the call.
- On a phone an empty message box shows a black Talk button where Send would be.
- The conversation shows one line per call: when, how long, how many turns.
- A natural voice that costs nothing and keeps your voice on the Mac. Open-source speech models hear you (in English and Arabic), know when you have finished, and speak each sentence as soon as it is written; Arabic is read by the Mac's own voice. Download them once in Settings → General (about 580 MB). With your Claude plan connected, a quick talker answers in about a second and hands real work to Sullam; without it, Sullam itself answers. Two English voices to choose from, Loona and Bria, each with a sample to hear.
- Talk over Sullam and it turns its voice down at once and stops when you say a couple of words; its own voice coming back through the speaker does not count. The conversation keeps what you actually heard.
- "Automatic" now uses this voice when no Grok or Gemini key is set up, and a Grok or Gemini call that cannot connect carries on with it.
- Sullam can add agents itself. When a job needs a standing owner it proposes one: a card shows the agent's name, its one job, its instructions and when it will run, and one tap adds it. A switch on the Agent page lets it add them without asking (it tells you, and you can undo); after a web page or a connected app was read in the conversation it always asks. It adds at most three a day.
- Each agent owns one job, written in a line. Every agent sees who owns what, so a request goes to the right one: Sullam hands it over, the other agent works on its own, and its report comes back into the conversation it was handed from.
- You choose how many agents may be on at once (8 to start with, 2 to 12). A paused agent keeps its notes and frees its place; its goals wait until you turn it on again.
- Memory in two parts: what is known about you, read by every agent, and each agent's own notes about doing its job, read by that agent alone. Both are on the Memory page, with who wrote each note and where it came from, and what was learned in the last two weeks.
- A changed fact replaces the old note and keeps it as history, with Undo. Saying the same thing again does not store it twice.
- "To review": a note waits for your yes or no when the conversation read a web page, a connected app or a system, and when one of your other agents proposes something about you. Until you say yes it is not used.
- Forgotten stays forgotten: a note you had removed is not learned again, by a later conversation, another agent or a memory review, unless you write it yourself.
- Conversations name themselves. After the first answer the name becomes a short written title in the language you wrote in, from the model that answered; a first message of a few words stays as it is, and a name you typed is never replaced. A call's conversation gets its title when the call ends.
- Delete a conversation for good, from its menu or from the list. One question in plain words first. On your own Sullam the work behind its answers and the files attached in it go too (a branch you made keeps what it shows); a team installation keeps the record of work in Activity and the Ledger.
- "Archived" at the end of your chats: everything you archived, with Restore and Delete. Archiving no longer asks a question; the message that confirms it has Undo.
- Each chat in the list has a menu: rename in place, pin, move to a project, archive, delete. Open it with the "more" button, a right-click, or a long press on a phone.
- Editing a sent message now replaces it in place, with what followed it, instead of adding a second turn. The conversation as it was is kept under Archived and opens from "Edited · earlier version" under the message.
- Thumbs up and down on answers. A thumbs down asks, without insisting, what should be different; Sullam reads that with the answer for the rest of the conversation.
- Code in answers shows the name of its language, and its parts are told apart by weight and shade (Sullam has no colour). Maths written as TeX is typeset. Both load only when an answer first needs them.
- Appearance has a third choice, System: Sullam follows the device as it changes between light and dark. A theme you chose on purpose is kept.

- Quick and Thinking, at the top of the model menu. Quick answers with the account's small model at its lightest effort (Haiku beside Sonnet on a Claude plan); Thinking uses the model and effort you chose. A phone starts on Quick, the Mac stays on Thinking, and each device remembers its choice.
- While a model thinks, its latest thought shows in the line under your question, instead of a still "Thinking…".
- How long you waited is kept with every answer: first words, the answer itself, done, and (from the device you asked on) from your tap on Send to the first words on your screen. The job's panel and its Proof show it.

- "Search the web" in the message box's + menu: the next message is searched before the model starts, and a "Web" chip shows while it is on. A question that plainly asks about now (news, a price, a score, the weather, "today", in English or Arabic) is searched first by itself when a search key or a model that searches over its API is set up.
- Settings → General → "Where you are": a city, so the weather, prices and anything "near me" are answered for there.
- Under an answer that used the web, the sites it drew on are named ("reuters.com · u.ae · +2") instead of only a count.

- Settings → Reaching you: one rule for when Sullam reaches out, in five lines, with its settings (quiet hours, the most a day, how long requests wait, hiding details on a lock screen), today's count, and each way it can reach you.
- Requests that lapse: when work you are not watching (an agent, a task in the background, another system) needs your OK or an answer and nobody answers, it counts as "not done" after 12 hours outside quiet hours (4, 24 or "until answered" to choose). The work is told plainly and carries on; you find one quiet line in Updates. The card and the Telegram message say until when it waits.
- Work you ask for on Telegram shows one quiet message while it runs ("Working on it: …"), taken away when the answer comes.

- Notifications on the phone, without Telegram: Web Push to the Sullam app on the Home Screen, turned on from the app (a one-time offer on Home, or Settings → Reaching you), with "Test". Encrypted to the phone and signed with the Mac's own key, so Apple's push service carries but cannot read them. They follow the one rule; approvals and questions are urgent; "Hide details" and confidential work show a fixed line. The app's icon shows how many things need you; a notification answered elsewhere goes away; removing the phone removes them. With notifications on, Telegram keeps only what was asked there.

- Settings → Usage: how many requests Sullam made to your AI accounts today, as yours and as its own work, with two meters, the last seven days, each account and model, and what each request was for. Every request to a model is counted once, where it is sent, with the provider's own token figures.
- A daily limit for Sullam's own work (300 requests to start with): at the limit, new work it would start by itself (agents' goals and watches, noticing, the nightly memory review, scheduled workflows) waits for midnight, while your chats and work you asked for go on. You are told once, and the Agent page says so. A limit for everything (off to start with) makes new chats wait. When a plan says its usage limit is reached, the page says which and when.

- Home on a phone: under the message box, what needs you (Approve and Decline right there), each of your agents with what it is doing or last said, and your recent chats.
- The chat list marks a chat that waits for you, is still working, or has an answer you have not read, and offers those three as filters while any applies.
- Type while Sullam is still answering: the message waits ("Sends when Sullam finishes", with Send now and cancel) and goes when the answer ends. A message sent while the Mac cannot be reached is kept and sent as soon as it can.
- Phone numbers in answers are tap-to-call links.

### Changed
- One design throughout: every corner snaps to five sizes and the pill, screen widths to four, spacing has its own scale, there is one filled button and one way to show a failure, and a new check (check-style) keeps it so. Settings went from 117 inline styles to 16.
- The Mac app’s menus and menu-bar icon follow Sullam’s language, Arabic included, and ⌘3 opens the Agent page on your own Sullam.
- Every row of tabs (the Agent page, the memory filter, a document's languages, a workbook's sheets, the presence panel) and choices like Light, Dark and System move with the arrow keys, Home and End, the focus following the selection and right and left swapping in Arabic; the loading spinner is announced in Arabic too.
- The record of what happened reads plainly. On your own Sullam it is the Activity record (“Nothing has been changed” when its check passes), each row is labelled in words (“Work finished”, “A step Sullam took”, “Your day”) in English or Arabic, and the machine name appears only when you open a row. Filters a team needs are left out for one person. In Arabic each row shows its time only and an English summary reads the right way round.
- On your own Sullam, goals and workflows are one list, “What runs by itself”, on the Agent page, each row saying which it is, with New workflow beside Add a goal. Workflows leaves the sidebar; its page and ⌘K still open it. A team keeps both as they were.
- Every failure on screen is a plain sentence, in Arabic too. What a program would say (an error code, a stack, a web page, the browser’s own words) is replaced by what happened and what to do; it stays in the log. A failed connection test says what to check ("Nothing answered at that address…"). A check keeps raw error text from coming back.
- Messages that pop up can be closed, and stay while the pointer is on them. The same message twice no longer stacks.
- A follow-up in the same conversation on your AI plan, sent within four minutes of the answer, goes to the Claude Code process that gave the answer and sends only your new message, instead of starting a new process and sending the whole conversation again. With an API key, everything before your new message is read from the provider's cache at a fraction of the price. Sullam's instructions now stay exactly the same for a whole conversation; the date and the notes it found for a message travel with that message.
- Every request to the model is about half the size. Sullam sends a short core set of its tools in full and lists the others in a line each, looking one up when the work needs it, with the same approvals as before. Turning on Sullam's browser or a connector with many tools no longer makes each request much larger: a personal workspace with both on went from about 7,700 tokens to under 4,000. Answers start sooner on slower models and an AI plan's limit lasts longer.
- Long work that says the whole request is met is checked once against everything it did; a point still open goes back to the top of its list and it carries on. A part that stopped because a question or an approval went unanswered asks you at once, instead of trying another part first.
- After a restart every kind of work carries on where it stopped, not only chats: your agents' tasks and long work, and requests from other apps. The hours the app was closed do not count against an agent's time limit, and a request from Telegram still gets its answer on the phone.
- Sullam keeps a record of what the model was shown and what it answered in each piece of work, instead of deleting it when the work ends. Work up to Internal keeps it whole; Confidential and above keep an outline only (who said what, which tools, with what input); everything becomes an outline after 30 days, with the step details. The owner can read it; an administrator or auditor needs clearance for what the work read, and the reading is recorded. Saving where work stands no longer rewrites the whole conversation after every step.
- A softer, rounder look everywhere. Buttons, tabs and choices are pills; the everyday button is a soft grey fill instead of an outlined box; cards lose their outlines and shadows; dialogs, menus and fields are rounder. Group labels are in normal case instead of small capitals.
- On a phone, menus come up from the bottom of the screen with big rows for a thumb, and can be pulled down to close.
- A conversation on a phone: round floating buttons in the corners and the title in a pill (tap it for the conversation's options), with the conversation scrolling under them; the reply box rests as one slim pill and opens when you tap into it.
- Your messages are rounder bubbles; the sources and "Worked for…" under an answer are soft pills; approval and question cards have their icon on a soft tile and, on a phone, full-width buttons.
- A tab bar on the phone's main pages: Chats, Agent, Activity (with what needs you) and Library, floating at the bottom. It stays out of conversations and Settings and hides while you type.
- The Agent page is calmer: what it is doing at the top, then Goals, Reminders, Long work, Agents and Recent as tabs instead of one long page. Each goal and reminder keeps one button in view (Run now, Done); changing, snoozing, archiving and removing are in its ⋯ menu. Ready-made goals are soft tiles.
- Settings on a phone: the section chips are soft pills, the chosen one in black. Time fields are wide enough for AM and PM.
- The phone's home: each agent's face with a ring that turns while it works, counts beside the section titles, and one rounded card per section. The menu on a phone has Search as a pill at the top and New chat as the black pill under it; on the Mac, New chat is a soft pill and you and the bell sit in a card at the foot of the sidebar.
- One rule for every message. Quiet hours now hold approvals, questions, reports, failures and desk findings too, not only reminders and the brief; only what you asked for in the last 30 minutes comes through. Requests for your OK always come outside quiet hours; everything else stops after the day's number, everywhere together. What waited goes out when quiet hours end, up to three one by one, more as one summary. Desk findings follow each person's own quiet hours instead of a fixed Gulf time.
- Agents' reports now show as a banner on the Mac too, and count toward the day's number; Telegram gets the same as the other ways and no longer gets reports at night.
- Answered on one device, a request stops asking on the others: the Telegram message loses its buttons and says what happened, and a banner still showing on the Mac goes away.
- Web search tries the fastest way first: a search key (Brave, Tavily, SearXNG), then a model that searches over its API, then a plan's own tool. "A model that can search" keeps the old order. A plan's own search now runs on its small model at its lightest effort, with a few turns at most and a 45-second limit (it was the main model and 150 seconds).
- A web search reads the best three results' pages at the same time and returns the passages that match with the results, so the answer seldom needs a second step; a page that takes more than four seconds is left out and keeps its extract. The same search within ten minutes, and the same page within the hour, are not fetched again. The model can ask for results from the past day, week, month or year.
- Answers on a Claude plan start sooner. A process of the Claude tool is started ahead (when you tap the message box, and after each answer) and the next request takes it, and one job keeps its process from step to step, sending it only what is new. Measured on this Mac over six everyday questions, first words came after 1.36 s before and 0.84 s now (Thinking) or 0.81 s (Quick); whole answers after 2.85 s before, 1.63 s and 1.08 s now.
- Titles and conversation summaries are written by the account's small model at its lightest effort.
- Your message shows the moment you send it, and the box empties at once; if it does not reach Sullam the words come back.
- A page that starts following a job adds it to the live connection it already has, instead of opening a second one and reloading everything.
- On the phone the app opens from its own kept copy at once and checks the Mac for a newer one behind it; the quiet sign-in after a day brings back who you are in the same answer; the menu's lists are read when it first opens.
- On a phone the model menu opens from the end of the message box, so it stays on screen.
- Black, white and grey. Sullam's own look no longer has any colour: the amber accent is gone (what is alive is marked by ink at full strength, white on the black tile), done, waiting and "for your information" are greys told apart by their words and icons, avatars are grey, and a link in running text is underlined instead of blue. Red is kept for one thing: stopped, failed, overdue or about to be deleted. The app icon, the three call looks and the welcome window follow. A client's own brand colour still works as before.
- On a phone: switches, colour swatches, the message box's menu and short links are easier to hit (each has a fingertip of room); memory notes use the full width with their actions underneath; the Agent page's ready-made goals are one row to swipe and its status line is no longer cut off; a conversation's title has room, with side chat and the side panel moved into its options.
- A call's sound now starts inside the tap that starts it, as iPhones require, and uses one audio connection instead of two. It pauses when the app is put away and resumes when it comes back (or asks for a tap), the screen stays on during a call, and a call the phone dropped without saying so is ended on the Mac after two minutes.
- Interrupting Sullam fades its voice out in 40 ms instead of cutting it with a click.
- The Talk button no longer ends a call that is already on; it brings the call forward.
- Which engine hears a call (this computer, Grok, Gemini) and downloading the voice can only be changed on the Mac. Voices and the look can still be changed from the phone.
- A conversation may take 20 model turns before it must answer (it was 8, too few for work with tools). "Continue" and the line said at the limit now follow the language of the conversation, not of the menus.
- On your own Sullam the sign-in asks for "Email" and no longer points to an administrator, the first screen says "Your own assistant" on the phone too, and the Mac menus say "Where Sullam Runs…" and "Show Log".
- The Ledger shows what an entry recorded as plain rows instead of raw JSON ("Copy entry" still gives the exact record).

### Fixed
- A suggestion under an answer could be the heading the small model wrote above them (“Follow-up questions”).
- A work step could read “<br>” when the model wrote only a line break beside its action.
- When you answered an approval in Sullam while its message was still on its way to Telegram, the phone kept its buttons; it now changes to say what happened.
- Sullam runs only the tools offered for the work in hand. Work another app handed over cannot write to your memory even if its model asks to, and helpers can no longer make a file, a workflow or a draft.
- Moving a desk task to a rung your organisation forbids now says the organisation's reason ("Client policy: no autonomous sends in 2026"), instead of "a task climbs one rung at a time".
- In the demo, the sealed test cases kept their own dates while the sample data followed today, so a lesson's safety test judged them on the day they were written for. One of them had wrongly failed, which kept the licensing ladder from opening.
- Sullam's own MCP address now answers clients that use the newest revision of the standard (2026-07-28) correctly; the official library refused its answers before.
- Codex on this computer now goes through its current adapter (`@agentclientprotocol/codex-acp`); the old one is no longer kept up.
- A Python program run on a Mac no longer reports two warnings about a cache file from the system's own python3 launcher; they said nothing about the program.
- On an AI plan, a reply that was only a tool call written without its action block was shown as the answer; it is now carried out.
- A conversation title could start with the name of the model that wrote it ("Haiku 5.5: …").
- On a phone, a message waiting while Sullam works shows your words on two lines, with Stop and send now under them, instead of cutting them off.
- Claude keeps thinking through the whole of a piece of work. Its thinking was not sent back with the results of its tool calls, so after the first tool it went on without thinking. A request Claude refuses because something earlier changed is sent once more in the way Anthropic documents.
- Claude on Amazon Bedrock uses the address and model names Amazon and Anthropic document (`bedrock-mantle`, `anthropic.claude-…`).
- A conversation could have two answers being written at once: a message sent during an approval, a file sent while Sullam was answering, or two Telegram messages in a row each started their own work.
- Settings → Usage in Arabic: the words beside the numbers no longer look spaced out (they were set in a fixed-width font that has no Arabic letters). On a phone each account's figures sit on one line under its name.
- A model server set up on a port that fetch never calls (9, 25 and a few others) now says so, instead of "fetch failed".
- A long answer is no longer cut off at the model's length limit: Sullam carries on where it stopped and shows one answer. A step whose input was cut off is asked for again instead of being run half-written.
- Sullam stops a step it keeps repeating, says so in the work log, and after the second time answers with what it has. The same action is never done twice in one piece of work.
- Work with a time limit (a workflow step, an agent's goal) answers with what it has when its time is nearly up, instead of running on; time spent waiting for you does not count.
- A tool that failed is now marked as a failure when Claude or Gemini is told about it, and a failure stays in full view of the model instead of being shortened later.
- A voice service set up while a page was open could not be reached from that page, and the call failed without saying why. The call now says one reload is needed and offers it.
- Storage, Noticing and reminders, and Long work no longer vanish while they load or when loading fails: they show that they are loading, or what went wrong with a way to try again.
- "Remember this" no longer saves silently after outside content was read, and nothing is forgotten on a page's word either. Before, a web page could plant a note in memory.
- Building the Mac app can sign it with a certificate from your keychain ("Sullam Local Signing"), so macOS stops asking for your password each time a new build is installed. `docs/DESKTOP.md` says how to make one.

## [0.6.0] - 2026-11-21 (pre-release)

Sullam on your phone, and a new look: black, white and one warm accent.

### Added
- Sullam on your phone. Turn it on in Settings → Phone on the Mac, scan the square with an iPhone, add Sullam to the Home Screen and type the six-digit code the Mac shows. Sullam keeps running on the Mac; the phone reaches it privately through Tailscale, from anywhere.
- A paired phone can chat, dictate and approve. Sharing folders, connecting accounts and models, "Always allow" and releasing the emergency stop stay on the Mac. Turning the emergency stop on works from the phone.
- Settings → Phone lists paired phones and removes one at once. It also says what Tailscale still needs: installing, turning on, signing in, or HTTPS certificates.
- On a phone: one bar at the top, the message box sits on the keyboard, dialogs come up from the bottom and can be dragged away, rows and fields are sized for a finger, and nothing hides under the notch or the home bar.
- When the Mac cannot be reached, the phone app still opens and says why: Tailscale off on the phone, the Mac asleep, or Sullam closed.
- Every GitHub release carries the Mac app to download (`npm run release:upload`). Only the personal edition is uploaded. v0.5.0 has it already.

### Changed
- A new look. Sullam's own colour is ink: black, white and true greys. One warm accent, the spark, marks what is alive: the top rung of the ladder, Sullam's presence, what is running now and where the keyboard is. The teal is still there as "Lagoon" in Settings → Branding, and a client's own colour works as before.
- A black app icon: the same ladder, with the top rung in the spark. The icon files are now drawn by `npm run appicon` from the palette instead of being placed by hand.
- An installation that never chose a colour no longer stores one, so it follows the product's look.

### Fixed
- Sullam's own avatar had no background and could not be seen on a light page.
- Three style tokens were used but never defined (`--r-m`, `--muted`, `--r-lg`); the colour check now fails on any such token.
- The welcome window, the launcher on a client's site and the ChatGPT sign-in return page carried their own copies of old colours; the colour check now covers them.

### Checked
- Phone access (`scripts/phone-check.mts`): the two doors, pairing, sessions, removing a phone, and each of the 29 things only the Mac may do.
- Tailscale control against a stand-in tool (`scripts/phone-desktop-check.mts`): every state, a tool that waits for an answer, and that Sullam switches off only what it switched on.
- In a browser at an iPhone's size through a stand-in for Tailscale: pairing, a conversation, the menu, a bottom sheet dragged away, light and dark. Not yet on a real iPhone: the keyboard, the notch and voice calls.

## [0.5.0] - 2026-11-17 (pre-release)

More than one agent, and an agent that notices, reminds and keeps going on long work.

### Added
- Agents: one to start with, up to five, each with its own name, instructions, model and permissions. All share what you told Sullam to remember; each keeps its own journal.
- Noticing: after each answer, cards for what you mentioned. A meeting goes to your connected calendar, else Apple Calendar, else a calendar file, with one tap. A routine becomes a goal with one tap. Something to do becomes a reminder at once, with Undo. After three approvals of the same kind, "Always add" is offered.
- Reminders on the screen and on Telegram at the time set, with Snooze and Done; a morning brief of the day's five most important things; quiet hours; a daily cap on pushes.
- Long work: up to 8 hours in parts of about 20 minutes. Each part starts from the progress note the last one saved. Two parts in a row with nothing new done stop and ask you.
- A cheaper background model for noticing and checks, chosen on the Agent page. At most two background jobs run at once.
- Concerns on the Agent page: goals that keep failing, watches that cannot read, a connection or the AI model not answering, the phone link, storage and memory, each with one thing to do.
- Storage in Settings → Overview: database size and growth, memory in use, and a switch that trims step details older than 30 days ("Trim now" too).

### Changed
- After reading a web page or a connected system such as mail, the agent can only offer a reminder ("Set a reminder?"); your tap sets it.
- Long-work lengths read "1 hour", "2 hours" under "How long, at most".

### Fixed
- Error messages in Concerns mask keys and tokens of every common shape, not only `pk_` keys.
- Calendar files escape every kind of line break in titles.

### Checked
- A simulated week (`scripts/soak-check.mts`): 107 runs, 299 model calls, every reminder delivered once, quiet hours and the push cap kept, nothing stuck, database 7.1 MB; then 31 days on, trimming keeps every answer and the activity record.

## [0.4.0] - 2026-11-17 (pre-release)

The agent: Sullam keeps working between conversations, inside your permissions, and reaches you on your phone.

### Added
- **Agent** in the sidebar, with a dot for working, needs you or idle and a count of what needs you.
- Goals: a standing instruction on a schedule (by hand, every few hours, daily, weekdays, weekly) or a watch on a shared folder or a read-only connector tool such as an inbox or a calendar. A watch starts work only when something is new. Starters: morning brief, new mail, new files in a folder.
- Router, workers and watchdog: every start becomes a ticket with a frozen brief; at most two run at once; work that runs over time, stalls or repeats itself is stopped with the reason, and work cut off by a restart starts once more.
- "Needs you": approvals, questions and failures from the agent and from handed-over tasks in one list.
- Reach on Telegram with your own bot: a pairing code, reports, Approve and Decline buttons, answers kept in a "Telegram" chat, and `/status`, `/pause`, `/resume`.

### Changed
- Agent is back in the fixed sidebar links (it was under the Tasks heading since 0.2.0).
- Handing a task over from the Agent page stays on the page and says where the task went.

### Fixed
- The model is told the local date and time zone, not UTC.
- The message box no longer opens 260 px tall.

## [0.3.0] - 2026-11-15 (pre-release)

Talking to Sullam: a realtime voice for calls, and voice typing you can edit while you speak.

### Added
- Grok Voice for calls (xAI, `grok-voice-latest`): hears and speaks in one model, in English, Chinese, Arabic and more, including switching mid-sentence. It greets you, answers as soon as you stop, stops the moment you cut in, keeps working on a task while it talks, and reconnects after a dropped line. Gemini Live stays as the second choice.
- Streaming voice typing through Grok's speech-to-text (`grok-voice-transcribe-2.0`): words appear about 0.7 s after you say them and firm up at each pause.
- Edit while you dictate: type, select or change anything in the box while it listens. Only the underlined words still belong to dictation; what you type is never overwritten. New words go where the caret is. Esc puts the box back, or after edits removes only the underlined words. Enter or Done keeps everything.
- The dictation bar shows who hears your voice: "Grok" or "This computer".
- Settings → General → Voice: Automatic, Grok Voice, Gemini Live, or On this computer · offline; a Grok voice picker; and a Voice typing choice (Automatic or On this computer · offline).

### Changed
- "Automatic" no longer falls back to the computer's own voice for calls; without a key the call bar says to add one under AI models.
- Voice typing falls back to Whisper on this computer if Grok cannot connect, and always types on this computer in a chat that holds material the key may not receive.

## [0.2.0] - 2026-11-15 (pre-release)

Sullam becomes one personal assistant first; a team is something it grows into.

### Added
- One promise everywhere: "Your own assistant. It lives on your computer, uses the AI you already have, and asks before it acts."
- Second opinion: ask the same question of another connected AI and see where the answers differ.
- Eight built-in skills, five starter suggestions that work with nothing attached, three workflow templates.
- The ladder: Settings → Permissions lists six kinds of action, each "Ask every time" or "Always allow"; "Always allow this" is offered after three approvals of the same kind.
- `+ → Work on it in the background` hands a request from the main box to Tasks.

### Changed
- First run: 2 screens, 3 clicks, about 17 s to a first answer (was 4 screens). The desktop app opens straight into Sullam on this computer.
- One message box: "Agent" became Tasks. Settings for one person: 6 main entries plus a collapsed Advanced group; a team sees everything as before.
- Quieter screens: no zero counters, one-sentence headers, plain words, Library search modes behind Filters, a calmer Workflows page and sidebar.
- Faster: small answers take one model turn (41.6 s → 17.7 s measured); "Use all 3" opens Home when the first AI answers (12.3 s → 4 s).
- The app reports one version number, read from `package.json`.

### Fixed
- A side sheet now closes when you leave its page.
- The personal sign-in screen names no organisation or administrator.
- An offer for later ("add a folder and I'll read it") no longer counts as an unkept promise.
- The run-code memory limit counts compressed memory on macOS.

## [0.1.0] - 2026-11-15 (pre-release)

First tracked version: chat with the AI you already use, dictation and live voice calls, folders on this computer, web search with sources, making files, running code, connectors, meetings, projects, background tasks, health checks, and the desktop app for macOS.
