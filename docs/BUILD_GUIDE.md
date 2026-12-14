# Sullam POC build guide

Sullam is an AI-native work platform that a client installs inside its own environment (its own
servers or cloud account). There is no central SaaS and no public sign-up. Each installation is
configured per client: models, sign-in (SSO), modules, workflows, branding. The product is generic;
a "pack" (see `docs/PACK_FORMAT.md`) turns it into one organisation's product. The demo pack is a
fictional municipality, "Wadi Al Noor Municipality / بلدية وادي النور".

This POC will be shown to investors and vendors. It must actually work end to end with the
built-in offline demo model, look polished in English and Arabic (RTL), and work on a phone.

## Hard rules

- Everything is fictional. Never put real organisations, products, projects or people into code,
  seed data, comments or UI copy. Use only the demo pack's names.
- Touch only the files you own (below). If you need a change in a shared file, do not make it:
  write it in your final report and the owner will apply it.
- Do not start servers on ports, do not use the network, do not install packages. Everything you
  need is already in `node_modules` (hono, jose, croner, yaml, marked, dompurify, unpdf, mammoth,
  @huggingface/transformers v3, lucide-react, react 19). Node 24 with built-in `node:sqlite`.
- Run TypeScript with `node --import tsx file.mts` (the `tsx` CLI does not work here).
- Type-check with `npx tsc --noEmit -p tsconfig.json`. Fix every error in your own files. Other
  helpers work at the same time, so ignore errors in files you do not own.
- Check the browser bundle with `npx vite build` (it writes `dist/web`, that is fine).
- Test server routes with the smoke script. It boots against a throwaway database, signs in as
  `SMOKE_USER` (default `u_aisha`, the admin) and prints status and body:
  `node --import tsx scripts/smoke.mts "/api/me" "POST /api/library/search {\"q\":\"senior\"}"`
  Set `SMOKE_USER=u_noura` (officer, Arabic, confidential) or `u_sara` (internal clearance) to
  check access rules.
- UI copy is plain, short and bilingual: every visible string goes through `t('English', 'عربي')`
  or `tx({en, ar})` from `useI18n()`. Arabic must be natural Modern Standard Arabic.
- Use logical CSS properties (`inset-inline-start`, `margin-inline-end`, `padding-inline`) so RTL
  works. Icons that point along the line (arrows, chevrons, opening elsewhere, sign in and out, send,
  side panels: `MIRROR` in `scripts/gen-icons.mts`, written to `web/ui/icon-set.ts`) turn round in RTL by
  themselves, and every other icon is drawn as it is; never add `flip-rtl` to an icon (check-style fails
  it). To turn an icon everywhere, add it to `MIRROR` and run the script. An icon in `MIRROR` takes no
  class with a transform (a chevron that rotates when open): show `chevron-down` instead.
  `mirror={false}` keeps one as drawn beside text that has its own direction.

## Architecture in one screen

```
server/
  index.ts         listens on a port, serves dist/web
  boot.ts          registers features → migrate → seed on empty DB → start() → mount /api
  app.ts           session, /me, SSE /api/events, ledger, notifications, /api/search
  config.ts        sullam.config.yaml + SULLAM_* env; seal()/unseal() for secrets; DataClass
  db.ts            node:sqlite; registerMigration(id, sql), all/get/run/tx, J()/P()/hydrate(), uid(), now(), get/setSetting
  auth.ts          users, sessions, loadUser/requireUser/requirePerm(perm), newApiToken(userId, name, scopes)
  policy.ts        roles + can(user, perm), canSee(user, cls, acl), decide({risk, rung}) (Trust Ladder), gateCheck
  ledger.ts        record({actor, actorType, action, subject, deskId, jobId, summary, data}) hash-chained audit
  events.ts        publish(topic, type, data) / subscribe. Topics: global, user:<id>, job:<id>, thread:<id>, records
  notify.ts        notify(targets, {kind, title, body, href, attention}) → bell + live event
  records.ts       generic module records: createRecord/updateRecord/listRecords/getRecordFor/recordHistory, setEntityMeta
  search.ts        registerSearchProvider(id, (user, q, limit) => SearchHit[], kinds?) for the ⌘K palette; searchKinds → {hits, more}
  lifecycle.ts     seedAll(), resetAll() (Admin → Reset demo)
  feature.ts       Feature {id, register(api), seed(pack), start(), reset(), mountRoot(app)}
  seed/pack.ts     loadPack(dir) → { meta, modules[], records{}, library{files}, desks[], tests{}, history{}, signals{}, routines[] }
  providers/       model connections, aliases, adapters, router (route → chatStream/complete/ask)
  agent/           tool registry (tools.ts), startJob contract (api.ts), the harness (core owner)
  kb/              knowledge layer (Library). Public API: kb/api.ts
  modules/         module registry + auto tools (Apps)
  routines/        automation engine
  desks/           desks, Trust Ladder, lessons (core owner)
  admin/           admin APIs
  integrations/    MCP server + client, A2A card, API tokens
web/
  lib/             api.ts (api(), useApi(), useEvents()), router.tsx (hash routes, Link, navigate), i18n.tsx, session.tsx
  ui/index.tsx     shared kit: Icon, Badge, Cls, RungBadge, Avatar, Empty, Loading, PageHead, Tabs, Seg, Switch,
                   Field, Stat, Meter, CountUp, RelTime, Section, Kbd, CopyButton, Modal, openSheet/closeSheet,
                   toast, confirmDialog, Dropdown, Markdown
  shell/           frame (rail, sidebar, main, job panel), ⌘K palette; panel.ts has openJob(jobId)
  pages/<area>/    index.tsx exports `area: AreaDef` and `routes: PageRoute[]` (see web/lib/area.ts)
  styles/          tokens.css, base.css, components.css, shell.css
```

