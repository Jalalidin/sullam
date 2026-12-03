# What government and enterprise clients need from Sullam

A pattern-level brief on what public-sector and large-enterprise organisations in the UAE commonly
need from an assistant like Sullam. It describes no specific client, system or person. Use it to
shape demo packs, the core product and the sales story.

## 1. Who the buyers are

- **Service-delivery departments**: licensing, permits, inspections and enforcement. High-volume,
  rule-based casework that ends in a decision letter.
- **Asset and revenue departments**: real-estate and land assets, leases, tenants, billing,
  collections, refunds and arrears. Long contracts, with money at stake on every action.
- **Planning and compliance departments**: development approvals, plan checks against regulations,
  livability assessments. Document-heavy and map-centric.
- **Investment and partnership units**: investor pipelines, incentives, site offers, negotiations
  and awards. Closer to a CRM than to casework.
- **Customer and citizen services**: inquiries by portal, email, phone and walk-in, mostly answerable
  from published policy.
- **Central functions**: IT and security, internal audit, strategy and performance offices, and
  leadership offices that want one view across everything.
- A client usually runs several of these lines of business at once, each with its own rules, on one
  platform, one identity system and one audit trail.

## 2. The work: typical workflow shape

Almost every process follows the same backbone:

1. **Intake**: an application or case arrives from a portal, e-service, email or counter and gets a
   reference number immediately.
2. **Completeness and eligibility checks**: required documents present and valid (leases,
   certificates, plans, identity), dates in range, fees calculated, history checked.
3. **Assessment**: site inspection, technical review or comparison against a rule set; exceptions go
   to a specialist.
4. **Decision**: approve, approve with conditions, request information, or reject, each with a
   policy basis that must be cited.
5. **Letter or notice**: a formal, templated, bilingual letter with the reference, decision,
   conditions, deadlines and the clauses relied on.
6. **Approval chain**: maker drafts, checker approves. Conditional approvals, waivers, write-offs,
   refunds and large values escalate up a delegation-of-authority matrix with thresholds.
7. **Follow-up**: condition tracking, reminders, payment, appeal windows, renewal cycles.

Recurring characteristics:

- Rules change through **versioned policies and circulars**, often with temporary measures (relief
  periods, campaigns, fee holidays). Staff must apply the version valid on the relevant date.
- **Requests for information pause the clock** and are a large share of the work.
- Work arrives in **peaks**: renewal waves, year-end billing, campaigns.
- Much staff time goes on copy-and-check work across two or three systems.

## 3. Roles and separation of duties

- **Officer (maker)**: prepares the case, drafts the decision and letter.
- **Section head (checker)**: approves and countersigns conditional or exceptional outcomes; owns the
  team's rules and templates.
- **Director or authorised signatory**: decides above thresholds and on policy exceptions.
- **Specialist reviewers**: inspection, legal, finance, technical; consulted in parallel or in
  sequence.
- **Platform administrator and security administrator**: separate roles. One runs the platform; the
  other manages identities, permissions and classification.
- **Internal auditor**: reads everything, including history, and changes nothing.
- Expectations everywhere:
  - The person who drafts is never the only person who approves.
  - An automated agent has its **own identity and least-privilege permissions**, separate from the
    person who approves its proposals.
  - Formal and statutory decisions **stay with people**. Automation proposes, drafts and checks; it
    does not sign.
  - An authorised role can **stop one agent or all agents** at once; affected work falls back to the
    manual path.

## 4. Service levels

- Every public service has a **published service level** in working days. Weekends and holidays are
  excluded, and the clock pauses while the applicant owes information.
- Teams are measured on breaches. Leaders want **what will breach this week**, not last month's
  breaches.
- Escalation paths are defined: reminder, then section head, then director.
- Availability and disaster-recovery targets are written into contracts.

## 5. Language

- **Arabic and English everywhere**: UI, letters, reports, exports, chart and map labels, with
  correct right-to-left layout rather than an afterthought.
- Official correspondence uses formal Modern Standard Arabic. Many letters are issued in both
  languages, with the Arabic text prevailing.
- Names of businesses and people exist in both scripts. Search must work across both and across
  transliteration variants.
- Questions arrive in either language and must be answered in the same language, with citations.
- Project deliverables (requirements, designs, test evidence, training) are expected in both languages.

## 6. Documents

- **Policies, regulations and circulars** with effective dates. Superseded versions are kept because
  older cases and appeals still rely on them.
