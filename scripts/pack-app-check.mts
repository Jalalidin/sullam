// Changing an installed app (issue 696): a preview names how many records sit in a status that
// would disappear and will not publish until each of those statuses has a mapping; publishing keeps
// the old value in each record's history and writes one module.updated line with both versions;
// rolling back restores the earlier manifest and its tools; a workflow whose condition uses a
// removed field is listed and paused, with a notice, and does not run; a newer pack folder updates
// an app that is already installed; uninstalling the demo contracts app lists what depends on it
// before it happens, those workflows then do not run, and installing it again offers to resume them.
// The difference list is the same sentence in English and in Arabic, with Arabic plurals.
//
//   node --import tsx scripts/pack-app-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const packDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-pack-app-'));
fs.cpSync(path.join(import.meta.dirname, '..', 'packs', 'demo-municipal'), packDir, { recursive: true });

const { bootKit } = await import('./kit.mts');
const k = await bootKit({ pack: packDir });
const ADMIN = 'u_aisha';
const NOURA = 'u_noura';

const L = (en: string, ar: string) => ({ en, ar });
const { upsertModule, getModule } = await import('../server/modules/registry.ts');
const { createRecord } = await import('../server/records.ts');
const { insertRoutine, getRoutine, listRuns } = await import('../server/routines/store.ts');
const { upsertImport } = await import('../server/imports/store.ts');
const { listTools } = await import('../server/agent/tools.ts');

const base = {
  id: 'cases',
  version: '1.0.0',
  name: L('Case file', 'ملف الحالة'),
  icon: 'folder',
  category: 'custom',
  entities: [
    {
      id: 'case',
      label: L('Case', 'حالة'),
      plural: L('Cases', 'الحالات'),
      titleField: 'title',
      classification: 'internal',
      fields: [
        { id: 'title', type: 'text', label: L('Title', 'العنوان'), required: true },
        { id: 'note', type: 'text', label: L('Note', 'ملاحظة') },
        {
          id: 'status',
          type: 'status',
          label: L('Status', 'الحالة'),
          options: [
            { id: 'pending', en: 'Pending review', ar: 'قيد المراجعة' },
            { id: 'hold', en: 'On hold', ar: 'معلّق' },
            { id: 'one', en: 'One only', ar: 'واحد' },
            { id: 'few', en: 'A few', ar: 'بضعة' },
            { id: 'open', en: 'Open', ar: 'مفتوح' },
          ],
        },
      ],
    },
  ],
};
upsertModule(base, 'builder', { installed: true, by: ADMIN, category: 'custom' });
const quiet = { by: ADMIN, byType: 'user' as const, silent: true, noWorkflows: true };
const counts: Record<string, number> = { pending: 37, hold: 2, one: 1, few: 3 };
const pendingIds: string[] = [];
for (const [status, n] of Object.entries(counts)) {
  for (let i = 0; i < n; i++) {
    const rec = createRecord({ module: 'cases', entity: 'case', data: { title: `${status} ${i + 1}`, note: 'kept', status }, classification: 'internal' }, quiet);
    if (status === 'pending') pendingIds.push(rec.id);
  }
}

insertRoutine({
  id: 'cases_chase',
  name: L('Chase a note', 'متابعة الملاحظة'),
  description: null,
  desk_id: null,
  owner: NOURA,
  status: 'live',
  trigger: { type: 'event', module: 'cases', entity: 'case', on: 'created' },
  check: [{ field: 'note', op: 'not_empty' }],
  steps: [{ id: 'n', type: 'add_note', text: L('Noted.', 'سُجّل.') }],
  faces: [],
  source: 'user',
  published_by: ADMIN,
  published_at: new Date().toISOString(),
});
const probe = createRecord({ module: 'cases', entity: 'case', data: { title: 'Probe', note: 'kept', status: 'open' }, classification: 'internal' }, { by: ADMIN, byType: 'user' });
const ran = async () => {
  for (let i = 0; i < 40; i++) {
    if (listRuns('cases_chase').length) return listRuns('cases_chase');
    await new Promise((r) => setTimeout(r, 25));
  }
  return listRuns('cases_chase');
};
const before = await ran();
k.check('a live workflow whose condition reads a field runs when a record is created', before.length === 1, { runs: before.length });

