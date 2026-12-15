// Reference numbers by year (issue 743): a pattern with a year starts again each year, the year is the office
// zone's (Asia/Dubai here, while the process clock is UTC), {HYYYY} gives the Umm al-Qura year, a pattern can
// keep a sequence for each value of a field ("{dept}/{YYYY}/{seq:3}"), and no number already given is given again.
// Offline.
// Usage: node --import tsx scripts/number-check.mts
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.env.NUMBER_CHECK_INNER) {
  const file = fileURLToPath(import.meta.url);
  const env: NodeJS.ProcessEnv = { ...process.env, NUMBER_CHECK_INNER: '1', TZ: 'UTC', SULLAM_TIMEZONE: 'Asia/Dubai' };
  delete env.SULLAM_DATA_DIR;
  const r = spawnSync(process.execPath, ['--import', 'tsx', file], { env, stdio: 'inherit', cwd: path.dirname(path.dirname(file)) });
  process.exit(r.status ?? 1);
}

const { bootKit } = await import('./kit.mts');

const k = await bootKit();
const { upsertModule } = await import('../server/modules/registry.ts');
const { renderNumber, nextNumber } = await import('../server/modules/derive.ts');
const { normalizeManifest, getEntity } = await import('../server/modules/manifest.ts');
const { createRecord, deleteRecord, getRecord } = await import('../server/records.ts');
const { setSetting } = await import('../server/db.ts');

const auto = (id: string, format: string, extra: Record<string, any> = {}) => ({ id, type: 'autonumber', format, ...extra });
const manifest = {
  id: 'registry_office',
  name: { en: 'Outgoing register', ar: 'سجل الصادر' },
  category: 'custom',
  entities: [
    {
      id: 'letter',
      label: { en: 'Letter', ar: 'خطاب' },
      fields: [
        { id: 'subject', type: 'text', label: { en: 'Subject', ar: 'الموضوع' } },
        { id: 'dept', type: 'select', options: ['HR', 'FIN'], label: { en: 'Department', ar: 'الإدارة' } },
        auto('dref', '{dept}/{YYYY}/{seq:3}'),
        auto('href', '{HYYYY}/{seq:4}'),
        auto('cont', 'C-{YYYY}-{seq:4}', { restart: 'never' }),
        auto('plain', '{seq:6}'),
        auto('odd', 'X-{foo}-{seq:2}'),
      ],
    },
    { id: 'outgoing', label: { en: 'Outgoing letter', ar: 'خطاب صادر' }, fields: [{ id: 'subject', type: 'text' }, auto('ref', 'OUT/{YYYY}/{seq:4}')] },
    { id: 'memo', label: { en: 'Memo', ar: 'مذكرة' }, fields: [{ id: 'subject', type: 'text' }, auto('ref', 'M/{YYYY}/{seq:3}')] },
    { id: 'notice', label: { en: 'Notice', ar: 'إشعار' }, fields: [{ id: 'subject', type: 'text' }, auto('ref', 'N/{YYYY}/{seq:3}')] },
  ],
};
const m = upsertModule(manifest, 'builder' as any, { installed: true, by: 'u_aisha' }).manifest;
const F = (entity: string, id: string) => getEntity(m, entity)!.fields.find((f) => f.id === id)!;
const put = (entity: string, data: Record<string, any>) => createRecord({ module: m.id, entity, data: { subject: 'Filed', ...data } }, { by: 'system', silent: true });

// Moments, as instants: 20 December 2026 at noon in Dubai, and 01:30 on 1 January 2027 in Dubai (still 31 December in UTC).
const DEC = new Date('2026-12-20T08:00:00Z');
const NEWYEAR = new Date('2026-12-31T21:30:00Z');
const FEB = new Date('2027-02-10T08:00:00Z');
const MUHARRAM = new Date('2027-06-06T08:00:00Z'); // 1 Muharram 1449 (Umm al-Qura)

k.check('01:30 on 1 January in Dubai is numbered in the new year on a server set to UTC', renderNumber('OUT/{YYYY}/{seq:4}', 43, NEWYEAR) === 'OUT/2027/0043', renderNumber('OUT/{YYYY}/{seq:4}', 43, NEWYEAR));
k.check('…and so are its month and day', renderNumber('{YY}{MM}{DD}-{seq:2}', 1, NEWYEAR) === '270101-01', renderNumber('{YY}{MM}{DD}-{seq:2}', 1, NEWYEAR));