- **Procedures and process definitions** with roles per step and key control points.
- **Letter and notice templates** with placeholders, in both languages.
- **Checklists** for inspection, completeness and technical review.
- **Case evidence**: leases, contracts, certificates, site plans, identity documents, photographs,
  receipts.
- **Meeting minutes and recordings**. Decisions made in meetings often never reach written policy.
- **Spreadsheets**, data dictionaries and abbreviation glossaries.
- Mixed formats: Word, PDF (often scanned), spreadsheets, slides, images and audio.

## 7. Integration patterns

- **ERP as the system of record** for finance, procurement and HR. New systems publish to it and never
  become a second ledger.
- **Billing, collection and payment gateways**: fees, invoices, receipts, refunds, reconciliation.
- **Government e-service portals** where citizens and businesses apply. Back-office systems must
  follow the portal's service, security and experience standards.
- **GIS**: parcels, assets, districts and boundaries. Leaders expect to drill from a district on a
  map into its cases.
- **Identity**: workforce single sign-on through the enterprise directory, and the national digital
  identity for citizens and businesses. No application has its own login.
- **Registries and other authorities**: land and property, tenancy, company and trade registers,
  and certificates from civil defence, health and economic authorities.
- **Document management and digital signature**.
- APIs where they exist, files and scheduled extracts where they don't, and growing demand for
  events. Every source needs its own access approval, field mapping and data-owner sign-off, which is
  often the longest item on the plan.

## 8. Reporting and command-centre needs

- **Role-based home pages**: officers see their queue, heads see team load and approvals, leaders see
  cross-department indicators.
- **Operational dashboards**: backlog, ageing, breach risk, throughput, decision mix, revenue and
  arrears.
- **Command-centre views**: city-wide overview cards, alerts from source systems, map-linked
  drill-down by district and period, and layouts readable on a large screen across a room.
- **Source-faithful reporting**: approved definitions and thresholds only, missing data labelled
  rather than hidden, and counts that reconcile with the source.
- **Executive briefs**: short narratives with evidence for weekly and monthly meetings.
- AI output must be **clearly typed** as source fact, calculation, forecast or proposal, never blended.

## 9. Audit, classification and AI governance

- **Full audit trail** of user, system, configuration, permission and workflow actions; searchable and
  exportable.
- For agents, the trail must be **replayable**: evidence, tools called, rule or skill version, time,
  outcome and approver.
- **Policy check before output**: a failed check blocks the action, reports it and returns the matter
  to the manual path.
- **Classification** (public, internal, confidential, secret) applies to documents, records and
  fields. Access combines role, group and clearance. Answers must never leak content from documents
  the user cannot open.
- **Business-owned configuration**: senior business staff maintain thresholds, rates, dictionaries and
  rules, with impact previews, one-click rollback and an audit trail.
- **Acceptance evidence**: clients ask how accuracy is measured, on which test set and who signed it
  off. Measured, gated autonomy is easier to approve than a promise.

## 10. Procurement and deployment constraints

- **Data residency is contractual**: data stays in the country, on premises or in a sovereign or
  government cloud. Some workloads must run with no internet access.
- **Model hosting**: local models or a vetted provider inside the same boundary. The product must
  work with either and degrade gracefully without one.
- **Procurement by RFP**: requirement lists, compliance matrices, fixed phases, payments tied to
  deliverables, acceptance by test scenario, formal change requests.
- **Security review before go-live**: penetration tests, remediation windows, hardening guides and the
  client's own release governance.
- **Multi-entity growth**: further entities onboard later without rework, each with isolated data and
  users.
- **Configuration over customisation**, with extension points for integrations, and client teams able
  to run and extend the platform after handover.

## 11. What this means for Sullam

- Ship as **packs**: one folder per client turns the generic core into their product, so licensing,
  asset and investment units can share one platform.
- Make **citations and policy versions first-class**. A decision letter without a clause reference is
  not acceptable.
- Treat **maker-checker and the Trust Ladder as the same idea**: autonomy is earned per task from
  measured acceptance on sealed tests, and a person can always stop it.
- **Bilingual by construction**: every label, template and answer exists in both languages.
- **Local first**: run inside the client boundary, on their identity system and classification scheme.
- Lead with **the backlog and the letter**: clearing a peak of routine cases with correct, cited,
  bilingual drafts that a section head approves in minutes.
