# Changelog

Every finished update gets a version number, an entry here, a `vX.Y.Z` git tag and a GitHub release with the same notes.

- **0.x: before release.** New features bump the middle number (0.3.0); fixes only bump the last (0.2.1). Published as pre-releases.
- **Releases.** A big release, once confirmed, also gets a release number: Release 1 is 1.0.0, Release 2 is 2.0.0.

## [Unreleased]

### Added
- Sullam is licensed under the GNU Affero General Public License v3.0 (`LICENSE`).
- `CONTRIBUTING.md`, `SECURITY.md` (private vulnerability reporting), issue forms and a pull request template.
- "Act and report": in a personal workspace, Sullam can do the work and tell you afterwards instead of waiting for your OK on each step. It is one switch in an assistant's details and in Settings → Tools and access, turned on only at the computer Sullam runs on (from a phone it can only be turned off). An organisation sets the most it allows, Draft unless it says otherwise.
- A second check: at "Act and report", a step that reaches outside (sending, applying, submitting, a connected app) is looked at by a separate model call that is shown only your own words in the conversation, the facts Sullam gathered and the step itself, never the page or a tool's text. Each decision is kept and shown on the step; after repeated refusals Sullam goes back to asking you, and you can allow one refused step yourself ("Do it anyway"). Paying, a site's check that a person is there, signing in, deleting for good and changes to Sullam's own permissions stay yours at every level.
- Missions: long work started from a chat, with terms written from your request (the sites it may act on, what the second check may allow in your place, how many sends a day, when it is done). A step that needs you is set aside for you with one notification while the rest goes on. The chat shows the mission under its answer with "Follow it · Stop".
- Questions that do not hold up the work: at "Act and report" and in unattended work Sullam goes on with the suggested answer and shows it as "Assumed" with "Change".
- Sullam's browser runs on the Chrome, Edge or Chromium already on your computer, with a profile of its own and no window until you are needed. It reads forms inside frames and pages built from components, follows links that open a new tab (a tab a page opens by itself is closed), puts a file from the conversation into a file field (asking first) and answers a page's "are you sure?" only when allowed, and only to the question it read. A form inside a frame from another site counts as that site. A sign-in or a site's human check brings the window up for you, and Settings → Tools and access can open it at a site for you to sign in yourself. Sites whose terms forbid automation (Indeed and LinkedIn to start) are "prepare only": Sullam fills everything in and the last button is yours.
- The model is told what this installation has switched off, so it no longer says it has no browser, and it can offer a "Turn on" card in the chat. In a personal workspace the browser starts on; setup and Settings say what is on.
- An AI-use notice (#291). In Settings → AI notice an administrator writes how the organisation uses AI, in English and Arabic, starting from a plain text with blanks for counsel and a native Arabic reader to check; it cannot be published while a blank is left. Each published version is shown to everyone at their next sign-in; reading it is a `notice.accepted` line in the ledger naming the version, Settings → General keeps a copy, and only administrators see who has not read it yet. Nothing is shown until a notice is published.
- Optional AI labels, off until an administrator turns them on in the same place: a footer line and a document property on the Word files Sullam makes (in the document's language, or one chosen), and a closing line on desk letters queued in the outbox, which adds "Reviewed by" and the name only when the ledger shows the person who approved that very letter (never for a letter the AI second check, or "approve similar actions", let go out). The wording is the organisation's own in both languages. Labels change nothing about who must approve what.
- Bring your chats: Settings → General brings in your conversations from a ChatGPT or Claude export (the .zip, or the conversations.json inside it), and downloads all of yours as one file that another Sullam can bring in. Only what you and the assistant said, along the branch you left each conversation on, is kept. The conversations are yours alone (an administrator does not open them), at the data class you choose, never above your clearance. Sullam reads them as background, never as your request or its own answers, so a step in one waits for you, and memory does not learn from them. Bringing the same file in twice adds nothing. "Remove this import" deletes what one import brought in, a part at a time, so even thousands of conversations go without holding Sullam still. An export may be up to 50 MB (`SULLAM_MAX_CHAT_IMPORT_MB` / `maxChatImportMb`), and one import per person, brought in or removed, runs at a time.
- A register of AI uses (#279). Settings → Governance → AI uses lists every desk task, workflow and outside agent, and each kind of standing goal, kept in step with Sullam on every read. Each row shows who owns it, what it may use, the models and tools its work has used, the highest data class it has seen and, in plain words, how closely a person checks it. An administrator adds a purpose (in English, Arabic or both), an accountable owner, a risk tier with a suggested tier and the reason for it, review dates and a status (in review, approved, retired). Uses with no purpose, no owner, an overdue review or a tier below the suggestion are flagged. A change of tier, owner or status needs a reason and is a `register.changed` line in the ledger naming who and why. Auditors read and export it; only administrators change it. The export, CSV or JSON in English or Arabic, holds no message text. Nothing in the register blocks a use.
- Incidents (#287). In Settings → Incidents an administrator or a security administrator opens an incident when personal data may have leaked, or a supplier says so; auditors can read it. It keeps the clock from the time the organisation became aware (Saudi PDPL 72 hours to start with; for UAE federal law and the DIFC the administrator enters the period or the internal target, to confirm with counsel), reminds the owner and a second person at 50, 80 and 100 percent through the assistant's own reminders, and reads overdue once the clock runs out. Moving the time of awareness needs a reason. SDAIA's three stages are a checklist and closing needs the documentation step; a notice template in English and Arabic fills itself from the facts entered; links lead to the emergency stop, model connections and connected systems. A scoping helper lists, for one model connection, connected system or person and a date range, the people, conversations, data classes and models involved as counts and ids, never what anyone wrote. Every step is a line in the ledger, and the evidence file names the ledger head it was made at and can be checked against it later. Sullam files nothing with a regulator.
- Records of processing and impact assessments (#283). Settings → Governance → Privacy records drafts a record of processing for every use in the register of AI uses, in the order of the Saudi register, filled from Sullam's own settings: purpose, data classes, recipients, where each runs, security measures and how closely a person checks. A connection outside the home country is listed as a transfer with the ground an administrator records, or "no ground recorded". Where a use touches sensitive data, uses new technology or acts before a person checks, an impact assessment draft follows the elements of the Saudi and UAE laws and leaves the judgement for the privacy officer. An administrator fills in the organisation profile and what Sullam cannot know (legal basis, retention), saves dated versions and signs one off; anyone who reads the ledger can export a version as Word, CSV or JSON in English or Arabic. Every change, version, sign-off and export is a ledger line. Each output says "Draft for the DPO; not legal advice", names no person and holds no message text, and an ended use is kept for five years. The wording has blanks for counsel to fill.

### Changed
- Agents are now called assistants (المساعدون), and each assistant is one conversation. The sidebar lists the assistants at the top (Sullam first, then helpers, each with its own picture); an assistant's page shows only its conversation, where work it does on its own appears live and then as its report, and its name at the top opens its details (how it acts, goals, its browser, its journal, files, and for Sullam itself reminders, long work and the phone). New helpers get a name, one job and a picture from sixteen shapes and fourteen tones. The Agent dashboard with its tabs is gone; links to it open the matching part of the details.
- An assistant's details say in one sentence how it acts (on its own, asking before it sends or changes anything) instead of offering a choice between two levels. Where "Act and report" is offered, one switch beside that sentence turns it on.
- In the desktop app, Chat and Work tabs sit at the top of the sidebar. Chat is a plain conversation with the model: it reads only what Sullam already holds (the Library, records, memory, earlier chats) and the web, changes nothing and reaches nothing on the Mac, calls started there included, and its sidebar leaves out the assistants, tasks and workflows; Work acts for you, on the Mac too, and asks first. The web and the phone have no tabs. The "Answer only" switch in the box's + menu is gone.
- The desktop app's Chat tab works beside each conversation's own Chat or Work mode (0.11.0). A message sent from the Chat tab is answered only, whatever the conversation's mode, so that tab shows no mode switch and no "Continue in Work"; a conversation started there is a Chat one. In the Work tab, on the web and on the phone, every conversation keeps its own Chat | Work switch.
- The README is now a short overview with a screenshot, quick start and links. Its full content moved into `docs/INSTALL.md` (installing and configuring), `docs/GUIDE.md` (what each part does, and known limits) and `docs/DEMO.md` (the ten-minute demo). `docs/README.md` lists every document.
- The Mac app starts sooner. It no longer waits for your Terminal's settings before opening its window: it asks for them in the background (giving up after five seconds), and only the server waits for the answer. The window then goes to Sullam as soon as the server says it is ready, instead of the app asking four times a second. On a test Mac, an ordinary start to Sullam's own screen went from 1.16 s to 1.04 s (median of 24 starts each).
- Closing Sullam's window on the Mac only hides it; Sullam keeps running, as before. Opening it again from the Dock, the menu-bar icon, a notification or a link is immediate and keeps the chat you were in, where you had scrolled and what you were typing. Up to 0.9.2 the window was rebuilt and Sullam loaded again. ⌘Q still quits.
- The window remembers whether it was maximised, and its size and place from before maximising.
- Each start adds one line to `logs/startup.log` saying how long each step took (window, your Terminal's settings, the server, the page). It stays on your Mac and is never sent anywhere.
- Long answers stay smooth while they are written. Only the part still being written is built again as words arrive; the paragraphs, code, tables and maths already finished are kept as they are, and code colouring and maths are worked out once. On a long answer (16,000 characters with code, tables and maths), each update of the screen takes about a fifth of the time it did (1.1 ms instead of 5.7 ms, at worst under 8 ms instead of over 20), so the words show on every frame as they arrive, where long answers used to be held back by up to a tenth of a second.
- Opening a conversation while Sullam is writing, or getting the connection back, joins the answer exactly where it is: each piece of text says where it goes, so nothing is repeated or lost. Up to 0.9.2 the page guessed from the words that overlapped, and could repeat or drop a phrase that came up twice.
- The sidebar no longer loads its lists again each time work moves on. Sullam sends just the line that changed (its name, pin, status, whether it is read) and the sidebar puts it in place: a 20-step task used to load both lists 52 times, now not once. The lists you saw last show at once when Sullam opens, before they have loaded.
- On "Automatic", a realtime voice that cannot start or does not connect is passed over for the other one in the same call: Grok Voice that refuses the key, cannot be reached or never connects moves the call to Gemini Live, and the call bar says so; only then does the call go on with the voice on this computer. A voice chosen by name in Settings is used as chosen, and a refused key is still reported rather than swapped for the voice on this computer at the start.
- A Grok or Gemini key that turns up in the environment after the first start is connected on the start that first sees it (`XAI_API_KEY`, `GEMINI_API_KEY`), once: a connection you remove stays removed (also one removed before this update), and a provider you already set up yourself, even switched off, gets no second connection. The Mac app also asks your login shell for these two keys, as it already does for the search path, so a key kept in a shell profile makes calls work without pasting it. Switch this off with `bootstrapModels: false`.
- A model connected from an environment key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY`) now becomes the default model for chat, so Internal work goes to it instead of the built-in offline model. This also happens on the first start after updating, on an existing data folder where the offline model is still the default and no admin has ever chosen one, even when the key was set only for calls (Grok or Gemini). Confidential and Secret work still goes only to a model allowed for it. An admin's own choice of default is kept. To keep the offline model as the default, set `bootstrapModels: false` or pick it in Admin → Models. Removing the default connection now hands the default back to the built-in offline model, whichever connection it was.
- "Weekdays", "every working day" and "every week" follow the weekend in the pack's calendar (`calendar: { weekend: [fri, sat] }`), not always Monday to Friday: goals, drafted workflows (with the built-in rules and with a connected model), `schedule_task`, the routine editor's first "Repeat" choice and its default, the morning briefing, the "next briefing" line and free time on the Mac. With no weekend set nothing changes, except that a weekday goal now names its days ("Weekdays (Monday to Friday) at 07:30"). Workflows saved before this keep the days they were saved with: one saved as Monday to Friday still runs Monday to Friday, and on a pack whose weekend is Friday and Saturday it now reads "Every Monday to Friday at …". Edit it and pick "every working day" to move it to the working week.
- Each request now tells the model today's Umm al-Qura (Hijri) date beside the Gregorian one, in the same time zone ("2 Rajab 1448 AH (Umm al-Qura)"), so "how many days until Ramadan?" or "remind me on 1 Shawwal" starts from the right day. It rides with the request, so the instructions stay the same from message to message.
- The daily backup and "Back up now" no longer hold Sullam still while they run. On Node 22.16 and later the database is copied with node:sqlite's online backup a few pages at a time, the copy is checked like a restore (on a thread of its own) before it counts, and the stored files are linked a few hundred at a time, so requests, live updates and answers being written keep moving: on a 55 MB database the longest pause went from 87 ms to 12 ms, and near the 2 GB size Sullam warns about it could be several seconds. A copy made this way can be larger than before, because it keeps the space left by deleted data. On an older Node, and for the backup made at start before an update, the copy is made with `VACUUM INTO` as before. One backup is made at a time ("Back up now" during the daily backup waits for it), and a backup cut short while Sullam runs is never listed or restored.
- Setting Sullam up for yourself, "Paste an API key" now opens one field inside setup instead of the team's Models page. Sullam tells the provider from how the key starts (Anthropic, OpenRouter, xAI, Google, Groq, otherwise OpenAI), and shows a short list of providers when it cannot. It tests the key with one short message and shows the provider's own words under the field when the key is refused; a refused key read as OpenAI's (other providers' keys start with `sk-` too) also gets the list. A working key is connected as your own account (in the cloud, the provider's usual model, no more than your own accounts may receive), and setup goes on to the next step. The key field is built so the browser does not offer to save the key as a password, and "Skip for now" waits while the key is tested. Setup for a team keeps its path, and the key form stays in Settings, under My AI accounts.
- An administrator no longer opens, follows live or downloads the files of a conversation that a person brought in from another assistant. These answer "not found". Sullam's own work in it stays in the job records, approvals and the ledger.

### Fixed
- A reply sent from a mail account signed in inside Sullam stays in its conversation (#682). The reply named only the message it answered, and at most the one before it, so mail programs that group by the whole chain could split a long thread. It now carries the thread's full list of messages, oldest first, then the one answered.
- A meeting added to a connected calendar lands at the right hour (#681). Sullam sent the start and the end as a bare time, which some calendars read as UTC and others in their own zone: four hours off for an office in Dubai. The time now carries its distance from UTC (`2026-12-15T09:30:00+04:00`), and a calendar that asks for the zone by name is given it.
- The network allow lists, the sites that may embed Sullam, connectors that run on the server, the upload limit, the pinned embedding model and the switches that turn text recognition and speech-to-text off can now be set in the config file (`egressAllow`, `personalHosts`, `linkAllow`, `embedOrigins`, `mcp.local`, `maxUploadMb`, `embedModel`, `reading.ocr`, `reading.speech`), not only in the environment; the environment still wins. The example file showed `SULLAM_EGRESS_ALLOW` under `egress:`, which invited a key that was then ignored; it now shows the real one. `docs/INSTALL.md` names each setting's key in the file, or says it is read from the environment only. An upload limit that is not a number (`SULLAM_MAX_UPLOAD_MB=200MB`) used to become no number at all, and a negative one refused every upload; either is now 200 MB, with a warning at start. A fraction such as `0.5` still works as before. Once `SULLAM_MAX_UPLOAD_MB` or `SULLAM_MCP_LOCAL` is set, the file's value is not read, even when the variable's value is not one Sullam accepts.
- An address inside the network is recognised however it is written. The rule for where Sullam may call (`SULLAM_EGRESS`), the check on a person's own AI account and the reader for pasted links now read an address into its numbers before judging it, so this computer, the private network and a cloud's metadata service are the same address when an IPv6 address carries them, in dotted or in hex form. A page read from an inside address an administrator allowed is filed under the organisation's default class in every spelling. A checked fetch (`egressFetch` in `server/integrations/egress.ts`) is there for every outbound call to use: it also judges a name by where it points each time, and checks every step of a redirect.
- Incidents (#568): a deadline under one hour is refused, as its message already said. A second person who can no longer read incidents (their role changed, or they were removed) is sent no more reminders, and the incident asks for someone else. A reminder that cannot be set (the person already has the most reminders waiting) is shown on the incident and in its timeline, with "Set them again". "Contain it" shows only the controls the reader may open, and none to an auditor. Changes to model names and to what people may choose about models, made while an incident is open, now go into its evidence file, as the card says.
- At "Act and report", a step is no longer refused because the second check gave no answer it could read, or ran out of room before it answered: you are asked about the step instead, and it does not count toward switching the check off. A model that thinks (Claude 5, GPT-5 and later, Gemini 3) now gets room for its thinking in the second check and in the check before "done": the thinking counts in the same limit as the answer, and 300 or 600 tokens could be used up before any answer was written. A check before "done" that was cut off at that limit is no longer read as if it were whole: it says "Could not check the result".
- A corrected fact replaces the old note instead of being kept beside it. "Moved to Riyadh" is no longer saved next to "Lives in Dubai": each note in memory carries a short handle the model can name, and when a related note is already kept Sullam asks whether the new one changes it or both stay true before saving. Only a note that says much the same thing, or a change to a fact that holds one value at a time (where you live, your manager, your name, time zone, office, currency or date format), is asked about: a second allergy, child or preference is saved at once. Without an AI model, the note is saved beside the related one and the reply names it.
- In Arabic, the chevron beside "Cannot open it" on a document's people now points down when the list is open; it pointed left open and closed. The "open elsewhere" icons now face the same way on every screen in Arabic (they were turned on two buttons only), and the play and fast-forward icons are drawn the same way everywhere, as in English (Continue in a chat, and Continue now and Skip the wait in routines, turned theirs). check-style part 6 now fails on `flip-rtl` written by hand on any icon, and on a class with a transform on an icon that turns by itself.
- A step whose input was cut off at the model's output limit (a long letter, sheet or form fill) no longer goes on with the half it got: nothing runs, no approval card is made, and the model is asked to make the call again. A step that leaves out a field its tool needs, or gives one of the wrong kind, is answered the same way with the tool's form, as steps through the list of more tools already were. What the tools already took still runs: empty text (an empty file, a cleared box), a number written as text, and "true" or "false".
- Opening the microphone for a call or for dictation can no longer stay on "Connecting…" for ever when the browser never finishes setting up its sound: that step now gives up after four seconds and uses the older sound path, and waiting for the browser to start the sound gives up after a second and a half.
- Statement import (#572): when a file cannot be read or an import is refused (too large, wrong type, missing columns, too many lines, a date or amount it cannot read, a preview that expired, "Nothing was imported" and the rows behind it), the import page now says so in Arabic when Sullam is in Arabic, with the row, the cell and the column name as they are in the file. An amount with brackets or a minus and also CR or DR, such as "(500.00) CR", was read as money out without a word; such a file is now refused as unclear, naming the row. "500.00 CR" is still money in, and "(500.00)" and "500.00 DR" money out.
- A Grok call that cannot connect at the start, or drops and cannot reconnect, now carries on with the next voice as a Gemini call already did, instead of ending.
- While Sullam uses an app on your screen, the display stays awake. Sullam's own clicks and typing do not count as you being at the Mac, so the display could dim, sleep and lock the Mac part-way through, which ended the work. Locking the screen yourself still stops it.
- Sullam's browser reads pages apart from the pages' own scripts. A page could change what its own scripts see of its text, links and buttons, and so show Sullam something other than what is on the page, or tell that Sullam was reading it. Now its reading and its steps run in a separate world on the page, as browser extensions do: the same page, none of the page's code.
- A window last left on a monitor that is no longer connected opens on the main display, instead of out of sight. It is never larger than the display it opens on.
- If the window's page crashes, Sullam loads it again instead of leaving an empty window. A second crash within a minute shows an error with Try again, and Show log opens the new `logs/desktop.log`. Crash reports are kept in Sullam's own folder on your Mac for 30 days, readable only by your account and never uploaded, so you can attach one to a support request.
- A model address with a user name and password in it (`https://name:password@host`) is refused when it is saved: put the key in the Key field, or a header under Headers. Such an address never worked (no call is made to it), but up to 0.9.2 the password was kept unlocked in Sullam's data and repeated in the connection's test result, in the error a chat showed and in the chat itself. At the first start of this version, an address saved like that keeps everything but the user name and password, and those copies lose them too.
- Forget in Memory removes every earlier wording of the note (the ones it replaced, and the ones a memory review merged into it), a change still waiting to replace it, and its words in saved memory reviews. Up to 0.9.2 the earlier wordings stayed in Sullam's data, and with memory reviews off they were never removed. Earlier wordings that were not forgotten now go on time (after 90 days; 30 for what a review set aside) whether or not reviews run.
- When the model declines a request, the answer says so ("The model declined to answer this request."), instead of saying the work could not finish within the step limit; a refusal part way keeps what was said, with a line saying the model declined to go on. An empty answer is called that. Claude's refusal and OpenAI's refusal text are both shown this way.
- After Stop, or when work fails, messages you sent meanwhile are not sent on their own: they stay under the message box as not sent, with Send now and the cross to take them back. Taking a waiting message back brings its files, skills and the Web switch back with its words.
- Memory reviews learn only from what you wrote. Requests that routines, your assistants, other apps (MCP, A2A, the API) or desk tasks put in your conversations, and Sullam carrying on alone after the step limit, are marked as not yours; a review never quotes them or learns from them.
- Two administrators changing Rules for everyone at the same time no longer undo each other's change: a change made on an older copy of the list is refused, and the page shows the current list to change again.
- Work that is not yours opens only when your clearance covers what it read. This holds for an administrator, an auditor, a desk's people and whoever must approve a step of it, and on every way in: the work's detail, its proof of work, the second check's decisions, the desk and history lists, search, the waiting approvals an administrator sees, and the live updates, which stop if the work rises above your clearance while you follow it. Below it the answer says your clearance does not cover the work, in English or Arabic. Each such opening is written to the activity record once a day for each person, naming the kind of work and its class but not its title (`scripts/clearance-check.mts`).
- While Sullam works, the Mac does not go to sleep on its own, so long work and running routines are not cut off. The screen still turns off and locks as usual, work waiting for you does not keep the Mac awake, and closing the lid still puts it to sleep. During a call the screen stays on.
- Single sign-on in the Mac app. "Continue with single sign-on" sends the window to your organisation's sign-in page; until now that page was shown with the app's whole connection to the Mac (notifications, folders, the phone switch, the microphone settings), and its next step was opened in your browser instead, so the sign-in never came back to Sullam. Now the sign-in page gets none of it, its steps stay in the window, and the window returns to Sullam when you are signed in. Only a sign-in started from Sullam's own button may leave Sullam's address, only to secure (https) pages, for at most 15 minutes.
- Any other redirect from a server to another site now opens in your browser instead of in the Sullam window, as links already did.
- The app accepts a message from a page only when it comes from Sullam's own page in that window, not from a frame inside it or another site.
- Choosing your organisation's server: an address that redirects elsewhere is no longer saved; the welcome screen asks for the final address.
- Claude Opus 4.8, 4.7, 4.6 and Sonnet 4.6 now think. These models think only when a request asks for it, and Sullam never asked, so they answered and worked through tools with no thinking whatever effort was chosen. Sullam now asks for thinking on them (without a temperature, which Opus 4.7 and 4.8 refuse). Their effort choices are corrected: Opus 4.7 and 4.8 offer Low to Max with Extra high, and Opus 4.6 and Sonnet 4.6 Low, Medium, High and Max (up to 0.9.2 Sonnet 4.6 dropped the choice). Opus 4.5 and older are not asked to think, and their conversations can now be shortened when they get long, as for other models that do not think.
- The line under the question moves while Claude, OpenAI and Gemini models think. These vendors send the model's thinking only when a request asks for a summary of it, and Sullam never asked, so a long think showed a still line for many seconds. Sullam now asks (Claude `display: summarized`, OpenAI `reasoning.summary`, Gemini `includeThoughts`); the summary is never part of the answer or the thread's messages. Only the chat turn asks, not background work such as titles and checks. A connection that refuses the request is asked again without it, and is not asked again for that model. Settings → Models → While a model works has a switch to turn it off (on by default).
- A change made with the sign-in cookie is accepted only from Sullam's own pages; the browser says where each request comes from. Embedded panels keep working, because the panel is Sullam's own page inside the frame; the page around it cannot make changes. Programs with an API token, MCP and A2A are unchanged. Single sign-on now finishes only in the browser that started it. On an https address the session cookie is called `__Host-sullam_session`; people already signed in stay signed in and move to the new name on their next visit. Plain http on a local network and the desktop app keep the old name.
- The count of wrong passwords and wrong phone codes, and the wait it leads to, is kept when Sullam restarts.
- Three buttons in Settings that show only an icon in a narrow window or on a phone (Save a copy under Backups, Edit beside a person on People, Add under Connectors) now tell a screen reader what they do, in English and Arabic; they were read as just "button". A person on the People list opens from the keyboard too: Tab to their name and press Enter or Space.
- A toast with an action, such as Undo after archiving a chat, stays at least 10 seconds instead of 4.2, so there is time to reach its button from the keyboard, and no toast closes while you are in another window. A screen reader reads each toast once, a failure at once and anything else when it is quiet; before, a failure could be read twice.
- With "reduce motion" on in your system, jumping to an item on Activity, to a run of a routine or to a workbook's sheet moves at once instead of gliding (a cited passage already did). Every scripted scroll now goes through one helper, the cited passage and the conversation's end included, and check-style part 8 fails on a smooth scroll written anywhere else.
- Settings → Models → While a model works no longer says, in English or Arabic, that Gemini bills the summary of its thinking. Gemini bills its thinking whether or not the summary is shown, so showing it adds nothing to the cost (#564).
- "Active today" on the administrator's overview counts the people who used Sullam today (#683). It counted sign-ins in the last 24 hours, and a session lasts seven days, so someone who signed in on Sunday and worked every day was not counted from Monday on. The time a person was last here is now noted when they use Sullam, at most once every five minutes each; an open tab left alone, and a program with a token, do not count.

### Checked
- `mac-files-check` no longer stops with an error in a checkout that sits inside a folder Sullam refuses by name, such as a git worktree under `.claude`. Sharing such a folder is refused, as it should be, so the check now says that the one part needing it is not tried there and runs the rest; CI tries it.
- `command-check` passes on a Mac where Apple's `python3` has never run, such as a new CI machine: it runs it once outside the command box first. The first run there has to write a file the box does not allow, so the commands that keep running never started and four checks failed in CI's Mac job.
- CI now also runs on every push to `develop`, not only on pull requests and on `main`, so each merge gets its own answer (#47): a run for a merge has a group of its own, where in a group shared by the branch GitHub cancelled a run still waiting when the next merge arrived. A newer push to a pull request stops the run it replaces. When a run fails, everything each check printed is kept as a download for 14 days (`run-checks.mts --log`), where before only the last lines of a failing check were shown. The checks that drive macOS itself run on a Mac after each merge and at night, and the full run (`npm test`) is made each night on `develop`, once this workflow is on `main`. The actions the workflow uses are pinned to a commit, Dependabot proposes their updates, and `.nvmrc` names the Node the project builds on (#555).
- No key or token is committed (`scripts/no-keys-check.mts`, #555). Every tracked file is read for strings shaped like a provider key, an access token or a private key, and one found fails the run, in CI and in `npm run test:core`. The finder is tried first on keys made up inside the check, so a rule that stopped matching fails too; a stub key file written by another check is not counted.
- Data class and clearance are worked out in one place (`scripts/clearance-check.mts`). A conversation's class is the highest its work reached: its own work, the work behind answers a branch copied, the conversation a side chat reads, and anything of a higher class put into it; nothing lowers it. One rule says whether a person's clearance covers a class, a reading of something that is not one's own is written to the activity record once for each person, thing and day, and a live stream can be asked again for every event, so what a listener is sent can stop when the thing changed.
- Where a call may go is checked spelling by spelling (`scripts/address-check.mts`): every form of an inside or metadata address, a name that points at one, a person's own AI account, the link reader on the wire, and each step of a redirect. Characters nobody sees have a check of their own (`scripts/invisible-check.mts`): hidden ones are removed, counted or shown as marks, and Arabic, Persian and Malayalam text keeps the joiners and direction marks it is written with.
- One person cannot reach another person's things by their id (`scripts/route-access-check.mts`, #265). The check seeds a conversation, files, records, a desk review, an assistant and more for one officer, then calls every route that takes an id as a second officer in another group with those ids, and fails on any answer that lets the second officer in or carries the first one's words. Routes meant to be shared are on a short list with the reason for each. A new route with an id that is not tried and not on that list fails the check, so the next one cannot be forgotten.
- CI's Mac job runs every check marked as needing macOS (`run-checks.mts --mac`), not a list of six names, so a new Mac-only check is run without anyone remembering to add it. `--list` names the checks a run would start and starts none.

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
