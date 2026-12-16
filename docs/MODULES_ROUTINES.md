# Apps (modules) and Routines

Apps give Sullam typed lists to work in. Routines automate the next step on those lists. Both are
data: a YAML manifest or a routine definition, registered at boot or installed live. No rebuild is needed.

Code lives in `server/modules/*`, `server/routines/*`, `web/pages/apps/*` and `web/pages/routines/*`.
Migrations use 040–049 (modules) and 050–059 (routines).

## 1. Module manifest

Pack manifests live in `packs/<pack>/modules/<id>.yaml`. Their sample records live in `packs/<pack>/records/<module>.json`.

```yaml
id: contracts                    # snake_case, unique; becomes the tool prefix
version: 1.0.0
name: { en: Vendor contracts, ar: عقود الموردين }
description: { en: "…", ar: "…" }
icon: file-pen-line              # any canonical lucide name (aliases render as a dot)
category: core | industry | addon | custom | template
entities:
  - id: contract
    label:  { en: Contract,  ar: عقد }
    plural: { en: Contracts, ar: العقود }
    titleField: ref              # shown as the record title and in citations
    subtitleField: vendor
    statusField: status          # drives the board, the stepper and status_changed events
    classification: internal     # public | internal | confidential | secret
    acl: [group:procurement, role:admin]   # null = everyone who can see the class
    fields:
      - { id: ref, type: text, label: { en: Reference, ar: المرجع }, required: true }
      - { id: value, type: money, currency: AED, label: { en: Value, ar: القيمة } }
      - { id: vendor_id, type: ref, entity: vendor, label: { en: Vendor, ar: المورّد } }
      - id: status
        type: status             # ordered states; the order is the stepper order
        label: { en: Status, ar: الحالة }
        options:
          - { id: draft,  en: Draft,  ar: مسودة,  tone: neutral }
          - { id: active, en: Active, ar: سارٍ,   tone: ok }
    views:
      - { id: all,   type: table, label: { en: All, ar: الكل }, columns: [ref, vendor_id, value, status] }
      - { id: board, type: board, label: { en: Board, ar: لوحة }, groupBy: status }
    events: [created, updated]
tools:                            # custom actions (see §2)
  - { id: send_letter, entity: contract, risk: external, title: { en: Send letter, ar: إرسال خطاب } }
```

- **Field types:** `text`, `longtext`, `number`, `money`, `date`, `datetime`, `boolean`, `select`,
  `multiselect`, `status`, `email`, `phone`, `url`, `user`, `person`, `ref`, `file`.
- **Labels:** every label is `{en, ar}`. The installer calls `setEntityMeta`, so generic records,
  search, the ledger and history all use these labels.
- **Where manifests come from:** the client pack, the built-in catalogue (`server/modules/builder.ts`),
  or the AI builder. Installed manifests are stored in the DB, so custom apps survive a restart.

## 2. Agent tools (registered automatically per entity)

| Tool | Args | Risk |
|---|---|---|
| `<module>_<entity>_search` | `{q?, status?, limit?}`, one line per hit: `<title> · <status> — <summary>` | read |
| `<module>_<entity>_get` | `{id}`, where `id` may also be the title or reference (e.g. `TL-2026-0408`) | read |
| `<module>_<entity>_create` | `{data: {...}}` | write |
| `<module>_<entity>_update` | `{id, patch: {...}}` | write |
| custom, e.g. `send_letter` | `{id, ...}`, e.g. `{id, letter?}` | as declared (`external` always asks) |

- **Citations:** every tool that touches a record calls `ctx.cite({recordId, title, url: '#/record/<id>'})`
  and `ctx.touchClass(record.classification)`.
- **Permissions:** access and write checks reuse the record ACL, so the agent can never see more than the user.
- **Uninstalling:** tools unregister when an app is uninstalled. Its records are archived, not deleted,
  and reinstalling brings them back. If workflows, imports, links, document checks, connected systems
  or desks use the app, uninstalling waits until that list is confirmed, then pauses those workflows.
  Installing it again offers to resume them.

## 3. Installing an app

- **Catalogue:** `POST /api/modules/:id/install` and `/uninstall`, admin only.
  - Install registers the entities and tools, seeds the samples once, writes a ledger entry
    (`module.installed` or `module.uninstalled`) and publishes `global` `modules.changed`.
  - Core pack apps cannot be uninstalled.
- **AI builder:** `POST /api/modules/draft {prompt}` returns a manifest preview and the model that produced it.
  `POST /api/modules/drafts/:id/install` installs it.
  - With the demo model, keyword rules build the manifest (contracts, inspections, bookings, assets,
    projects…), with a generic tracker as the fallback.
  - Real models are asked for JSON. If parsing fails, the rules take over.
- **New pack app:** add the YAML and the sample records, then reset the demo.
- **New catalogue app:** add an entry to `builder.ts`.
- **Changing an installed app:** an administrator previews the difference, in English and Arabic, and
  cannot publish until each removed status says where its records go (`POST /api/modules/:id/preview`,
  then `/publish`). Each moved record keeps the old value in its history. One activity line names both
  versions. `POST /:id/rollback` puts the earlier version back, and the app's tools follow it. A workflow
  that used a removed field is paused and its owner is told. `POST /:id/update-from-pack` applies a newer
  copy only when someone asks; starting Sullam does not. `GET /:id/dependents` lists what uses the app.

## 4. Workflows