const next = {
  ...base,
  version: '1.1.0',
  entities: [
    {
      ...base.entities[0],
      fields: [
        { id: 'title', type: 'text', label: L('Title', 'العنوان'), required: true },
        { id: 'extra', type: 'text', label: L('Site note', 'ملاحظة الموقع') },
        {
          id: 'status',
          type: 'status',
          label: L('Status', 'الحالة'),
          options: [{ id: 'open', en: 'Open', ar: 'مفتوح' }],
        },
      ],
    },
  ],
  tools: [{ id: 'case_ping', entity: 'case', risk: 'read', title: L('Ping a case', 'اختبار حالة') }],
};
const mappings = { 'case.pending': 'open', 'case.hold': 'open', 'case.one': 'open', 'case.few': 'open' };

const preview = await k.raw(ADMIN, 'POST', '/api/modules/cases/preview', { manifest: next });
const lines = (preview.body?.lines || []) as { en: string; ar: string }[];
const line = (en: string) => lines.find((l) => l.en === en);
k.check('the preview names how many records are in the status being removed', (preview.body?.statuses || []).find((s: any) => s.id === 'pending')?.count === 37, preview.body);
k.check('the difference list says "Status removed: Pending review, 37 records"', line('Status removed: Pending review, 37 records')?.en === 'Status removed: Pending review, 37 records');
k.check('and in Arabic «حالة محذوفة: قيد المراجعة، ٣٧ سجلًّا»', line('Status removed: Pending review, 37 records')?.ar === 'حالة محذوفة: قيد المراجعة، ٣٧ سجلًّا');
k.check('two records take the dual', line('Status removed: On hold, 2 records')?.ar === 'حالة محذوفة: معلّق، ٢ سجلان');
k.check('one record takes the singular', line('Status removed: One only, 1 record')?.ar === 'حالة محذوفة: واحد، ١ سجل');
k.check('three records take the plural for a few', line('Status removed: A few, 3 records')?.ar === 'حالة محذوفة: بضعة، ٣ سجلات');
k.check('the preview will not publish while a removed status has no mapping', preview.status === 200 && preview.body?.canPublish === false, { status: preview.status, canPublish: preview.body?.canPublish });
k.check(
  'a workflow whose condition uses the removed field is listed',
  (preview.body?.workflows || []).some((w: any) => w.id === 'cases_chase'),
  preview.body?.workflows,
);

const bare = {
  ...next,
  entities: [{ ...next.entities[0], fields: next.entities[0].fields.map((f) => (f.id === 'extra' ? { ...f, label: { en: 'Site note' } } : f)) }],
};
const missing = await k.raw(ADMIN, 'POST', '/api/modules/cases/preview', { manifest: bare, mappings });
k.check('a new label with no Arabic is flagged, and that alone refuses publishing', missing.body?.canPublish === false && (missing.body?.lines || []).some((l: any) => /Arabic is missing: Site note/.test(l.en) && /ينقص النص العربي/.test(l.ar)), missing.body?.lines);

const wide = { ...next, entities: [{ ...next.entities[0], classification: 'public' }] };
const widened = await k.raw(ADMIN, 'POST', '/api/modules/cases/preview', { manifest: wide, mappings });
k.check('lowering a list\'s class is marked as widening', (widened.body?.lines || []).some((l: any) => l.widening && /widened/i.test(l.en) && /اتسع/.test(l.ar)), widened.body?.lines);

const refused = await k.raw(ADMIN, 'POST', '/api/modules/cases/publish', { manifest: next });
const still = await k.raw(ADMIN, 'GET', `/api/records/${pendingIds[0]}`);
k.check('publishing with no mapping is refused, and the record keeps its status', refused.status === 409 && still.body?.record?.status === 'pending', { status: refused.status, record: still.body?.record?.status });

const officer = await k.raw(NOURA, 'POST', '/api/modules/cases/publish', { manifest: next, mappings });
k.check('an officer cannot publish a change (403)', officer.status === 403, officer.status);