// A year that already has numbers, as an import brings them.
for (const n of [41, 42, 43]) put('outgoing', { ref: `OUT/2026/00${n}` });
const ref = F('outgoing', 'ref');
const r1 = nextNumber(m.id, 'outgoing', ref, {}, DEC);
k.check('in December the year carries on after the numbers it has', r1 === 'OUT/2026/0044', r1);
const y1 = nextNumber(m.id, 'outgoing', ref, {}, NEWYEAR);
const y2 = nextNumber(m.id, 'outgoing', ref, {}, FEB);
k.check('the first number of 2027 is OUT/2027/0001, even at 01:30 on New Year’s night', y1 === 'OUT/2027/0001' && y2 === 'OUT/2027/0002', [y1, y2]);
const r2 = nextNumber(m.id, 'outgoing', ref, {}, DEC);
k.check('a late number for 2026 does not reuse 0044, which no record holds', r2 === 'OUT/2026/0045', r2);

// A sequence for each department.
const dref = F('letter', 'dref');
const d = [nextNumber(m.id, 'letter', dref, { dept: 'HR' }, DEC), nextNumber(m.id, 'letter', dref, { dept: 'HR' }, DEC), nextNumber(m.id, 'letter', dref, { dept: 'FIN' }, DEC), nextNumber(m.id, 'letter', dref, { dept: 'HR' }, FEB)];
k.check('a pattern with {dept} keeps one sequence for each department and year', d.join(' ') === 'HR/2026/001 HR/2026/002 FIN/2026/001 HR/2027/001', d);

// The Umm al-Qura year.
const href = F('letter', 'href');
const h = [nextNumber(m.id, 'letter', href, {}, NEWYEAR), nextNumber(m.id, 'letter', href, {}, FEB), nextNumber(m.id, 'letter', href, {}, MUHARRAM)];
k.check('{HYYYY} is the Umm al-Qura year, and its sequence starts again on 1 Muharram', h.join(' ') === '1448/0001 1448/0002 1449/0001', h);

// A pattern that says it never restarts, one without a year, and an unknown token, keep a single sequence.
const cont = F('letter', 'cont');
const c = [nextNumber(m.id, 'letter', cont, {}, DEC), nextNumber(m.id, 'letter', cont, {}, FEB)];
k.check('restart: never carries the sequence on into the next year', c.join(' ') === 'C-2026-0001 C-2027-0002', c);
const odd = [nextNumber(m.id, 'letter', F('letter', 'odd'), {}, DEC), nextNumber(m.id, 'letter', F('letter', 'odd'), {}, FEB)];
k.check('a {name} that is not a field stays as written, as before', odd.join(' ') === 'X-{foo}-01 X-{foo}-02', odd);

// Records made the ordinary way are numbered from the same counters.
const thisYear = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric' }).format(new Date());
const made = put('letter', { dept: 'FIN' });
const md = made.data;
k.check('a new record gets every number its list asks for', md.plain === '000001' && md.dref === `FIN/${thisYear}/${thisYear === '2026' ? '002' : '001'}` && /^\d{4}\/\d{4}$/.test(md.href) && md.odd === 'X-{foo}-03', md);
deleteRecord(made.id, { by: 'system', silent: true });
const again = put('letter', { dept: 'FIN' }).data;
k.check('a number given to a deleted record is not given again', again.plain === '000002' && again.href !== md.href && again.dref !== md.dref, [md, again]);

// Installations from before: one counter ran on across years. The first number after the upgrade keeps
// every number already given, and the new year still starts at 001.
for (const n of ['047', '048']) put('memo', { ref: `M/2026/${n}` });
setSetting(`autonumber:${m.id}.memo.ref`, 50); // 049 and 050 were given, and their records deleted
const mm = [nextNumber(m.id, 'memo', F('memo', 'ref'), {}, DEC), nextNumber(m.id, 'memo', F('memo', 'ref'), {}, FEB)];
k.check('after the upgrade, 2026 carries on after 050, and 2027 starts at 001', mm.join(' ') === 'M/2026/051 M/2027/001', mm);
for (const v of ['N/2026/010', 'N/2027/044']) put('notice', { ref: v });
setSetting(`autonumber:${m.id}.notice.ref`, 45); // January 2027 before the upgrade: the sequence ran on to 044, 045 was deleted
const nn = nextNumber(m.id, 'notice', F('notice', 'ref'), {}, FEB);
k.check('an upgrade in January after the old counter ran on into 2027 does not give 2027’s numbers again', nn === 'N/2027/046', nn);

// The pack format.
let refused = '';
try {
  normalizeManifest({ ...manifest, entities: [{ id: 'x', fields: [auto('n', 'X-{YYYY}-{seq}', { restart: 'monthly' })] }] });
} catch (e) {
  refused = (e as Error).message;
}
k.check('restart takes only yearly or never', /restart/.test(refused), refused);


k.done('number-check');
