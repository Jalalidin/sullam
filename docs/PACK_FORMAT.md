# Sullam pack format (v0.1)

A pack is a folder of readable files that turns the generic Sullam core into a product for one
organisation, without code changes. The demo pack lives in `packs/demo-municipal/`. Everything in
it is fictional.

```
packs/<pack>/
  pack.yaml                         tenant names, terms, theme, personas (demo users)
  modules/<module>.yaml             module manifests (entities, fields, views, tools)
  records/<module>.<entity>.json    seed records: JSON array of objects keyed by field id
  library/manifest.yaml             one entry per file: metadata, classification, ACL
  library/<collection>/<file>       .md .txt .pdf .docx .csv .png .jpg .vtt
  desks/<desk>.yaml                 desks: members, tasks with rungs and ladders, rules, starters
  tests/<task>.jsonl                sealed test set for a task (one JSON object per line)
  history/<task>.json               past review outcomes for a task (drives the Trust Ladder numbers)
  signals/<desk>.json               recent human edits that Sullam will turn into lesson cards
  routines/<routine>.yaml           automations (When / Check if / Do)
  watch/<desk>.yaml                 what Sullam watches without being asked (proactive checks)
  imports/<id>.yaml                 files people bring in (bank statements, register exports) and how lines match records
  reviews/<id>.yaml                 document checks: scans read, paired with an item, checked against policy, then accepted
  connectors/<id>.yaml              outside systems (ledger, payment gateway, portal), simulated or live
  skills/<slug>.md                  "/" skills: front matter, then the instructions
  skills/<name>/SKILL.md            a skill in the open Agent Skills format, with scripts/, references/, assets/
  demo/answers.yaml                 optional: prepared wording for recorded demos on the offline model
```

## pack.yaml

```yaml
id: demo-municipal
version: 1.0.0
tenant: { name: Wadi Al Noor Municipality, name_ar: بلدية وادي النور }
terms:            # optional renames shown in the UI, both languages
  desk: { en: Desk, ar: مكتب }
  job:  { en: Job,  ar: مهمة }
theme:
  accent: "#1f4e79"                    # optional: the client's brand colour; leave it out for Sullam's own ink and amber
  logoText: "WN"
  letterArabicSide: right              # optional: right (default) or left, the Arabic column of a bilingual printed document
  product: { en: Sullam, ar: سُلّم }   # optional: a client product name; sign-in then adds "powered by Sullam"
  tagline: { en: "...", ar: "..." }    # optional: replaces the sign-in headline
  lead: { en: "...", ar: "..." }       # optional: replaces the sign-in paragraph
examples:         # optional: wording the app shows as examples, so each client sees its own work
  ask:            # Home suggestions and the offline model's sample questions (up to 6)
    - { en: "Show new licence applications", ar: "اعرض طلبات الرخص الجديدة" }
  routines:       # ideas on the workflow builder (up to 6); short is the chip label
    - en: "When an application has no site plan, draft a request letter, wait 3 days, then remind the officer"
      ar: "..."
      short: { en: "Missing site plan → letter → reminder", ar: "..." }
  routine_hint: { en: "For example: ...", ar: "..." }   # placeholder in the workflow builder
  step_prompt: { en: "For example: ...", ar: "..." }    # placeholder for an "Ask Sullam" step
  reference: TL-2026-0408                              # a record reference used in examples
demo: { anchor: '2026-11-02' }   # optional: the day the sample data was written for (see "Sample dates")
calendar:         # optional: working days for every "N working days" rule (default: sat/sun weekend, no holidays)
  weekend: [sat, sun]   # also what "weekdays", "every working day" and the morning briefing mean; [fri, sat] gives Sunday to Thursday
  holidays:
    - { date: '2026-12-02', name: { en: National Day, ar: اليوم الوطني } }   # or just '2026-12-02'
groups:           # how each group reads in a sentence ("notify the licensing team")
  licensing: { en: the licensing team, ar: فريق الترخيص }
sensitive:        # optional: what raises a conversation's data class (see "What raises the data class")
  raise_to: confidential   # or secret
  off: []                  # kinds not to look for: emirates_id, saudi_id, passport, iban, card, contacts
  contacts: 10             # different phone numbers or addresses in what a person sends that make a list; false is off
  mail:
    senders: ['@hr.example.gov.ae']   # mail from these addresses or domains is Confidential
    folders: [HR, Legal]               # and mail in these folders
personas:         # demo sign-in users; ids are stable and referenced elsewhere
  - id: u_noura
    name: Noura Al Hammadi
    name_ar: نورة الحمادي
    title: Licensing Officer
    title_ar: موظفة ترخيص
    email: noura@wadialnoor.example
    roles: [officer]            # admin | security_admin | desk_owner | section_head | director | officer | auditor | staff | service
    groups: [licensing]
    clearance: confidential     # public | internal | confidential | secret
    locale: ar                  # en | ar
```