const published = await k.raw(ADMIN, 'POST', '/api/modules/cases/publish', { manifest: next, mappings });
const moved = await Promise.all(pendingIds.map(async (id) => (await k.raw(ADMIN, 'GET', `/api/records/${id}`)).body));
const oldValue = (body: any) => (body?.history || []).some((h: any) => h.change?.status?.from === 'pending' && h.change?.status?.to === 'open');
k.check('after publishing, every moved record\'s history shows the old status', published.status === 200 && moved.length === 37 && moved.every(oldValue), { status: published.status, shown: moved.filter(oldValue).length });
const ledger = await k.raw(ADMIN, 'GET', '/api/ledger?limit=80');
const updated = (ledger.body?.entries || []).filter((e: any) => e.action === 'module.updated' && e.subject === 'cases');
k.check('the activity record has one module.updated entry with both versions', updated.length === 1 && updated[0]?.data?.fromVersion === '1.0.0' && updated[0]?.data?.toVersion === '1.1.0', updated.map((e: any) => e.data));
const toolsNow = listTools((t) => t.moduleId === 'cases').map((t) => t.name);
k.check('publishing registers the tool the new manifest adds', toolsNow.includes('case_ping'), toolsNow);
k.check('the workflow is paused', getRoutine('cases_chase')?.status === 'paused', getRoutine('cases_chase')?.status);
const notes = await k.raw(NOURA, 'GET', '/api/notifications');
k.check(
  'its owner is told, in Arabic',
  (notes.body?.items || []).some((n: any) => /متابعة الملاحظة/.test(`${n.title || ''} ${n.body || ''}`) && /أُوقف/.test(`${n.title || ''} ${n.body || ''}`)),
  (notes.body?.items || []).slice(0, 3),
);
const runsBefore = listRuns('cases_chase').length;
createRecord({ module: 'cases', entity: 'case', data: { title: 'After', note: 'kept', status: 'open' }, classification: 'internal' }, { by: ADMIN, byType: 'user' });
await new Promise((r) => setTimeout(r, 300));
k.check('the paused workflow does not run on the next record', listRuns('cases_chase').length === runsBefore, { before: runsBefore, after: listRuns('cases_chase').length });

const back = await k.raw(ADMIN, 'POST', '/api/modules/cases/rollback', {});
const restored = getModule('cases')?.manifest;
const statusBack = restored?.entities[0]?.fields.find((f) => f.id === 'status')?.options?.some((o) => o.id === 'pending');
const toolsBack = listTools((t) => t.moduleId === 'cases').map((t) => t.name);
k.check('rolling back returns the earlier manifest', back.status === 200 && restored?.version === '1.0.0' && statusBack === true && !restored?.entities[0]?.fields.some((f) => f.id === 'extra'), { status: back.status, version: restored?.version });
k.check('and the app\'s tools match that manifest again', back.status === 200 && !toolsBack.includes('case_ping') && toolsBack.includes('cases_case_search'), { status: back.status, tools: toolsBack });

// A newer pack folder, on the data folder this server already seeded.
const lic = path.join(packDir, 'modules', 'licensing.yaml');
const yaml = fs.readFileSync(lic, 'utf8');
fs.writeFileSync(lic, yaml.replace('version: 1.0.0', 'version: 1.1.0').replace('      - { id: ref, type: text, label: { en: Reference, ar: المرجع }, required: true, unique: true }\n', '      - { id: ref, type: text, label: { en: Reference, ar: المرجع }, required: true, unique: true }\n      - { id: site_note, type: text, label: { en: Site note, ar: ملاحظة الموقع } }\n'));
const untouched = await k.raw(ADMIN, 'GET', '/api/modules/licensing');
k.check('a newer file in the pack folder does not change an app that is already installed', !(untouched.body?.manifest?.entities?.[0]?.fields || []).some((f: any) => f.id === 'site_note'));
const fromPack = await k.raw(ADMIN, 'POST', '/api/modules/licensing/update-from-pack', { apply: true });
const fresh = await k.raw(ADMIN, 'GET', '/api/modules/licensing');
k.check('asking to update from that folder applies the new field on the same data folder', fromPack.status === 200 && fresh.body?.module?.version === '1.1.0' && (fresh.body?.manifest?.entities?.[0]?.fields || []).some((f: any) => f.id === 'site_note'), { status: fromPack.status, version: fresh.body?.module?.version });