People see these as **Workflows** (سير العمل); the code, tables and routes keep the older name
"routines". A workflow is **When** (trigger) → **Check** (conditions) → **Do** (ordered steps). It
is stored in `routines`, and its runs are stored in `routine_runs` with per-step results. A run
keeps a copy of the definition it started with, so editing a workflow never changes running cases.

**Triggers**

| `type` | Fields | Notes |
|---|---|---|
| `event` | `module, entity, on: created\|updated\|status_changed, to?, field?` | from the `records` events topic |
| `schedule` | `cron` (5 parts, office time zone), `catchUp?` | croner. On start, the latest slot missed while Sullam was off is recorded and the owner is told. `catchUp: true` runs that slot once and says how late. |
| `webhook` | none | `POST /api/routines/:id/hook?token=…` or the header `x-sullam-token`; body `{ref?, recordId?, vars?}` |
| `manual` | none | Run now, or a dry run |

**Conditions:** `{field, op, value}`. Ops: `eq neq empty not_empty gt lt contains in within_days
older_than_days`. `created_at` and `updated_at` can be used as fields.

**Steps** (`label?: {en,ar}` overrides the generated sentence; `when?: [conditions]` runs a step only
for some records and marks it "skipped" otherwise)

| Type | Params | Side effect |
|---|---|---|
| `check` | `conditions` | stops the run quietly if a condition fails |
| `approval` | `approvers[]` (`u_x`, `role:x`, `group:x`, `assignee`, `owner`), `mode: any\|all\|sequence`, `sla_hours?`, `escalate_to?`, `show?[]`, `on_reject?{field,value}` | waits for people; see Sign-offs |
| `set_field` | `field, value, target?` | record update (ledger); `target` is a link field, so the linked record is updated |
| `add_note` | `text` | record note |
| `draft_message` | `to, template?, text?, write_to?` | draft only, never sent |
| `wait` | `days/hours/minutes` | persisted; a ticker resumes it after a restart |
| `remind` | `to` (`assignee`, `owner`, `u_x`, `role:x`, `group:x`) | re-checks the conditions first, then notifies |
| `notify` | `to, title?, text?, content?` | in-app notification (`notify.ts`) |
| `run_agent` | `prompt, write_to?, output?, may_change?` | `startJob({background:true})` under the owner, with the reading tools only unless `may_change`; never on the owner's "Always allow"; a run on a record, or a step set up after outside text (`outside`), starts marked as outside text |
| `create_record` | `module, entity, data` | new record |
| `create_series` | `module, entity, link, count, every_months, start, data` | one linked record per period (instalments, inspections); skipped if they already exist |
| `call_system` | `connector, operation` | calls an outside system (simulated or live) and saves the response fields on the record |
| `webhook` | `url, method` | outside the organisation; only recorded unless `routines.webhooks.allowEgress` is on |

**Templates.** Fields are `{{title}}` and `{{field_id}}`. Variables come from earlier steps, e.g.
`{{digest}}` from `run_agent output: digest`.

**Authority**
- A live routine acts as its owner, the person who published it. Only a desk owner or an admin can publish.
- Each side effect writes its own ledger entry, e.g. `routine.notified`, `record.updated` or `routine.job_started`.
- When `emergency_stop.active` is on, a run is skipped and the reason is logged.
- A routine may trigger another one, up to 3 levels deep.

**Sign-offs.** An `approval` step waits until the people asked answer with
`POST /api/routines/runs/:runId/decide {decision: approve|reject, comment}`.
- `any`: the first approval settles it. `all`: everyone must approve. `sequence`: one after
  another, each with a fresh deadline.
- Declining needs a reason. It ends the run, notes the reason on the record (and applies
  `on_reject`), and tells the person handling the case.
- When `sla_hours` passes, the step is handed to `escalate_to` once, and the person it was handed
  to answers on behalf of those who did not. **The clock never approves**, `skip-wait` refuses a
  sign-off, and only the people asked can answer (others get 403).
- Waiting sign-offs appear in the approver's Needs you (kind `signoff`, with `due`) and as a card
  on the record. Ledger actions: `routine.signoff_requested`, `_approved`, `_declined`, `_escalated`.
- Lint warns about a deadline with no escalation contact and an escalation contact no one holds.

**Dry run.** `POST /api/routines/:id/run {dry: true, recordId?}` returns what each step *would* do
(drafted letters included) and changes nothing.

**API**
- `GET/POST /api/routines`, `GET /meta`, `POST /draft {text}`
- `GET/PUT/DELETE /:id`, `POST /:id/status {status}`, `POST /:id/run`, `GET /:id/runs`, `POST /:id/token`
- `GET /runs/:runId`, `POST /runs/:runId/decide`, `POST /runs/:runId/skip-wait`

**Events.** `global`: `routines.changed`, `routine.run.finished`, `routine.run.waiting`. `routine:<id>`
carries per-step progress.

**Describe a workflow.** `POST /api/routines/draft` parses English or Arabic with the built-in rules when
the demo model is routed. The rules understand sign-offs ("ask the section head to sign off within 8
hours, escalate to the director", "اطلب اعتماد رئيس القسم خلال 8 ساعات وصعّد إلى المدير"). Other models return JSON, with the rules as the fallback. The result is always
saved as a draft.

## 5. Search (⌘K)

Providers return records (`kind: record`, `href: '#/record/<id>'`, limited to what you are allowed to
see), routines and apps.