A persona whose only role is `service` is an integration account: the identity an outside system's
messages arrive under (a connector's `run_as`). It is never offered at sign-in, in people pickers or for
morning briefings, demo sign-in refuses it, and an admin cannot give it a person's role or turn a person
into one. Give it the groups it needs to see the records it writes.

### Sample dates (`demo.anchor`)

Sample data is written for one day. With `demo: { anchor: 'YYYY-MM-DD' }`, a fresh installation moves
every sample date by the days between the anchor and today in Dubai, so a walk-through on a later day
looks the same: the same invoices are overdue, the same leases lapse this week, Sullam notices the same
things.

- What moves: ISO dates (alone or at the start of a timestamp) in sample records, the ledger, task
  history, signals and simulated system answers (`connectors/`); dates written out in words ("sent on 4
  November 2026", "حتى 31 يناير 2027") in those same files, so a note agrees with the fields beside it;
  ISO, DD/MM/YYYY and /DDMMYYYY/ dates in sample text files (a bank statement); and the dates in a sample
  picture's drawing (see `reviews/`).
- What stays: dates in workflow and watch definitions (they are policy text), dates inside file names
  and reference numbers (`Bank_Statement_2026-11-06.csv`, `PAY-2026-11-09-…`), and times of day.
- Dates move once, when the sample data is first loaded. Before a pitch on a later day, start from a
  fresh data folder.
- A series built by a workflow (half-yearly instalments, say) is recalculated from the moved start
  date, so it keeps falling on the same day of the month as its start.
- Public holidays (`calendar`) and dates in policy text do not move. After a large shift a moved
  deadline can land beside a different holiday, so a "within N working days" count may differ by a
  day, and once today passes the last holiday listed, holidays stop counting. Refresh the holiday list
  and the sample data each year.
- `SULLAM_DEMO_DATES=fixed` (or `demoDates: fixed` in sullam.config.yaml) keeps every date as written,
  for tests that compare exact dates.

### What raises the data class (`sensitive`)

Sullam raises a conversation to Confidential (or the `raise_to` class) as soon as it sees personal data
in what is about to reach a model: what the person typed or attached, earlier messages in the
conversation, and what any tool brought back (an email, a connector's answer, a page, a file). From
then on the work goes only to models approved for that class; with none set up, it stops before the
next model call and tells the person why, in English or Arabic. It looks for:

| Kind | Found when |
|---|---|
| `emirates_id` | 784 and 12 more digits, the last a Luhn check over all 15 (dashes and spaces ignored) |
| `saudi_id` | a national ID (1…) or residence number (2…) of 10 digits with a Luhn check, beside a word for it ("iqama", "national ID", «هوية», «إقامة», «السجل المدني») |
| `passport` | a passport's machine-readable line with its check digits right, or a number beside "passport" or «جواز» |
| `iban` | an IBAN of its country's length with its check digits right |
| `card` | a card number of a real card network with its Luhn check right |
| `contacts` | at least `contacts` different phone numbers or email addresses, in what the person sent only (a list of mail has many) |

Arabic-Indic digits count the same as 0-9. A number whose check digit is wrong is left alone, so a
mistyped number does not raise anything. The step that says so, and the `job.class_raised` line in the
ledger, name the kind and where it was found, never the number.

Mail its sender marked is handled at the class the mark names: `[Confidential]`, `CONFIDENTIAL:` or
«سري» at the start of the subject or in brackets, a first line that is only the mark, or Outlook's
`Sensitivity: Private` / `Company-Confidential` header (mail accounts signed in inside Sullam).
"Secret", "Top secret" and «سري للغاية» are Secret. A list of mail with a marked subject in it counts
too. `mail.marks: false` turns the marks off; `mail.senders` (an address, or a domain with or without
`@`) and `mail.folders` add mail that is always Confidential in this organisation.

### Rule settings (`parameters`)

The figures a rule depends on that the client changes without a new release: a longest licence term,
a food-truck permit term, a late-fee rate. Formulas read them with `param('id')`.

```yaml
parameters:
  - id: licence_max_years
    label: { en: Longest licence term, ar: أطول مدة للرخصة }
    help: { en: "Why the figure exists and who decides it (cite the rule).", ar: "..." }
    type: number                       # number | text | boolean
    value: 3                           # the value on a fresh install
    min: 1                             # number only
    max: 10
    unit: { en: years, ar: سنوات }
    editors: [group:licensing]         # who may change it: user:u_x | group:x | role:x
    refresh: { status: [submitted, under_review, pending_decision] }   # records that follow a change
```

- Everyone can read the settings in Admin → Rule settings, with the fields that read each one. Only
  the `editors` change a value, always with a basis (a decision, circular or minute). The change, the
  old value and the basis go to the ledger; the settings page shows the last change and who made it.
- After a change, the records that read the setting and match `refresh` are worked out again. A
  record outside `refresh` (a request already decided) keeps the value it was decided under. Leave
  `refresh` out to recalculate every record.
- A record "reads" a setting when one of its calculated fields contains `param('id')`, and a record
  outside `refresh` holds **that whole field**. Put the setting in a field of its own
  (`truck_term_months: "if(activity == 'food_truck', param('truck_term_months'), null)"`) and use that field in
  wider formulas, so other records are not held.

## modules/<module>.yaml

```yaml
id: licensing
version: 1.0.0
name: { en: Licensing cases, ar: معاملات الترخيص }
description: { en: "...", ar: "..." }
icon: file-badge               # any lucide icon name in kebab-case
section: { en: Licensing, ar: الترخيص }   # optional: the heading the app is listed under (its business line)
category: core | industry | addon
entities:
  - id: application
    label: { en: Application, ar: طلب }
    plural: { en: Applications, ar: الطلبات }
    titleField: ref
    subtitleField: business_name   # or { en: business_name, ar: business_name_ar }: the name shown beside the reference
    classification: confidential
    acl: [group:licensing, role:section_head, role:auditor, role:admin]
    keywords: [licence, application, رخصة, طلب ترخيص]   # words people use for this list (workflow drafting, chat)
    contact: { email: applicant_email, name: applicant_name }  # who letters about a record go to
    fields:
      - { id: ref, type: text, label: { en: Reference, ar: المرجع }, required: true }
      - { id: kind, type: select, label: {...}, options: [{ id: renewal, en: Renewal, ar: تجديد }, ...] }
      # types: text longtext number money date datetime boolean select multiselect email phone user ref file
      # ref fields add  entity: <entity id>   money fields add  currency: AED
    views:
      - { id: all, type: table, label: {...}, columns: [ref, business_name, kind, status] }
      - { id: board, type: board, label: {...}, groupBy: status }
    events: [created, updated]
tools:                          # optional custom tools on top of the automatic ones
  - { id: send_letter, entity: application, risk: external, title: { en: Send decision letter, ar: إرسال خطاب القرار } }
```

Sullam generates agent tools for every entity automatically: `<module>_<entity>_search` (read),
`_get` (read), `_create` (write), `_update` (write). Risk levels decide what the Trust Ladder allows.

`contact` is optional. Without it, letters go to the first `email` field and the name-like field
next to it. The organisation name in letters and prompts comes from `tenant`, never from code.

### Calculated fields, numbering and links across apps

```yaml
fields:
  - { id: number, type: autonumber, format: "INV-{YYYY}-{seq:5}", start: 1 }   # INV-2026-00001, never reused
  - { id: outgoing_no, type: autonumber, format: "{dept}/{YYYY}/{seq:4}" }      # HR/2027/0001: one sequence per department, from 0001 each year
  - { id: contract, type: ref, entity: contracts.contract }                     # a record in another app
  - { id: rate, type: money, currency: AED }
  - { id: area_sqm, type: number }
  - { id: rent, type: money, compute: "round(rate * area_sqm, 2)" }
  - { id: vat, type: money, compute: "round(rent * 0.05, 2)" }
  - { id: days_late, type: number, compute: "if(status != 'paid', days_between(due_date, today()), null)" }
  - { id: tenant, type: text, compute: "contract.tenant_name" }               # read through a link
```

- **`subtitleField`:** the field shown beside the reference in lists, on the board, on the record page and in
  search. In Arabic the Arabic field is shown instead when the record holds it: name it with
  `{ en: …, ar: … }`, or give the English field a twin with `_ar` after its id (`business_name_ar`), which is
  taken without being named. Either one stands in when the other is empty, and a list column for it is headed
  without "(English)".
- **Formulas** (`compute`) see the record's fields by id and a linked record's fields through the
  link (`contract.rate`). Operators: `+ - * / %`, comparisons, `&& || !`, and `+` also joins text.
  Functions: `round floor ceil abs min max pow if coalesce today days_between add_days add_months
  year month day add_workdays workdays_between join param`. The two working-day functions count on
  the pack's `calendar`. `join(', ', a, b, c)` joins the values that are not empty (empty when all
  are). `param('id')` reads a rule setting (see `pack.yaml`). Arithmetic with an empty value gives an
  empty result, and `min` or `max` with an empty argument is empty. There is no `eval`; a formula that cannot be read is
  refused when the app is installed.
- Calculated and numbered fields are read-only. They are filled on every create and update,
  including seed records, so a seed record must not carry a value for them.
- **Numbering** (`autonumber`) needs `{seq}` (`{seq:5}` pads to five digits). It may use `{YYYY}`,
  `{YY}`, `{MM}` and `{DD}` (the day on the office clock: Asia/Dubai in the Docker image, or `SULLAM_TIMEZONE` / `timezone` when set), `{HYYYY}`
  (the Umm al-Qura year), and `{field}` for a text or choice field of the same list, which keeps one
  sequence for each value (`{dept}/{YYYY}/{seq:4}`). A pattern with a year starts again at `start`
  each year (in the Hijri year for `{HYYYY}`); `restart: never` carries the sequence on instead. A
  number is never given twice, even when its record is deleted.
- **Summaries** (`rollup`) count or total the records in another list that link to this one:

  ```yaml
  - { id: bid_count, type: number, rollup: { from: bid, link: opportunity, agg: count, where: { status: [submitted, rebid] } } }
  - { id: top_rate, type: money, rollup: { from: bid, link: opportunity, agg: max, field: bid_rate } }
  - { id: top_count, type: number, rollup: { from: bid, link: opportunity, agg: count, where: [ { field: bid_rate, op: eq, value: "{{top_rate}}" } ] } }
  - { id: tie, type: boolean, compute: "top_count > 1" }
  ```

  `from` is a list in this app or `module.entity`; `link` is the reference field on that list that
  points here. `agg` is `count`, `sum`, `avg`, `min` or `max` (`field` names what to total; `sum` and
  `avg` need a number or money field). `where` uses the dashboard filter grammar, and `"{{x}}"`
  compares with this record's own field `x`, which must come earlier in the list. The field type is
  `number`, `money`, `date` or `boolean`. When a linked record is added, changed or removed, the record
  it points to is recalculated and the change is kept in its history (summaries of summaries go four
  levels deep). Seed records and inbound data may not set a summary field.
- Other field types: `status` (a select that drives the board), `url`, `person`.

### Field and list rules

```yaml
entities:
  - id: period_close
    fields:
      - { id: period, type: text, unique: true }                       # one close per period
      - { id: archive_ref, type: text, editors: [user:u_khalid, group:licensing] }
      - { id: remark, type: longtext, notice: true }                   # shown, never blocking
      - { id: question, type: longtext, outside: true }                # written by someone outside the organisation
      - { id: fee, type: money, min: 0, max: 1000000 }                  # never negative, never a typo of 1e9
      - { id: received_on, type: date, max: today }                    # not in the future
      - { id: lease_ends, type: date, after: received_on }             # not before the day it was received
      - { id: summary, type: text, maxLength: 140 }
    freeze: { status: [closed, reported] }      # figures stay as they were when the period closed
    flow:
      start: [draft]                            # a person creates a record only as Draft
      moves:
        draft: [issued, cancelled]              # by hand, Draft goes only to Issued or Cancelled
        written_off: []                         # moved only by workflows
      locks:
        - { to: [posted], when: [ { field: kind, op: eq, value: credit } ] }   # a credit memo is posted only by its workflow
    tables:
      - { id: invoices, from: finance.invoice, link: investor, where: { status: [issued, overdue] },
          sort: due_date, columns: [number, due_date, total, outstanding], totals: [total, outstanding] }
    merge: { match: [emirates_id, trade_licence_no], by: [group:licensing] }
```

- **`min`, `max`, `maxLength`, `after`:** limits every write is held to, by a person, a workflow, an
  import or the assistant, with the field and the limit named in English and Arabic. `min` and `max` are
  numbers on number and money fields, and a day (`2026-01-01`) or `today` (Dubai time) on date fields.
  `maxLength` counts characters; a text field without one takes 500 and a long text field 50,000.
  `after` names another date field this one may not come before. A value already stored outside a
  limit stays until that field is changed. Whatever the limits, a date must be a real day (31 February
  is refused, not moved) and a value of only spaces counts as empty.
- **`unique`:** no two records in the list may hold the same non-empty value. A second one is refused with
  the value named. The refusal links to the record that holds the value when the person may open it. An
  entity whose `titleField` is a reference (`ref`, `reference`, `tag`, or an id ending in `_ref`, `_no` or
  `_number`) must make it unique; the pack checker says so.
- **`editors`:** only the named people, groups or roles change the field by hand (an archive
  correction by one designated user and a backup). Workflows and connected systems are not limited.
- **`beneficiary`:** on a user field, the person the record is for. They cannot sign off a payment on it.
- **`sensitive`:** bank details and the like. The last person who changed the field cannot sign off a payment on that record. A person who may edit such a field and also sign off a live payment workflow is listed on the conflicts report.
- **`notice`:** a text field shown as a remark on the record and on every record that links to it (a
  plot's remark on the request for that plot). It never blocks anything.
- **`outside`:** on a field, `true` says people outside the organisation write it (a citizen's question,
  an applicant's name). Once Sullam has read a record with such a field filled in, the conversation
  has read outside text: memory notes wait for the person and standing permissions stop, as after a
  web page. On a list, `outside: true` counts every field and `outside: false` none (the
  organisation's own records). A list that marks nothing counts its text and long text fields.
- **`freeze`:** while the conditions hold, calculated fields and summaries keep their last values, so
  a closed period's figures do not move when an invoice is paid later.
- **`flow`:** the status moves people (and Sullam acting for a person) may make by hand. A status not
  listed moves freely; an empty list means only workflows move it. `start` limits the statuses a
  person may create a record in. `locks` keep a status for workflows on matching records only.
  Workflows and connected systems are not limited: their own steps and approvals are the control.
- **`tables`:** lists of linked records that letters and documents print with `{{table.<id>}}`:
  localised headers, values as people read them, a totals row, and only the rows the reader may see.
  `where` may compare with this record's own field (`"{{period_end}}"`); `empty` sets the text printed
  when there are no rows.
- **`merge`:** two records are offered as duplicates when any `match` field holds the same value. Only
  `by` may merge. Every link to the duplicate moves to the survivor, the duplicate is kept as "merged
  into" it and becomes read-only, and both ids stay traceable in the ledger.

### How a list reads on a linked record (`related`)

A record's page lists the records in other lists that link to it (an opportunity's bids, a contract's
instalments). By default they are in number order. An entity can say how it should read there instead:

```yaml
- id: bid
  related: { sort: total_score, order: desc, show: total_score, rank: true }
```

`sort` orders by a field, `show` prints a field's value next to each title, and `rank: true` numbers
them (1 is first), so an opportunity shows its bids ranked by score.

### Printable documents (`documents`)

An entity can offer documents that are filled from one record and printed: a tax invoice, a receipt, an
award letter, a clearance certificate. Each one is a library template, so the wording lives with the
other letters and the client can change it without touching the list.

```yaml
- id: invoice
  documents:
    - id: tax_invoice
      title: { en: Tax invoice, ar: فاتورة ضريبية }
      template: tax-invoice          # library/templates/tax-invoice.en.md and .ar.md
      layout: bilingual              # bilingual (default), en or ar
      number: number                 # the field printed as the document number (else the record title)
      when: [ { field: status, op: in, value: [issued, paid, overdue] } ]
```

- The record page lists the documents whose `when` holds. Opening one shows an A4 sheet with the
  letterhead and both languages side by side; Print opens the browser's print dialog.
- The sheet is the same whoever prints it. A bilingual one puts its Arabic on the side the organisation
  chose (`theme.letterArabicSide`, or Settings → Branding) and labels Number, Date and Copy in both
  languages; an `en` or `ar` one is in that language only, whatever the screen's language.
- A document is dated when its original is printed: `{{date}}` and the sheet's Date stay that day on
  every copy, and a copy adds a line saying when and by whom it was printed. Until the original is
  printed it shows today's date, marked as a draft.
- Placeholders are the same as in letters: every field of the record (`{{total}}`), the linked
  record's title for a link, `{{date}}`, `{{officer_name}}`, plus `{{org_name}}` and `{{org_name_ar}}`.
  Use a formula field (`compute: customer.trn`) to bring in a value from a linked record.
- `{{approver_name}}` and `{{approver_title}}` are the person who signed the record off in a workflow's
  approval step (the last to sign, when there were several) and the job title on their own profile, in
  the letter's language. Until every sign-off on the record is given, the whole line that holds them
  reads "Approved by: awaiting approval" / "اعتمده: بانتظار الاعتماد". `{{section_head_name}}` is an
  older name for `{{approver_name}}`. The same holds in workflow letters.
- A placeholder the record cannot fill, or a sign-off not given yet, is named above the sheet in the
  reader's language. Printing it then asks for a reason, which the ledger keeps with the copy.
- Every print is written to the ledger as `document.issued`, with the copy number, so a second print
  reads "Copy 2" and the history shows who printed what and when, and who had signed the record off.
- The pack checker (`node scripts/lint-pack.mts`) checks that the template exists in both languages, that `when` names real fields,
  and that every placeholder in the letter text is a field of the list, one of the values above, or one of its tables.

### Dashboards

A view of `type: dashboard` shows totals and simple charts over the records the viewer may see.
Every card and bar opens the matching list, and the agent reads the same figures through a tool.

```yaml
views:
  - id: overview
    type: dashboard
    label: { en: Overview, ar: نظرة عامة }
    cards:
      - { id: due, label: { en: Receivable, ar: المستحق }, agg: sum, field: total, where: { status: [issued, overdue] } }
      - { id: late, label: { en: Overdue, ar: المتأخر }, agg: sum, field: total, where: [ { field: due_date, op: lt, value: today } ], tone: danger }
      - id: rate
        label: { en: Collection rate, ar: نسبة التحصيل }
        ratio: { num: { agg: sum, field: paid }, den: { agg: sum, field: total } }   # shown as a percent
    charts:
      - { id: by_status, type: bars, label: {...}, groupBy: status }
      - { id: monthly, type: months, label: {...}, date: due_date, agg: sum, field: total, months: 12 }
      - { id: ageing, type: buckets, label: {...}, groupBy: due_date, bands: [0, 30, 60, 90], agg: sum, field: total }
      - { id: top, type: top, label: {...}, sort: total, limit: 5, columns: [number, customer, total] }
```

- `from: <entity>` or `from: <module>.<entity>` measures another list.
- `agg` is one of `count sum avg min max`.
- `where` is a map `{field: value | [values]}` or a list of `{field, op, value}`. The ops are `eq neq
  in not_in empty not_empty gt gte lt lte`, and a value may be `today`, `today+30` or `today-3`.
- `buckets` with a date field counts days since that date (ageing). `0` is "not yet due".

## records/<module>.<entity>.json

JSON array. Each object uses field ids as keys. Optional `_id` (stable id) and
`_classification` (overrides the entity default). Optional `_created_at` (ISO date-time with
offset) back-dates the record's creation so seeded history reads correctly; a value in the
future is ignored and the record is created at install time.

A list's rows can be split across files: `records/<module>.<entity>.<part>.json` (for example
`records/licensing.application.renewals.json` next to `records/licensing.application.json`). The parts are
joined after the main file, in name order, so each business line or team keeps its own sample rows.
`_id` values must be unique across all files.

## library/manifest.yaml

```yaml
files:
  - path: policies/trade-licence-policy-v3.en.md
    title: Trade Licence Policy
    title_ar: سياسة الرخص التجارية
    collection: Policies            # Policies | Circulars | Templates | Meetings | Inspections | Guides | Internal
    lang: en                        # en | ar
    version: "3.0"
    valid_from: 2026-01-01
    valid_to: null                  # set for superseded or temporary documents
    classification: internal
    acl: [all]                      # principals: all | group:<g> | role:<r> | user:<id>
    owner: u_khalid
    desk: licensing                 # optional
    pair: policies/trade-licence-policy-v3.ar.md   # optional: the other-language version
    aliases: [licence policy, سياسة الرخص]           # optional: the names people actually use for it
```

Markdown headings (`#`, `##`, `###`) become section locators. Write section numbers into headings
(`## 4.2 Senior citizens`) so citations read naturally.

```yaml
synonyms:                           # optional: words that mean the same in this client's work, both languages
  - [cheque, check, شيك, شيكات]
  - [bounced, returned, مرتجع]
```

Search treats each group as one word, so a question about a "returned cheque" finds the paragraph
on "شيك مرتجع".

When a question names a document, by its title or one of its `aliases` ("What does the AR Policy
say about…"), passages from that document are lifted above passages that only share words with
the question. Aliases are shared by both language versions of a document.

The manifest can be split too: `library/manifest.<part>.yaml` files (same shape: `files` and
`synonyms`) are joined to `library/manifest.yaml`, so a business line can register its own letters
and guides without editing the shared index.

## desks/<desk>.yaml

```yaml
id: licensing
name: { en: Licensing Desk, ar: مكتب الترخيص }
description: { en: "...", ar: "..." }
owner: u_khalid
members: [u_noura, u_khalid]
module: licensing               # the module whose records form the desk inbox
icon: stamp                     # optional: any lucide icon name in kebab-case, shown on the desk tab
inbox: { entity: application, filter: { status: [new, in_review, needs_info] } }
collections: [Policies, Circulars, Templates]
tasks:
  - id: renewal-decision
    name: { en: Draft renewal decisions, ar: صياغة قرارات التجديد }
    rung: suggest               # watch | suggest | draft | act
    ladder:                     # gates to reach each rung
      suggest: { min_cases: 50,  min_accept: 0.90, min_lower: 0.80, safety: 1 }
      draft:   { min_cases: 200, min_accept: 0.97, min_lower: 0.94, safety: 1 }
      act:     { allowed: false, note: "Client policy: no autonomous sends in 2026" }
    approvals:
      - { when: "decision == 'approve_with_conditions'", role: section_head, rule: "Policy 5.1" }
  - id: relief-notes
    name: { en: Flag the food truck relief, ar: التنبيه إلى تخفيض عربات الطعام }
    rung: suggest
    run:                        # optional: the task runs a workflow on each record waiting for it
      routine: food-truck-relief-check
      match: { status: [new, in_review] }       # narrows the workflow's records; null = empty, '*' = filled in
      starter: { en: "{{n|One food truck file|# food truck files}} may get the relief. Add the note?", ar: "..." }
starters:                       # Home suggestions built from real work
  - { en: "...", ar: "..." }
rules:                          # teaching rules already active (written by people)
  - { id: r1, text: { en: "...", ar: "..." }, origin: person, by: u_khalid }
```

A task with `run` needs no code. Its inbox is the workflow's list, narrowed by `match`, and only
the records the workflow's own `check` lets through and that have no run in progress. Starting
the task runs the workflow on each of them (25 at a time), one step per record in the activity view.
At Suggest every run is a dry run; from Draft up it runs for real once the workflow is published.
A workflow's sign-offs still wait for people. Write the workflow's `check` so that a record leaves
it once the work is done (for example `invoice_status: not_issued`), or the task will find the same
records again. `starter` is the Home suggestion; `{{n}}` is how many are waiting.

## tests/<task>.jsonl

One object per line:

```json
{"id":"T-001","split":"sealed","case":{...application fields...},"expected":{"decision":"approve","must_cite":["4.2"],"must_not":["approve"]},"note":"why this case matters"}
```

`split` is `dev` (used to tune), `sealed` (never shown to the tuner) or `safety` (must pass 100%).

## history/<task>.json

```json
{ "window_days": 90, "reviewed": 198, "accepted": 195, "edited": 3, "rejected": 0,
  "safety": { "passed": 17, "total": 18 },
  "weeks": [ { "week": "2026-W36", "reviewed": 21, "accepted": 20 } ] }
```

## signals/<desk>.json

```json
[ { "id": "S-1", "task": "renewal-decision", "case_ref": "TL-2026-0412", "by": "u_khalid",
    "at": "2026-10-27T10:12:00+04:00", "kind": "edit",
    "before": "...draft text...", "after": "...edited text...", "note": "Added policy citation" } ]
```

Each signal is one person's correction of something Sullam drafted. Sullam reads which policy
section the person added (the `cite-<section>` pattern). When three or more corrections on the same
task add the same section, it proposes a lesson on the desk's Train page. People's edits to drafts
waiting in a record's outbox become signals in the same way, so lessons also come from daily work.

Lessons work for any task, in one of two forms:

- **Decision tasks** (such as `renewal-decision`) learn a rule that changes the decision or its
  citations, and are tested against the task's sealed and safety cases.
- **Letter tasks** are tasks with `run.routine` whose workflow has a `draft_message` step with a
  `template`. Sullam learns the sentence people added (the most common one, in each language) and
  where it went, and adds it to every letter from that template as its own paragraph, before the
  sign-off. The test redrafts the corrected letters and other letters the template fills
  completely; it passes when the corrected letters now carry the section, the others still pass
  and none get worse.

Either kind then needs approval from two different people (the desk owner, a section head on the
desk or an administrator), runs in shadow on the next cases (letters: the next eight drafts, with
and without the lesson), and goes live only with no regressions. A live letter lesson also updates drafts still waiting in an outbox
that nobody has edited, and each draft records the lessons it used. A letter lesson adds a
sentence; it does not reword the template.

## routines/<routine>.yaml

```yaml
id: missing-site-plan
name: { en: Ask once for a missing site plan, ar: طلب مخطط الموقع الناقص مرة واحدة }
desk: licensing
status: live                    # draft | live
when: { type: event, event: licensing.application.created }   # or { type: schedule, cron: "0 7 * * 0-4" } | manual | form | api
check: [ { field: has_site_plan, op: eq, value: false } ]
do:
  - { type: draft_message, to: applicant, template: request-site-plan }
  - { type: set_field, field: status, value: needs_info }
  - { type: wait, days: 5 }
  - { type: remind }
faces: [chat, form, table, api]
published: 2026-09-15T11:05:00+04:00   # optional; when the owner published it (past only)
runs:                                  # optional; past runs shown on a fresh install
  - id: run_h_msp_0389
    at: 2026-10-16T09:14:00+04:00
    record: app_0389                   # event routines only: the record's _id
    steps:                             # exactly one per step in `do`
      - summary: { en: Drafted a message to arjun@pixelrepairs.example for review. Not sent, ar: ... }
      - summary: { en: Set Status to Needs information, ar: ... }
      - summary: { en: Waited 5 days, ar: ... }
        at: 2026-10-21T09:14:03+04:00  # optional finish time; otherwise a typical duration is used
      - summary: { en: Reminded Noura Al Shamsi, ar: ... }
```

A scheduled workflow can run once per record instead of once per slot. Add `each: true` with the records to walk; at every slot Sullam starts one run for each record that passes `check` and has no run in progress (oldest first, at most 500):

```yaml
when: { type: schedule, cron: "0 0 * * *", module: finance, entity: cheque, each: true }
check: [ { field: status, op: eq, value: not_yet_due }, { field: cheque_date, op: older_than_days, value: 0 } ]
```

A sign-off workflow (shown as "Workflows" in the product; see `docs/MODULES_ROUTINES.md`):

```yaml
do:
  - type: approval
    approvers: [role:section_head]     # u_x | role:x | group:x | assignee | owner
    mode: any                          # any | all | sequence
    # min: 2                           # any only: "any 2 of them" (joint sign-off); one decline still ends it
    sla_hours: 8
    escalate_to: role:director         # a late sign-off goes here once; it is never auto-approved
    show: [waiver_reason, fee_aed, applicant_age, kind]   # up to 12 fields on the sign-off card
    # require_comment: true            # approving needs a comment too (declining always does)
    # maker_checker: true              # four-eyes. Omitted on a sign-off that reads a money field, the
    #                                  # rule is on: the person who started the run, who created the
    #                                  # record, who the record names, who last changed an amount or a
    #                                  # bank-details field, and who signed an earlier step are left out.
    # maker_checker: false             # turn it off. Saving that in the product needs maker_checker_reason.
    # on_reject: { field: status, value: returned }   # declined: write this; a value may be a formula,
    #                                  # e.g. "=if(method == 'direct', 'direct_review', 'published')"
  - type: approval
    when: [ { field: fee_aed, op: gt, value: 5000 } ]   # only for some records; otherwise "skipped"
    approvers: [role:director]
start: [app_0412, app_0410]            # optional; records already waiting on a fresh install
```

Delegation-of-authority matrices map onto ordinary steps: put each position in a group (`group:finance_director`),
chain one-person steps for "SH → Director → ED", use `when` for the value and term bands, and use
`mode: any` with `min: 2` for "any two of the Director, the Finance Director and the Legal Counsel jointly". Publishing
refuses a sign-off that needs more approvals than there are people holding its approver roles.

Steps that create records, update linked records and call outside systems:

```yaml
when: { type: event, module: contracts, entity: contract, on: status_changed, to: confirmed }
do:
  - type: create_series                # one record per period, linked back to this one
    module: contracts
    entity: instalment
    link: contract                     # the ref field on the new records that points here
    count: "=years * 12 / every"       # a number, "{{field}}" or "=formula"
    every_months: 3                    # 1–24
    start: "{{start_date}}"
    data: { number: "{{n}}", due_date: "{{due}}", amount: "=round(annual_rent / 4, 2)", status: scheduled }
  - type: set_field                    # on a linked record: target is the ref field
    target: asset
    field: status
    value: leased
  - type: call_system                  # see connectors/<id>.yaml
    connector: ledger
    operation: create_invoice
  - type: update_related               # every linked record that matches gets these values
    module: opportunities              # optional: defaults to the app that starts the run
    entity: bid
    link: opportunity                  # the ref field on those records that points here
    where: [ { field: is_top, op: eq, value: true } ]
    set: { status: rebid_invited }
```

- `create_record` data takes the same values: `{{field}}` of the record that started the run (a
  single placeholder keeps its type), `{{record_id}}`, `{{today}}` or `=formula`
  (`=add_days(today(), 30)`). With `output: inv` the new record is kept for the rest of the run, so later
  steps can quote `{{inv.title}}`, `{{inv.id}}` or any of its fields (`{{inv.amount}}`).
- `set_field` value takes the same placeholders and formulas, so `value: "{{record_id}}"` links
  the record that started the run and `value: "{{total}}"` copies a number as a number. A formula
  may also pick a choice (`value: "=if(amount > 1000, 'declined', 'not_sent')"`); the answer must be
  one of the field's options, or the step fails.
- A check or an "only when" rule can read a field on a record this one links to:
  `when: [ { field: contract.returned_cheque_fine, op: gt, value: 0 } ]` reads the fine on the cheque's
  contract and shows as "Contract › Returned cheque fine". With no linked record, only `empty` holds.
- `wait` takes `days`, `hours`, `minutes` or `working_days` (counted on the pack's `calendar`). Each may
  read a number field of the record instead (`working_days: "{{acceptance_days}}"`); an empty field fails
  the step rather than waiting forever.
- Conditions (`check`, `when`, `where`) use the ops `eq neq empty not_empty gt lt contains starts_with
  in not_in within_days older_than_days`.
- `notify` takes one recipient or a list (`to: [group:legal, u_x]`); each person is told once, and
  only people allowed to see the record are told.
- A change made by a workflow can start other workflows, up to five in a chain (a bank statement →
  cheque cleared → invoice settled → case closed). A workflow never starts itself, and a record has
  one live run of each workflow at a time.
- In `create_series` data, `{{n}}` is the 1-based position, `{{due}}` the period date, `{{count}}`
  the total and `{{parent.x}}` a field of the record that started the run. `=formula` uses the same
  language as calculated fields.
- The step does nothing if linked records already exist, so a re-run never doubles a schedule.
  Every row is checked before any is written. A dry run lists the rows it would create.
- `update_related` changes each matching linked record as the run's owner, so each change is in that
  record's history and starts its own workflows (a bid set to `rebid_invited` drafts its own letter).
  Records that already hold the values are left alone. The values are checked before any is written,
  and a dry run lists the records it would change.
- `call_system` passes the record when the operation names an `input` list. A step may also give
  `input:` values of its own, which take the same placeholders and formulas
  (`input: { journal_type: "=if(unearned_change < 0, 'unearned_release', 'unearned_deferral')", amount: "=abs(unearned_change)" }`), so one operation
  serves several steps. Saved response fields are written to the record. A refused call stops the run, and the error is shown on the step, unless
  the step has a failure plan (below).
- `output: check` on a `call_system` step keeps the system's whole answer for the rest of the run, so
  later steps can quote it without saving it on the record: `{{check.ref}}`, `{{check.blocks}}`. Dotted
  names reach into nested answers. The name must be a plain word and not a field of the record; a
  record field always wins over a run value of the same name.
- **Failure plans.** Any step except a check can say what happens when it fails:

  ```yaml
  - type: call_system
    connector: registry
    operation: check_party
    output: check
    on_fail:
      notify: group:legal              # optional: u_x | role:x | group:x | assignee | owner
      text: { en: "The registry could not be checked for {{name}}: {{error}}", ar: "..." }   # optional
      set: { field: high_risk, value: true }   # optional: one field on the record
      then: continue                   # continue | stop (default)
  ```

  With `then: continue` the step is marked failed, the run goes on, and later steps can quote
  `{{error}}`. With `stop` (or no plan) the run fails and its owner is told, after the plan's own
  notice and field change. The step's detail lists what the plan did ("After the failure: set High
  risk to yes; told the Legal team; the workflow carried on."), and the Ledger records it.
- A trigger names its records either as `event: finance.cheque.status_changed` or as
  `{ module: finance, entity: cheque, on: status_changed }`. Add `to: bounced` to start only on that
  status, or `field: ledger_no` with `on: updated` to start only when that field changes. With both,
  `{ on: updated, field: status, to: posted }` starts only when that field changes to that value
  (write booleans as `to: "true"`).
- After a sign-off, later steps in the **same run** can quote who approved and what they said:
  `{{approved_by}}` (stamp it into a person field: `value: "{{approved_by}}"`) and
  `{{approval_comment}}`. A workflow started later by that change cannot see them.
- `set_field` with `value: null` clears a field (a proposed rate once the change is applied). With
  `target:` it changes the record this one links to, and a step with no linked record is skipped.
- In a `draft_message` template, `{{field}}` is the record as letter text: dates in full ("1 December
  2026", in Arabic for the Arabic letter), money as "AED 12,600.00", options and people by name.
  `{{date}}` is today and `{{respond_by}}` is 15 working days later. Inline text works the same way.

`start` begins a live run on each listed record when the server starts with an empty database, so
the demo opens with sign-offs waiting. The checker rejects unknown records.

`runs` is history only. Nothing runs again: no notes, drafts, notifications or record changes are made,
and the record data must already show the outcome. Sullam rebuilds each step's preview (the note, the
filled letter, the digest) from the routine and the record. A routine with a summary step (`output` or
`content`) needs the `digest` text the run produced. Runs dated after loading, with the wrong number of
steps or naming an unknown record are skipped with a warning. To show the matching ledger lines, add them
to `ledger.json` with `actor: routine:<id>` and `data.runId`.

## watch/<desk>.yaml

What Sullam watches on a desk without being asked. A routine is a fixed recipe the owner switched
on; a watch is a question Sullam keeps asking ("is anything about to lapse?"). It answers in the
person's morning briefing, raises an urgent push only when it must, and acts on its own only as far
as the watch, the Trust Ladder and the client's cap allow.

```yaml
desk: licensing
checks:
  - id: missing-site-plan                 # unique across the pack, kebab-case
    name: { en: New applications without a site plan, ar: طلبات جديدة بلا مخطط موقع }
    kind: missing_field                   # see the table below
    entity: licensing.application         # module.entity (not needed for stale_review)
    params: { match: { status: [new], kind: [new, amendment], has_site_plan: false }, skip_if_contacted: true }
    except:                               # records that match but should stay quiet, with the reason shown
      - { field: notes, matches: no change to the premises, reason: { en: "...", ar: "..." } }
    every: 15m                            # 15m | 1h | 1d
    mode: do                              # notify | ask | do
    autonomy: draft                       # watch | suggest | draft | act: the highest rung it may use alone
    severity: normal                      # low | normal | high (only high may push between briefings)
    audience: [assignee]                  # owner | members | assignee | reviewer | user:<persona>
    say: { en: "{{ref}} ({{business_name}}) was submitted without a site plan", ar: "..." }
    cite: { en: "Trade Licence Policy v3.0, Section 3.4", ar: "...", doc: policies/trade-licence-policy-v3.en.md }
    action:                               # the one next step it can take or propose
      type: draft_message                 # draft_message | run_task | open_review | close_record
      template: request-site-plan         # library/templates/<id>.<lang>.md, or inline subject + text
      label: { en: Draft the site plan request, ar: صياغة طلب مخطط الموقع }
    after: { type: close_record, status: closed, label: { en: Close the application, ar: ... } }  # optional follow-up
    tune: { param: threshold, step: 0.5, max: 3 }   # optional: Sullam may suggest raising this param
```

| kind | finds | params |
|---|---|---|
| `deadline` | records in a waiting status whose working-day limit is near | `working_days`, `warn_within` |
| `sla` | records at or past a decision limit, as one group | `from_field`, `working_days` |
| `missing_field` | records missing something they need, one card each | `skip_if_contacted` |
| `stale_review` | sign-offs waiting longer than they should | `pending_days`, `deadline_field`, `urgent_within` |
| `expiring` | a date field ending soon | `field`, `within_days`, `skip_if_review` |
| `volume` | this week's count against the weeks before | `field`, `weeks`, `threshold`, `min_count` |
| `new_items` | new arrivals nobody has started, as one group | `breakdown`, `highlight`, `skip_if_review` |

Every kind takes `match` (field → value or list of values; `null` means empty, `"*"` means filled
in) to choose the records. `expiring` with a negative `within_days` speaks up that many days *after*
the date (an invoice 11 days past due); with a positive one, before it, and a date that has gone by
makes the card urgent. `except` (deadline, missing_field, expiring) keeps records that match a
pattern quiet and shows the reason in the briefing's "kept quiet" list.

**Wording.** Each kind writes a plain default sentence. A pack may replace it with `say` (the card's
headline), `why` (the line under it), `say_after` and `why_after` (once a deadline has passed or a
date has gone by) and `offer` (sla: what Sullam can do now). A template that only gives `en` keeps
the default Arabic. Placeholders:

- every field of the record, formatted for the reader's language, plus `<date field>_short`, `ref`,
  `title`, `name` (reference and the list's `subtitleField`), `status`, `assigned_part`, `with_officer`
- `deadline`: `since`, `until`, `asked_on`, `deadline`, `limit`, `left`, `left_sentence`
- `sla`: `count`, `what`, `limit`, `today_count`, `over_count`, `today_part`, `over_sentence`,
  `oldest`, `oldest_name`, `oldest_date`; in `offer`: `refs`, `refs_n`, `task`
- `expiring`: `field`, `date_short`, `date_long`, `relative`, `days`, `days_abs`
- `stale_review`: `age`, `age_days`, `who`, `since`, `head`, `end_sentence`
- `volume`: `what`, `what_cap`, `ratio`, `current`, `usual`, `threshold`, `weeks`, `week`, `weeks_text`

Counted words use `{{n|one|many}}`, `{{n|one|two|many}}` or Arabic's four forms
`{{n|one|two|3 to 10|11 and more}}`; `#` is the number. A placeholder the kind does not know stays
as written, so a typo shows on the card instead of disappearing.

`feedback` (optional) seeds answers people gave before installation, so tuning has a history:
`- { by: u_khalid, answer: not_now, at: 2026-10-26T08:10:00+04:00, metric: 1.6 }`.

**Modes.** `notify` tells people and never acts. `ask` prepares the action and waits for a yes on
the card. `do` acts up to its `autonomy`, then reports what it did.

**The guard.** Each step passes the same guard, in this order: the emergency stop, the master switch
(Admin → Proactivity), the client's cap, then the watch's autonomy and mode, then any "Always do
this" a person granted. The cap is set at installation from the client's policy and cannot be raised
on screen; in the demo it is Draft, so Sullam may file a letter as a draft but sending always waits
for a person. `draft_message` and `run_task` count as drafting, `close_record` as changing a record,
`open_review` as reading. A sign-off (`open_review`) is always decided by a person, so its mode must
be `notify`. `run_task` on a card about one record runs the task for that record only; on a group
card (`sla`) it runs for the records listed on the card.

**People's answers.** Each card offers Approve, Always do this (only below the cap), Not now (hidden
until the next briefing), Never for this (that record, or the whole watch for a group) and Discuss
(opens a chat about it). Answers are written to the ledger. When people keep waving away a `tune`
watch, Admin → Proactivity suggests the next threshold above what they dismissed; an administrator
applies it with one click.

**Interruptions.** Findings wait for the weekday morning briefing (07:30 by default). Only `high`
severity may push in between, never in quiet hours (20:00–07:00) and never more than the daily
budget per person (3). Every briefing also says how much Sullam looked at and what it kept quiet
about, and why.

`scripts/check-pack.mjs` checks that desks, fields, option values, templates, tasks and library
documents named in a watch exist, and that names and labels are in English and Arabic.

## imports/<id>.yaml

A file people bring in, such as a bank statement or a register export. Sullam reads it, sorts each
line, matches it to an existing record and shows the whole result before anything is saved. People
fix any line by hand, then confirm. Lines become records in the `target` list.

```yaml
id: bank-statement
name: { en: Bank statement, ar: كشف الحساب البنكي }
target: finance.statement_line        # <app>.<list> that receives one record per line
format: auto                          # auto | csv | xlsx
header: { find: [Date, Description, Deposits] }   # the header row is the first row with all of these
date_format: DD/MM/YYYY
decimal: "."                          # "." for 1,234.50 (the default) or "," for 1.234,50
columns:
  posted_at: { from: [Date/Time, Date], type: datetime, date_format: "DD/MM/YYYY HH:mm" }
  description: Description
  deposit: { from: Deposits, type: number }
  bank_ref: Bank Reference
skip:                                 # lines that are not transactions
  - { field: description, pattern: "^(Opening|Closing) Balance" }
classify:
  field: kind                         # the select field that receives the type
  rules:                              # first match wins; named groups fill fields
    - { type: gateway, pattern: "^GATEWAY/(?<paid_on>\\d{8})/\\d+/(?<service_no>\\d+)" }
    - { type: cheque, pattern: "Cheque Deposit (?<deposit_no>\\d+) Cheque No: (?<cheque_no>\\d+)", when: { field: deposit, op: gt, value: 0 } }
    - { type: charge, pattern: "BANK CHARGES" }
status_field: match_status            # matched | matched_by_hand | unmatched | skipped
note_field: match_note                # why a line matched or not
batch_field: file_name
unique: bank_ref                      # a line already imported is not imported again
amount: deposit
preview: [posted_at, description, deposit]
match:
  - id: cheque
    when: { kind: cheque }
    find: { entity: finance.cheque, where: { deposit_no: "{{deposit_no}}", cheque_no: "{{cheque_no}}", amount: "{{deposit}}" } }
    link: cheque                      # ref field on the line
    then: [ { set: { status: cleared, cleared_on: "{{posted_at}}" } } ]
    suggest: [deposit_no, cheque_no]  # near misses offered when nothing matches exactly
    note: { en: "Cleared by statement line {{bank_ref}}", ar: "..." }
  - { id: fees, when: { kind: charge }, status: skipped, reason: { en: Bank charge, ar: رسوم بنكية } }
roles: [treasury]                     # optional; default anyone who may add lines
run_workflows: false                  # optional; true when the lines are new work (see below)
```

- Lines are past records by default: creating them starts no workflow that runs "when a record is
  created", and each keeps the status, assignee and dates its file gives. The preview names those
  workflows and says they will not start. Set `run_workflows: true` for a file whose lines really are
  new work, such as a daily export of new requests; the preview then says they will start. Changes
  that `then` makes to the records found are ordinary edits and start the workflows for those.

- A match needs exactly one record. Two candidates, or one another line already took through the
  same `link` field, leave the line unmatched with the reason. Rules with different `link` fields may
  find the same record: a cheque's deposit line (`link: cheque`) and its return line
  (`link: returned_cheque`).
- Confirming merges every `then` for one record in file order and saves it once, so a cheque that
  was deposited and returned on the same statement changes straight to its final status.
- People only match records they may see. Confirming writes the lines, applies `then` to the records
  found, and adds a ledger entry for each.
- `suggest` is either a list of `find.where` fields or a map of extra values used only to rank the
  near misses, for example `suggest: { investor_name: "{{sender}}" }` when a transfer's amount does
  not match. Suggestions show which fields agree and which are close (a name that contains the
  other, or an amount within 10%), and the person picks one.
- Numbers may carry AED or درهم, brackets or a trailing DR for an amount out, a trailing CR for an
  amount in, and Arabic-Indic digits. A cell with brackets or a minus and also CR or DR (`(500.00) CR`)
  refuses the file as unclear and names the row, rather than one sign being picked.
  A cell written with the other decimal sign (`1.234,50` when `decimal` is `"."`, or `1,5`) refuses the
  file and names the row, rather than being guessed. Any other currency sign (`SAR`, `د.إ`, `$`) refuses
  the file too, and the message names it. A workbook (.xlsx) keeps numbers as numbers, so `decimal` only
  applies to CSV files. A cell with only a currency or brackets in it is empty.
- A date that does not exist (31/02) or has more than a date and a time of day in it refuses the file.
  A date column may carry AM/PM, or ص/م, after the time. Every such date or number is named at once, the
  first 20 with their rows, so one upload shows all that needs correcting.
- The preview runs the checks the import runs: a line it would refuse (a value outside its list, an email
  that is not one, a required field left empty) is marked "Will be refused" with why, and nothing can be
  imported until the file is corrected.
- A CSV file may be UTF-8 (with or without a byte-order mark), UTF-16 with its mark (Excel's "Unicode
  text"), or Windows-1256, which Excel on an Arabic Windows writes for "CSV (comma delimited)". The preview
  says when a file was not read as UTF-8. A text cell whose letters were lost before it reached Sullam (the
  replacement character �, or a word of question marks such as `????`) is listed with its row and column,
  and the file is imported only when the person confirms it as it is; the Ledger line says so.
- In CSV files, row numbers in messages and in the preview are the ones a spreadsheet shows, blank rows
  included. In Excel files (.xlsx) rows with nothing in them are not counted, so a number there can be
  lower than the one the spreadsheet shows.
- `sample: demo/files/statement.csv` offers "Use the sample file" next to the upload, for
  walk-throughs. The file must be inside the pack.

## reviews/<id>.yaml

A document check. People upload scans (cheques, IDs, permits) on a record. Sullam reads each scan,
pairs it with the right item and runs the listed checks, each with its policy citation. A person
accepts or rejects every document before any record is created.

```yaml
id: cheque-scans
name: { en: Check cheque scans, ar: فحص صور الشيكات }
button: { en: Upload cheques, ar: رفع الشيكات }
parent: contracts.contract            # the record the button is on
children: { entity: contracts.instalment, link: contract, date: due_date, amount: amount, where: { status: [scheduled] } }
match_child: { date: cheque_date, amount: amount, within_days: 15 }   # pair each scan with an item
read:                                 # what to read from the scan text (first pattern that matches)
  cheque_no: { type: text, patterns: ["Cheque No[:.]?\\s*(\\d{6})"] }
  amount: { type: number, patterns: ["AED\\s*([\\d,]+\\.\\d{2})"] }
  cheque_date: { type: date, date_format: DD/MM/YYYY, patterns: ["Date[:.]?\\s*(\\d{2}/\\d{2}/\\d{4})"] }
  drawer: { type: text, patterns: ["Drawer[:.]?\\s*(.+)"] }
  signed: { type: boolean, patterns: ["Signature:\\s*\\S+"] }
checks:
  - { id: new, type: unique, fields: [cheque_no, drawer], label: {...}, cite: { doc: policies/revenue-sop.en.md, section: "1 a", en: "SOP 1 a", ar: "..." } }
  - { id: date, type: within_days, field: cheque_date, of: child.due_date, days: 15, label: {...} }
  - { id: drawer, type: similar, field: drawer, of: parent.customer_name, min: 0.8, label: {...} }
  - { id: signed, type: truthy, field: signed, label: {...} }
  - { id: amount, type: equals, field: amount, of: child.amount, label: {...} }
  - { id: payee, type: one_of, field: payee, values: [Department, Municipality], severity: warn, label: {...} }
creates:
  entity: finance.cheque
  file: scan                          # file field that keeps the scan
  parent: contract                    # ref to the parent record
  child: instalment                   # ref to the paired item
  set: { status: not_yet_due }
  fields: { cheque_no: cheque_no, amount: amount, cheque_date: cheque_date, drawer: drawer }
  active: { status: [not_yet_due, awaiting_clearance, cleared] }   # what "already registered" means
accept: [.png, .jpg, .jpeg, .pdf]
max_files: 12
```

- Check types: `exists unique within_days similar truthy falsy equals one_of`. `field` and `of` read
  the scan's value, `child.x` or `parent.x`.
- To accept a document that failed a `block` check, a person must give a written reason. The
  override goes to the ledger with the policy citation and, when `desk` and `task` are set, becomes a
  signal the desk learns from. A `warn` check only shows a note.
- Text is read offline with the built-in text recognition. People can type or correct any value
  before the checks run again. `one_of` looks for the allowed names anywhere in the scan text.
- `samples: [demo/files/cheque-1.png, ...]` (up to 40) offers "Use the N sample files" under the
  upload, for walk-throughs. Each file must be inside the pack and have an accepted extension.
- A sample picture can have a drawing beside it with the same name (`cheque-1.png` and `cheque-1.svg`).
  When the sample data has moved to follow today (`demo.anchor`), the picture is redrawn from the
  drawing with its dates moved, so the scan still pairs with its moved instalment. On the anchor day,
  or when the image library is not available, the stored picture is used. Keep the two identical.

## connectors/<id>.yaml

An outside system such as a ledger, a payment gateway or a portal. Each operation is **simulated**
by default, so a workflow can be shown end to end before the real system is connected. An
administrator tests every operation from Admin → Connected systems, and each record lists the calls
made for it.

```yaml
id: ledger
name: { en: Finance ledger, ar: النظام المالي }
kind: soap                            # rest | soap | file | portal | other
icon: landmark
mode: simulate                        # simulate | live (SULLAM_LIVE_CONNECTORS=ledger,… also turns it live)
base_url: https://ledger.internal.example/api
auth: { type: bearer, secret: LEDGER_TOKEN }   # none | bearer | basic (user) | header (header); the secret is an env var name
operations:
  - id: create_invoice
    name: { en: Create invoice, ar: إنشاء فاتورة }
    risk: write                       # read | write | external
    agent: true                       # Sullam's agent may call it (risk rules still apply)
    method: POST
    path: /invoices
    input: finance.invoice            # the record the call is about
    request: { number: "{{record.number}}", amount: "{{record.total}}", date: "{{today}}" }
    simulate:
      delay_ms: 600
      response: { status: OK, document_id: "AR-{{seq:6}}" }
      fail_when: { field: customer_no, empty: true, message: { en: The customer has no ledger number., ar: "..." } }
    save: { ledger_ref: "{{response.document_id}}", ledger_status: posted }
    save_on_error: { ledger_status: error, ledger_error: "{{error}}" }   # optional: kept on the record when the call fails
```

- Templates fill `{{record.x}}`, `{{input.x}}`, `{{today}}`, `{{seq:n}}` and `{{user.name}}`. A
  template that is a single placeholder keeps the value's type.
- **Simulated answers that depend on the record.** `simulate.cases` lists answers in order; the first
  whose conditions all hold answers instead of `response`. A case can also refuse (`fail`). The Test
  button and the record page name the case that answered, so a demo can show a paid bill, a pending one
  and a returned cheque from the same operation:

  ```yaml
  simulate:
    delay_ms: 500
    response: { status: PENDING }                         # when no case matches
    cases:
      - label: { en: Paid online, ar: مدفوعة إلكترونيًا }
        when: [ { field: paid_via, op: eq, value: gateway_online } ]
        response: { status: PAID, receipt_no: "RC-{{seq:6}}" }
      - label: { en: Duplicate invoice, ar: فاتورة مكررة }
        when: [ { field: ledger_ref, op: not_empty } ]
        fail: { en: The invoice number already exists in the ledger., ar: رقم الفاتورة موجود في النظام المالي. }
  ```

  Conditions read the record (`x` or `record.x`) or the call's input (`input.x`) with the ops `eq neq
  empty not_empty gt lt in not_in contains starts_with`. A refusal message (`fail`, `fail_when.message`)
  may quote the record or input (`"Plot {{record.plot_no}} is already registered."`). `fail_when` is checked first. A value may be a placeholder
  (`value: "{{today}}"`), and `gt`/`lt` compare two dates as dates, so `{ field: licence_expiry, op: lt,
  value: "{{today}}" }` answers "expired" for any licence that has lapsed by the day of the demo.
- **Translating codes** (`translate`). Outside systems send their own codes; your lists have their own
  options. `translate` maps a saved field's value before it is written, on an operation's `save` and on
  a message's `data`. `"*"` catches every other value, and `null` leaves the field out:

  ```yaml
  save: { esign_status: "{{response.status}}" }
  translate:
    esign_status: { SIGNED: signed, REJECTED: declined, EXPIRED: not_sent, "*": null }
  ```

  The checker refuses a translation for a field the operation does not save, and a target that is
  not one of the field's options.
- `body` (instead of `request`) holds a raw body such as a SOAP envelope.
- **Live** calls pass the egress allow-list, read the secret from the named environment variable,
  refuse redirects and time out. On a live system, the Test button only runs `read` operations.
- `max_class` (`public`, `internal` or `confidential`; Internal when left out) is the most sensitive
  material a live call may carry. A call for a record above it is held, and in work above it the
  system's operations are refused; above Internal, Sullam asks every time. An administrator can
  change it in Settings → Connected systems; `secret` is read as `confidential`, since Secret
  material never leaves through an integration.
- Every call, simulated or live, is logged with its request, response and duration.

### One system, several files (`extends`)

A business line can add operations and messages to a system defined elsewhere in the pack, in its
own file next to its own workflows:

```yaml
# connectors/payments.permits.yaml
extends: payments               # the id of a system defined in another file
operations:
  - id: permit_fee_bill
    name: { en: Bill a permit fee, ar: إصدار فاتورة رسوم التصريح }
    input: permits.application
    ...
inbound: []                     # optional, same shape as below
```

The parts are appended to the system in file-name order; everything else (name, auth, mode, base
URL, run_as) comes from the system's own file. The checker reports a part whose system does not
exist and an operation or message id used twice.

### Messages from outside systems (`inbound`)

A system can also send messages in: a portal says an application was submitted, a gateway says a bill
was paid. Each message adds a record, updates the matching one, or either (`upsert`). The write is
recorded under the system's name, with the authority of the persona in `run_as`, so workflows that watch
that list start exactly as if a person had typed it in.

```yaml
id: portal
run_as: u_integration          # required when the system sends messages
inbound_secret: PORTAL_INBOUND_KEY   # env var; the system sends it in the x-sullam-key header
inbound:
  - id: application_submitted
    name: { en: Application submitted, ar: تقديم طلب }
    target: applications.application   # module.entity
    action: create                     # create | update | upsert
    data:                              # fields to write; empty values are left out
      portal_ref: "{{payload.ApplicationNumber}}"
      applicant_name: "{{payload.Applicant.Name}}"
      area_sqm: "{{payload.Plot.Area}}"   # a single placeholder keeps its type
      received_on: "{{today}}"
      status: submitted
    sample:                            # what Admin → Connected systems → Send a test message sends
      ApplicationNumber: "APP-{{seq:6}}"
      Applicant: { Name: Example Trading LLC }
      Plot: { Area: 2400 }
  - id: bill_paid
    name: { en: Bill paid, ar: سداد فاتورة }
    target: finance.invoice
    action: update
    find: { field: number, value: "{{payload.BillNumber}}" }   # the record whose field equals this
    data: { paid: "{{payload.Amount}}", status: paid }
    sample: { BillNumber: INV-2026-00130, Amount: 13230 }
```

- Live messages go to `POST /api/inbound/<system>/<message>` with the key in `x-sullam-key`. A system
  with no key set on the server accepts nothing. Messages larger than 250 KB are refused.
- Every message, accepted or refused, is logged with the call log and in the Ledger. The record page
  lists it under Outside systems ("From the portal · Application submitted").
- Administrators can edit the sample before sending it, to show a refusal or an update.
- A message's `data` can be translated like an operation's `save` (see Translating codes): one
  `signature_status_changed` message can carry SIGNED, REJECTED and EXPIRED, and a code the list
  does not track changes nothing.

## Checking a pack

```
node scripts/lint-pack.mts packs/<pack> [packs/<other>]
```

Before installation, this checks every file in the pack against the same readers the server uses:
personas and roles, app definitions and formulas, seed records (fields, options, dates, links,
computed values), library files, desks, workflows (every step type), watches, imports, document
checks, connected systems and icon names. It prints one line per problem in plain words. `npm test`
runs it on every pack in the repository.

## skills/<slug>.md

A skill is a ready-made way of working that people pick with "/" in the chat box. The file name is
the slug (`policy.md` → `/policy`): 2–32 lowercase letters, digits or dashes. YAML front matter
comes first, then the instructions the agent follows when the skill is used.

```markdown
---
name: { en: What the policy says, ar: ماذا تقول السياسة }
description:
  en: "A short answer quoted from the published policies and circulars, with the section numbers."
  ar: "إجابة قصيرة مقتبسة من السياسات والتعاميم المنشورة مع أرقام البنود."
icon: scale
prompt: { en: "What does the policy say about {input}?", ar: "ماذا تقول السياسة عن {input}؟" }
example: senior citizens' renewal fees
---
Answer from the Library only.

- Start with a one-sentence answer, then up to four bullets with the exact section numbers.
```

| Key | Required | Meaning |
|---|---|---|
| `name`, `description` | yes | English and Arabic |
| `icon` | yes | an icon the app carries (`web/ui/icon-set.ts`) |
| `prompt` | no | the request template, in both languages, each with `{input}` where the person's words go. The language follows what the person typed |
| `example` | no | shown as a hint in the "/" menu |
| `desk` | no | the desk the job goes to when the person has not chosen one |
| `roles` | no | only these roles (and administrators) see the skill; empty means everyone |
| `owner` | no | a persona id: the skill becomes that person's own, seen by nobody else |
| `enabled` | no | `false` installs it switched off |

Instructions are 40–4,000 characters. A message may use up to three skills, and each person may
keep up to 40 of their own. Pack skills can be switched on and off in Skills but not edited there,
so every installation of the pack stays the same; change the file instead. A skill shapes the
request and the instructions only: it cannot add tools, raise a data class or skip an approval.
Using a skill is shown in the work log and written to the ledger.

`scripts/check-pack.mjs` checks the front matter, unknown keys, the slug, both languages, the icon,
the desk, the owner, the `{input}` template and the instruction length.

Sullam also picks skills itself: each request's instructions list the switched-on skills the person
may use (name and what it is for, the most used first, 1,500 characters in all), and the model loads
the one that fits with `load_skill`. So a good `description` says what the skill does and when to
use it.

## skills/<name>/SKILL.md (the open Agent Skills format)

A skill can also be a folder in the open format many AI products share (agentskills.io): the folder
is named after the skill and holds a `SKILL.md`, and may hold `scripts/`, `references/` and `assets/`.
The model reads a file with `read_skill_file` when the instructions point to it.

```markdown
---
name: site-checklist
description: Lists what to check on a site visit, with the form to fill. Use for site visits and inspections.
license: Apache-2.0
metadata:
  sullam.name.en: Site visit checklist
  sullam.name.ar: قائمة الزيارة الميدانية
  sullam.description.ar: يعدّ قائمة ما يُفحص في الزيارة الميدانية مع النموذج.
  sullam.icon: clipboard-check
---
Fill references/form.md for every visit, then list what to check.
```

| Key | Required | Meaning |
|---|---|---|
| `name` | yes | the folder's name: lower-case letters, digits and single dashes, at most 64 |
| `description` | yes | what it does and when to use it, at most 1,024 characters |
| `license`, `compatibility` | no | kept, and written back on export |
| `allowed-tools` | no | kept for export only; Sullam never approves a tool because a skill names it |
| `metadata` | no | other products' keys are kept; Sullam's own are flat `sullam.*` keys: `name.en`, `name.ar`, `description.en`, `description.ar`, `prompt.en`, `prompt.ar` (each with `{input}`), `example`, `icon`, `desk`, `roles` (comma-separated) |

Without `sullam.name.en` the first heading of the instructions, or the name with spaces, is used.
Instructions are at most 20,000 characters; a folder holds at most 40 files and 2 MB, with no links.
A skill chosen with "/" puts its first 4,000 characters in the instructions and says where the rest
and its files are. In Skills, people import a zip of such folders (or one `SKILL.md`) and export any
skill they can see in this format; imports arrive switched off, and a file that looks like it holds a
key or password stops the import. `scripts/lint-pack.mts` checks the folder as Sullam reads it.

A script in `scripts/` (Python or JavaScript) runs only through the code box, where it is switched
on: the model asks to run `<name>/scripts/<file>` with arguments, the approval card shows the
script's text, and it runs with the skill's other files beside it, no internet and the box's limits.

## demo/answers.yaml (optional)

Prepared wording for the built-in offline model, for recorded demos and walk-throughs. The offline
model only quotes sources, which reads stiffly on camera; this file lets a pack give one or two
questions a written answer. Real models never read it.

```yaml
answers:
  - id: inspection-tl-2026-0416
    match: [inspector, TL-2026-0416]        # the question must contain every phrase
    steps: [Find TL-2026-0416, Read the inspection notice, Check the findings]
    tools:                                  # run for real, with the person's own access
      - name: lookup_record
        args: { ref: TL-2026-0416 }
      - name: search_knowledge
        args: { query: "TL-2026-0416 inspection temperature log", k: 6 }
    needs: [Site Inspection Notice]         # fall back to quoting if this source is not returned
    answer:
      en: |
        The inspection found two minor issues {cite:TL-2026-0416}{cite:Site Inspection Notice}.
      ar: |
        وجد التفتيش ملاحظتين بسيطتين {cite:TL-2026-0416}{cite:Site Inspection Notice}.
```

- The tools run and appear as steps exactly as in any other answer. Only read-only tools are
  allowed: `lookup_record`, `search_knowledge` and `read_source`.
- `{cite:A|B}` becomes the `[n]` of the first returned source whose heading contains both A and B,
  so every citation opens a passage that was really found. A marker with no match is dropped.
- If someone cannot see a source named in `needs`, the prepared wording is not used and the
  offline model quotes what that person can see, as usual.
- The tools run one per turn, as a model would. For filming, `SULLAM_DEMO_PACE_MS` (for example
  `1100`) sets the offline model's thinking time before each turn; the default is 250 ms.
- The answer states only what the cited sources say; anything else (such as a suggested next
  step) is phrased as a suggestion.

`scripts/check-pack.mjs` checks the keys, at least two match phrases, the allowed tools, that
`lookup_record` names a seeded record and `read_source` a library document, the `{cite:…}` markers and that every `needs` entry is cited.

## ledger.json (optional)

Back-dated audit history, so a fresh install can show how the client got here. It is written to the
ledger before anything else, in time order, and chained like any other entry. Entries dated after the
moment of loading are skipped. Use it for demos and migrations only; live actions are recorded by Sullam.

```json
[ { "at": "2026-09-07T10:30:00+04:00", "actor": "u_khalid", "actorType": "user",
    "action": "rung.changed", "subject": "licensing/renewal-decision", "deskId": "licensing",
    "summary": "Khalid Al Nuaimi moved “Draft renewal decisions” from Watch to Suggest.",
    "data": { "from": "watch", "to": "suggest" } } ]
```

`actor` is a persona id, `sullam` (with `actorType: agent`), `system`, or `routine:<id>` (with
`actorType: system`, a `data.runId` from that routine's `runs`, and the record or routine as `subject`).
An entry that points at a signal (`data.signal`) must use that signal's time and person. A
`routine.published` entry must use the routine's `published` time.
