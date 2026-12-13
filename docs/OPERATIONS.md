# Operations: security, speed and memory

What was hardened and measured in November 2026, and what IT should know to run Sullam. All
numbers come from the development laptop (Node 26, the demo pack, a throwaway database). They
show the size of each change, not a capacity promise. Each fix has an end-to-end check in
`npm test` (sections "5e. Reading files" and "5f. Hardening").

## Security hardening

| Area | What Sullam does now | Code |
|---|---|---|
| Page headers | Strict content policy on every page (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, a Permissions-Policy, and HSTS when the public address is https | `server/app.ts` (`securityHeaders`) |
| Cookies and sessions | The session cookie is `Secure` and named `__Host-sullam_session` when the public address is https (`sullam_session` on plain http). A change signed by it (and a sign-in) is accepted only when the browser says it came from Sullam's own address (`Sec-Fetch-Site`, else `Origin`), and never with a plain-text or form body (415). A system in `SULLAM_EMBED_ORIGINS` (`embedOrigins` in the config file) may show the panel but is not trusted to make changes; the panel's own requests are same-origin. API tokens are unaffected. Single sign-on finishes only in the browser that started it (a ten-minute cookie holding a hash of its state). Expired sessions are cleared at start and every six hours | `server/auth.ts` (`sameOriginWrites`), `server/admin/identity.ts`, `server/boot.ts` |
| Uploaded active files | Only photos, PDFs, audio, video and plain text open in the browser. Web pages, SVG and everything else download (`Content-Disposition: attachment`), and text types also get a `sandbox` content policy, so nothing uploaded runs inside Sullam | `server/files.ts` |
| Answers | An answer is written by a model and carries outside text, so the page keeps only what markdown makes: headings, paragraphs, lists, quotes, tables, code, links, pictures and emphasis. No form, field or button, no style (as an element or an attribute), no svg, MathML, player or frame, and no class, id or data of the answer's own; a task list's boxes are drawn as characters. A link that leads to another site however it is written (`//host` too) opens as one. Maths is typeset afterwards from its TeX alone | `web/ui/markdown.tsx` |
| Characters nobody sees | Direction overrides and isolates, zero-width characters, the tag block and other invisible characters are written out as a mark (‹U+202E›) wherever a person approves something: the card's sentence, a file's name and its before-and-after, and Telegram. A new file or folder name and a mail address may not hold one. Text from a `sullam://ask` link reaches the quick-ask box without them, at most 1,000 characters, marked as coming from a link. Joiners inside Arabic, Persian and Indic words are kept | `server/invisible.ts` |
| Zip bombs | Word, Excel, PowerPoint and OpenDocument files and zips of skills are checked before unpacking: at most 10,000 parts and 300 MB (20 MB for skills), and 64 MB of text a reader holds whole, first as declared, then by actually counting while streaming. A long Word file is read paragraph by paragraph, and an Excel sheet only up to the rows taken from it | `server/kb/formats.ts` (`openZip`), `server/kb/ingest.ts` (`parseDocx`), `server/skills/package.ts` |
| PDFs | Embedded images larger than 40 megapixels are skipped | `server/kb/ingest.ts` |
| Live updates | Topics a person may not see are dropped (unknown topics fail closed), at most 16 topics per connection, and a connection that falls 500 events behind is told to reload instead of growing the server's memory | `server/events.ts`, `server/app.ts` |
| Model addresses | Cloud metadata and link-local addresses are never called, by anyone, unless listed in `SULLAM_EGRESS_ALLOW` (`egressAllow` in the config file). Personal model accounts must use https and a public address, including after DNS lookup; `SULLAM_PERSONAL_HOSTS` (`personalHosts`) adds exceptions | `server/integrations/egress.ts`, `server/providers/routes.ts` |
| Chat apps | A chat app (Telegram) is an outside destination. An administrator sets, on Settings → Reaching you, whether people may use one and the highest class whose words it may carry: off, up to Internal (the default) or up to Confidential; Secret work's words never go there. Above that limit, and with a person's "Hide details" on, it gets a fixed line. Off, no bot is connected or listened to and nothing is sent; with `SULLAM_EGRESS=local-only` the same. Each message sent and each change of the rule is in the activity record | `server/resident/outside.ts`, `server/resident/telegram.ts` |
| Request sizes | A request's bytes are counted as they arrive and it is refused as soon as they pass its route's limit, whatever it says its type is: JSON at most 2 MB on every route; a form with files only on the routes that take files, each with room for what it accepts (25 MB for a file in the message box or the Library, 60 MB for a review's documents, 4 MB for a zip of skills, and so on), never more than `SULLAM_MAX_UPLOAD_MB`. Search results are limited to 1–50, personal preferences to 100 keys and 32 KB | `server/app.ts` |
| Fair use | One person can have at most `SULLAM_MAX_JOBS_PER_PERSON` (default 3) jobs working at once. Routines and jobs waiting for someone's answer do not count. The next request gets a polite "you already have 3 jobs working" | `server/agent/harness.ts` |
| Shared models | At most `SULLAM_MAX_MODEL_CALLS` (default 8) model requests run at once; the rest wait in line. A call that fails before writing anything because the model was busy, overloaded or dropped the connection is tried again twice (after 1.5 s and 5 s), with a "The model was busy" step in the job | `server/agent/harness.ts` |
| Waiting jobs | A job waiting for an approval or an answer is stopped after `SULLAM_WAIT_DAYS` (default 14) days and the person is told, so its working state does not stay in memory for good | `server/agent/harness.ts` |
| Conversation memory | A request carries the last 16 messages of its conversation (older ones shortened) and, in a longer conversation, its opening message. Source numbers are removed from earlier answers, because numbers start again with every request | `server/agent/harness.ts` |
| Local agents | Sullam advertises no file or terminal access to them; each job gets its own working folder; every permission they ask for goes to a person; their process groups are stopped on shutdown | `server/agents/acpClient.ts` |

## Speed and memory

| Change | Before | After |
|---|---|---|
| Prepared statements reused (500-entry cache) | 10.8 µs per query | 1.3 µs (8.4× faster) |
| Lookup indexes (`090_lookup_indexes`) plus the cache, median API time | `/api/me` 0.08 ms · Library list 0.30 ms · routines 0.49 ms · search 1.70 ms (p95 3.10) | 0.06 · 0.20 · 0.36 · 1.32 ms (p95 1.53) |
| Office "zip bomb" (398 KB file that unpacks to 419 million characters) | 629 ms and +1 GB of memory, then indexed | Refused in 5 ms; 280 ms and +91 MB when the file lies about its size |
| PDF read one page at a time, with clean-up between pages | 1,500 pages: longest pause 1,562 ms, 350 MB | 99 ms, 288 MB |
| Speech-to-text moved to a helper process | Longest pause 578 ms, main process 1.1 GB | 21 ms, main process 62 MB |
| Web app: icon set trimmed, admin screens loaded on demand, files pre-compressed | Main script 1,459 KB (427 KB gzip) | 914 KB (281 KB gzip, 229 KB brotli) |
| Daily backup and "Back up now" copy the database with node:sqlite's online backup, 100 pages a step, check the copy on a thread of their own and link the stored files a few hundred at a time (Node 22.16 and later; measured in December on Node 22.23, a 55 MB database with 450 stored files) | Longest pause 87 ms (`VACUUM INTO`, still used on an older Node) | 12 ms |

"Longest pause" is the longest time the server could not answer anyone else (event-loop delay)
while the work ran.

## Model tokens

With `SULLAM_TOKEN_SAVER` on (the default), the agent loop:

- sorts its tool list and keeps the system prompt stable, so vendors can cache the start of every
  request (Anthropic `cache_control`, OpenAI `prompt_cache_key`);
- gives a desk's job the search and read tools of every module but only its own module's create
  and update tools, each of which carries a full record schema;
- keeps the last four earlier messages whole and shortens older ones;
- replaces tool results from earlier turns with a one-line note once a job's results pass about
  24,000 characters (the newest turn stays whole).

Measured on eight questions in one conversation with the offline demo model:

| Conversation | Saver off | Saver on |
|---|---|---|
| On the Licensing desk | 100,280 input tokens | 84,645 (−16%) |
| Not on a desk | 98,025 | 97,225 (−1%) |

The demo's search results are short, so the fourth rule never triggered here; it matters for long
documents and long jobs. Vendor caching is not counted in these figures. Each job records what it
sent, what it would have sent without the saver, and what the vendor reported as cached.

## Running it

- **Build.** `npm run build` builds the web app and writes `.br` and `.gz` copies. The server sends
  them when the browser accepts them; files under `/assets/` are cached for a year, everything else
  is revalidated.
- **Stopping.** On `SIGTERM` or `SIGINT` Sullam stops taking requests, closes open connections,
  stops routines, watches and helper processes, stops local agents (waiting up to two seconds),
  then closes the database.
- **One Sullam per data folder.** Two Sullams on one data folder would run every schedule twice and
  split the activity record, after which no later backup can be restored. So a second one started on a
  folder in use stops within seconds, before it opens anything, with exit code 73 and a message naming
  the process that holds the folder; one that is still stopping gets five seconds to let go. The hold
  is the operating system's lock on `sullam.lock` in the data folder (`sullam.lock.json` says who holds
  it), so a crash leaves nothing to clear; do not delete `sullam.lock` while Sullam runs. Keep the data
  folder on a local disk or volume: a network file system that does not pass file locks on cannot keep
  two apart. `npm run admin` is not held back (see [Getting back in](#getting-back-in)). When updating,
  stop the old Sullam before the new one starts: Compose and systemd do; on Kubernetes use the
  `Recreate` strategy, since a rolling update starts the new pod first.
- **Memory.** Plan about 300 MB for the server, plus about 1.5 GB for the speech helper when
  built-in speech-to-text is on. Text recognition uses one worker thread.
- **ffmpeg.** Built-in speech-to-text needs ffmpeg (`SULLAM_FFMPEG` if it is not on the path). The
  Docker image includes it.
- **Back-ups.** Back up `SULLAM_DATA_DIR`: the database, uploaded files and `.secret.key`.
  Sullam's own backups (Settings → Backups) made while it runs copy the database's pages as they are,
  space left by deleted data included, so a copy can be larger than the database's contents (and than
  a backup made on a Node older than 22.16, or before an update at start, which uses `VACUUM INTO`).
- **Secrets key.** To keep the key in a vault instead of `.secret.key`, set
  `SULLAM_SECRET=base64:<content of .secret.key>`: the same key, so nothing needs entering again. Each
  start checks that the key opens what is stored and stops with a plain message if it does not.

## Getting back in

For when the only administrator forgot their password, or the identity provider is down while
`SULLAM_AUTH_MODE=oidc` keeps password sign-in closed. Run these on the server, in the Sullam folder,
with the same settings Sullam starts with (`SULLAM_DATA_DIR`, `SULLAM_CONFIG`). Sullam can be running
or stopped. With Docker, put `docker compose exec sullam` in front.

```bash
npm run admin -- list                         # who is here, and which ways of signing in are open
npm run admin -- reset-password <email>       # a temporary password; they choose their own at next sign-in
npm run admin -- create-admin <email> [name]  # a new platform admin with a temporary password
npm run admin -- enable <email>               # switch a person who was switched off on again
npm run admin -- unlock <email>               # end the wait after too many wrong passwords
npm run admin -- disable-sso                  # turn single sign-on off, which opens password sign-in
```

It opens the database and nothing else, and writes each change to the ledger as made at the server.
It refuses to run while a restore is waiting for the next start, and on a data folder that this
version of Sullam has not opened yet. Single sign-on keeps its settings when turned off this way: turn
it on again in Admin → Sign-in once the provider answers.

## Known gaps

- A personal account's address is checked when it is saved, not on every call, so a DNS name
  that later points inside the network is not caught.
- Reading a large PDF still pauses the server for about a tenth of a second at the start.
- Recordings are transcribed while they upload, so a long one keeps the upload open.