Each feature folder's `index.ts` exports `feature: Feature`. Register routes on the `api` Hono
instance under your own prefix (`api.route('/library', router)`), tables with
`registerMigration('<nnn>_<name>', sql)` at import time (pick an unused number range: models 010-019,
knowledge 030-039, modules 040-049, routines 050-059, admin 060-069, integrations 070-079; core uses
000-029 and 080-099). Seed from the pack in `seed(pack)`. Every user-facing route uses
`requireUser` (or `requirePerm('admin')` etc.) and applies `canSee()` for classified data.

Read the auth/session code in `server/auth.ts` and `server/app.ts` before adding sign-in paths.

## Product rules that shape every screen (from the UX system)

1. See the work: agents show plain step logs ("Read Policy §4.2", "Checked 14 files"), never fake progress bars.
2. Ask before acting: risky actions pause for a named person; a Stop control is always visible on running work.
3. Show sources: answers cite numbered sources `[1]` that open the exact passage.
4. Improve in the open: lessons, tests and rung changes are visible, approved by people, and logged in the Ledger.
5. Arabic and English are equals: both everywhere, RTL perfect, numbers formatted per locale.

Avoid: mascots, credit/usage meters for end users, a node-canvas as the first thing a business
user sees, thumbs up/down as the only feedback.

Visual language (already in the CSS): warm paper background, ink rail, teal accent for action,
saffron "attention" for "needs you", red only for stop/failure. Display headings use
`.page-head h1` (Geist semibold, tight tracking); Arabic switches to IBM Plex Sans Arabic automatically.
Prefer the existing classes: `.page`, `.page-head`, `.card(.pad/.raised/.attention)`, `.card-head`,
`.card-body`, `.card-foot`, `.btn(.primary/.ghost/.sm/.icon)`, `.badge(.accent/.attention/.ok/.danger)`,
`.table-wrap > table.table`, `.list > .list-item`, `.kv`, `.tabs`, `.seg`, `.grid.c2/.c3/.c4`,
`.row`, `.col`, `.muted`, `.small`, `.tiny`, `.caps`, `.stagger` (entrance animation), `.side-head`,
`.side-body`, `.side-group`, `.side-item(.on)` for contextual sidebars. Put area-specific CSS in
`web/pages/<area>/<area>.css`, import it from your `index.tsx`, use only CSS variables from
`tokens.css`, and prefix selectors with your area name to avoid collisions. Check light and dark
themes and widths of 390px, 1024px and 1440px.

## Model access rule (demo model)

The installation always has the built-in offline model ("Sullam Demo", provider kind `demo`).
Features that need structured output from a model (manifests, routine drafts, lesson wording,
digests) must work with it. Pattern:

```ts
import { route, complete } from '../providers/router.ts';
const d = route({ purpose: 'agent', dataClass: 'internal' });
if (d.connection.kind === 'demo') { /* deterministic, rule-based result */ }
else { const r = await complete(d, { messages: [...] }); /* parse r.text, fall back to rules on failure */ }
```

Record which model ran (d.alias.name, d.reason) wherever you show the result.

## Search providers

Register a ⌘K provider for what you own. With an empty query, return a few recent or
attention-worthy items (set `attention: true` only when a person must act). `href` is an in-app
hash route such as `#/library/doc/<id>`. Kinds: chat, desk, document, record, routine, job, person,
module, action.

## Ownership

| Owner | Server | Web |
| --- | --- | --- |
| Core (lead) | app.ts, auth.ts, boot.ts, db.ts, events.ts, ledger.ts, notify.ts, policy.ts, records.ts, search.ts, lifecycle.ts, seed/*, agent/*, desks/*, providers/demo.ts | web/lib/*, web/ui/*, web/shell/*, web/styles/*, web/agent/*, pages/home, pages/desks, pages/activity, pages/ledger |
| Models, Admin, Integrations | providers/* except demo.ts, admin/*, integrations/* | pages/admin |
| Knowledge | kb/* (keep kb/api.ts signatures) | pages/library |
| Modules and Routines | modules/*, routines/* | pages/apps, pages/routines |

Docs: add your own `docs/<AREA>.md` (short: what exists, endpoints, how to extend).

## Contracts other owners rely on

- `server/kb/api.ts`: `searchKnowledge(user, q, opts)`, `getDocumentFor(user, id)`, `recordGap(...)`.
- `server/agent/tools.ts`: `registerTool(def)`; tools call `ctx.cite({...})` for every source they
  return and `ctx.touchClass(cls)` when they read classified data.
- `server/agent/api.ts`: `startJob({title, prompt, userId, deskId, origin, mandate, background})`
  returns `{jobId, threadId, done}`. Available after boot (the harness registers itself).
- `server/providers/router.ts`: `route({aliasId?, purpose, dataClass, userId?})`, `chatStream`,
  `complete`, `ask`, `RouteError`. Keep these signatures working.
- `GET /api/models/available` (Models owner): aliases the signed-in user may pick in the composer:
  `{ aliases: [{ id, name, purpose, maxClass, residency, kind, personal, isDefault }] }`.
- Web: `openJob(jobId)` from `web/shell/panel.ts` opens the live job panel from anywhere.
- Record detail page lives at `#/record/<id>` (Apps owner); desks and search link there.