// The demo contracts app, and what depends on it.
await k.as(ADMIN, 'POST', '/api/modules/contracts/install', {});
insertRoutine({
  id: 'contracts_renew',
  name: L('Renew a contract', 'تجديد عقد'),
  description: null,
  desk_id: null,
  owner: ADMIN,
  status: 'live',
  trigger: { type: 'event', module: 'contracts', entity: 'contract', on: 'created' },
  check: [],
  steps: [{ id: 'n', type: 'add_note', text: L('Renewed.', 'جُدّد.') }],
  faces: [],
  source: 'user',
  published_by: ADMIN,
  published_at: new Date().toISOString(),
});
upsertImport({ id: 'contracts_sheet', name: L('Contract sheet', 'جدول العقود'), target: 'contracts.contract', columns: { title: { from: ['Title'], type: 'text' } } });
upsertModule(
  {
    id: 'binders',
    version: '1.0.0',
    name: L('Binders', 'الملفات'),
    icon: 'folder',
    entities: [
      {
        id: 'binder',
        label: L('Binder', 'ملف'),
        plural: L('Binders', 'الملفات'),
        titleField: 'title',
        fields: [
          { id: 'title', type: 'text', label: L('Title', 'العنوان'), required: true },
          { id: 'contract', type: 'ref', entity: 'contracts.contract', label: L('Contract', 'العقد') },
        ],
      },
    ],
  },
  'builder',
  { installed: true, by: ADMIN, category: 'custom' },
);
const ask = await k.raw(ADMIN, 'POST', '/api/modules/contracts/uninstall', {});
const deps = ask.body?.dependents || {};
k.check('uninstalling lists the workflow, the import and the link, and waits', ask.status === 409 && ask.body?.needsConfirm === true && (deps.workflows || []).some((w: any) => w.id === 'contracts_renew') && (deps.imports || []).some((d: any) => d.id === 'contracts_sheet') && (deps.links || []).some((d: any) => d.app === 'binders' && d.field === 'contract'), ask.body);
k.check('and the app is still installed until that is confirmed', getModule('contracts')?.installed === true);
const gone = await k.raw(ADMIN, 'POST', '/api/modules/contracts/uninstall', { confirm: true });
k.check('confirming uninstalls it and pauses the workflow', gone.status === 200 && gone.body?.module?.installed === false && getRoutine('contracts_renew')?.status === 'paused', { status: gone.status, installed: gone.body?.module?.installed, workflow: getRoutine('contracts_renew')?.status });
const backOn = await k.raw(ADMIN, 'POST', '/api/modules/contracts/install', {});
k.check('installing it again offers to resume that workflow', (backOn.body?.resume || []).some((w: any) => w.id === 'contracts_renew') && getRoutine('contracts_renew')?.status === 'paused', backOn.body?.resume);
const sample = (await k.raw(ADMIN, 'GET', '/api/modules/contracts/contract/records?limit=1')).body?.records?.[0];
const runsAt = listRuns('contracts_renew').length;
if (sample) createRecord({ module: 'contracts', entity: 'contract', data: { ...sample.data, title: 'After uninstall' }, classification: 'internal' }, { by: ADMIN, byType: 'user' });
await new Promise((r) => setTimeout(r, 300));
k.check('that workflow does not run while it is paused', listRuns('contracts_renew').length === runsAt, { before: runsAt, after: listRuns('contracts_renew').length });
const resumed = await k.raw(ADMIN, 'POST', '/api/modules/contracts/install', { resume: true });
k.check('accepting the offer resumes it', resumed.status === 200 && resumed.body?.resumed === true && getRoutine('contracts_renew')?.status === 'live' && (resumed.body?.resume || []).length === 0, { status: getRoutine('contracts_renew')?.status, body: resumed.body });

fs.rmSync(packDir, { recursive: true, force: true });
k.done('pack-app-check');
