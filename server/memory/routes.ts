// REST for memory: /api/memory. A person reads and edits their own notes and brief, switches memory
// off, and runs, accepts, discards or undoes a memory review. Administrators also keep the shared
// notes everyone's conversations read. Note text never goes into the ledger; the fact of a change does.
import { Hono, type Context } from 'hono';
import { freshBody, requireUser, type AppEnv } from '../auth.ts';
import { get, getSetting } from '../db.ts';
import { publish } from '../events.ts';
import { record as ledger } from '../ledger.ts';
import { can, type User } from '../policy.ts';
import { applyDream, discardDream, startDream, undoDream } from './dream.ts';
import { KINDS, LIMITS, SHARED, acceptPending, countNotes, forgetNote, listAllAgentNotes, listPending, recentlyLearned, undoSupersede, unforget, getBrief, getDream, getMemory, getPrefs, insertNote, listDreams, listNotes, looksSecret, openDream, saveBrief, savePrefs, tidy, updateNote, type Kind, type Memory, type Scope, noteClass } from './store.ts';
import { getAgent, listRoster } from '../resident/agents.ts';
import { markOf, refusalFor, turnOnList } from './special.ts';
import { DATA_CLASSES, classRank, type DataClass } from '../config.ts';
import { CLASS_AR, asClass, className, ownCleared } from '../agent/clearance.ts';

export const memoryRouter = new Hono<AppEnv>();
memoryRouter.use('*', requireUser);

/** The body, and then the person acting asked about again (freshBody): a change acts on who they are when it arrives. */
const body = async (c: Context<AppEnv>) => (await freshBody(c)) as any;
const scopeOf = (v: unknown): Scope => (v === 'shared' ? 'shared' : 'personal');
const mayEdit = (u: User, m: Pick<Memory, 'owner' | 'scope'>) => (m.scope === 'shared' ? can(u, 'admin') : m.owner === u.id);
const changed = (u: User, scope: Scope) => publish(scope === 'shared' ? 'memory' : `user:${u.id}`, 'memory.changed', { scope });
/** A note about the person of a sensitive kind they did not turn on, or one never kept (special.ts, #72): the refusal, in both languages. */
const sensitive = (u: User, text: string) => {
  const r = refusalFor(text, getPrefs(u.id).special);
  return r ? { error: r.en, error_ar: r.ar } : null;
};

// A note above the person's clearance is not theirs to see or change (they may have been cleared lower since it
// was saved): it is left out of every list and answers "not found", and is kept.
const seen = (u: User, m: Pick<Memory, 'data_class'>) => ownCleared(u, noteClass(m));
/** The class a person gives a note: Internal unless chosen, never above their clearance. */
function chosenClass(u: User, v: unknown): DataClass | { error: string; error_ar: string; status: 400 | 403 } {
  if (v == null || v === '') return 'internal';
  if (!DATA_CLASSES.includes(v as DataClass)) return { error: `dataClass must be one of ${DATA_CLASSES.join(', ')}`, error_ar: `يجب أن يكون التصنيف واحدًا من: ${DATA_CLASSES.join('، ')}`, status: 400 };
  if (!ownCleared(u, v as DataClass)) return { error: `A note cannot be kept above your clearance (${className(u.clearance)}).`, error_ar: `لا يمكن حفظ ملاحظة فوق مستوى اطلاعك («${CLASS_AR[asClass(u.clearance)]}»).`, status: 403 };
  return v as DataClass;
}

/** The wording a note replaced, shown only when that note's class is no higher than this one's. */
function replacedText(m: Memory) {
  const old = m.replaces ? getMemory(m.replaces) : null;
  return old && classRank(noteClass(old)) <= classRank(noteClass(m)) ? old.text : null;
}

function view(m: Memory) {
  const t = m.thread_id ? get<{ id: string; title: string }>('SELECT id, title FROM threads WHERE id = ?', m.thread_id) : null;
  // 'after-work': Sullam proposed it from a piece of work it reviewed (stage 4D).
  const ag = m.agent_id || (m.proposed_by && m.proposed_by !== 'after-work') ? getAgent((m.agent_id || m.proposed_by)!) : undefined;
  return { dataClass: noteClass(m), agent: m.agent_id ? { id: m.agent_id, name: ag?.name || 'An agent' } : null, proposedBy: m.proposed_by === 'after-work' ? 'after-work' : m.proposed_by ? ag?.name || getAgent(m.proposed_by)?.name || null : null, status: m.status, replaces: replacedText(m), uses: m.uses || 0, id: m.id, scope: m.scope, kind: m.kind, text: m.text, source: m.source, quote: m.quote, pinned: !!m.pinned, dream_id: m.dream_id, thread: t ? { id: t.id, title: t.title || 'Conversation' } : null, created_at: m.created_at, updated_at: m.updated_at, special: m.scope === 'personal' ? markOf(m.text) : [] };
}

memoryRouter.get('/', (c) => {
  const u = c.get('user');
  const personal = getSetting<{ kind?: string } | null>('workspace', null)?.kind === 'personal';
  return c.json({
    prefs: getPrefs(u.id),
    brief: getBrief(u.id)?.text || '',
    notes: listNotes(u.id).filter((m) => seen(u, m)).map(view),
    // Each agent's own notes, the notes waiting for a yes or no, and what was learned lately.
    agents: listRoster(u.id).map((a) => ({ id: a.id, name: a.name, isDefault: !!a.is_default })),
    agentNotes: listAllAgentNotes(u.id).filter((m) => seen(u, m)).map(view),
    pending: listPending(u.id).filter((m) => seen(u, m)).map(view),
    recent: recentlyLearned(u.id).filter((m) => seen(u, m)).map(view),
    // One person's own assistant has nobody to share notes with.
    shared: personal ? null : { brief: getBrief(u.id, 'shared')?.text || '', notes: listNotes(u.id, 'shared').filter((m) => seen(u, m)).map(view), canEdit: can(u, 'admin') },
    open: openDream(u.id),
    dreams: listDreams(u.id),
    limits: LIMITS,
    kinds: KINDS,
  });
});

memoryRouter.put('/prefs', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const patch: any = {};
  if (typeof b.enabled === 'boolean') patch.enabled = b.enabled;
  if (['review', 'auto', 'off'].includes(b.dream)) patch.dream = b.dream;
  // Only the kinds a person can turn on: ID numbers, visa status and criminal records are never kept.
  if (Array.isArray(b.special)) patch.special = turnOnList(b.special);
  const before = getPrefs(u.id).special;
  const prefs = savePrefs(u.id, patch);
  if ('enabled' in patch) ledger({ actor: u.id, actorType: 'user', action: 'memory.switched', subject: u.id, summary: `${u.name} switched their memory ${prefs.enabled ? 'on' : 'off'}.` });
  // Which kinds is left out of the record: that someone keeps health notes is itself a health detail.
  if ('special' in patch && JSON.stringify(before) !== JSON.stringify(prefs.special)) ledger({ actor: u.id, actorType: 'user', action: 'memory.sensitive', subject: u.id, summary: `${u.name} changed which sensitive details their memory keeps.` });
  changed(u, 'personal');
  return c.json({ prefs });
});

memoryRouter.put('/brief', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const scope = scopeOf(b.scope);
  if (scope === 'shared' && !can(u, 'admin')) return c.json({ error: 'Only an administrator can change what everyone shares.' }, 403);
  const text = String(b.text || '');
  if (looksSecret(text)) return c.json({ error: 'This looks like a password, key or card number. Memory is not the place for it.' }, 400);
  const no = scope === 'personal' ? sensitive(u, text) : null;
  if (no) return c.json(no, 400);
  const saved = saveBrief(u.id, text, scope);
  ledger({ actor: u.id, actorType: 'user', action: 'memory.brief', subject: scope === 'shared' ? SHARED : u.id, summary: scope === 'shared' ? `${u.name} changed the shared brief.` : `${u.name} changed their own brief.` });
  changed(u, scope);
  return c.json({ brief: saved });
});

memoryRouter.post('/notes', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const scope = scopeOf(b.scope);
  if (scope === 'shared' && !can(u, 'admin')) return c.json({ error: 'Only an administrator can add shared notes.' }, 403);
  const text = tidy(b.text);
  if (text.length < 3) return c.json({ error: 'Write the note first.' }, 400);
  if (looksSecret(text)) return c.json({ error: 'This looks like a password, key or card number. Memory is not the place for it.' }, 400);
  const no = scope === 'personal' ? sensitive(u, text) : null;
  if (no) return c.json(no, 400);
  if (countNotes(u.id, scope) >= LIMITS.notes) return c.json({ error: `Memory holds ${LIMITS.notes} notes. Forget some, or run a memory review to merge them.` }, 409);
  const cls = chosenClass(u, b.dataClass);
  if (typeof cls !== 'string') return c.json({ error: cls.error, error_ar: cls.error_ar }, cls.status);
  // Written by the person themselves: wanted, even if they once had the same thing forgotten.
  if (scope === 'personal') unforget(u.id, text);
  const m = insertNote({ userId: u.id, scope, kind: (KINDS as readonly string[]).includes(b.kind) ? (b.kind as Kind) : undefined, text, source: 'person', dataClass: cls });
  ledger({ actor: u.id, actorType: 'user', action: 'memory.saved', subject: m.id, summary: scope === 'shared' ? `${u.name} added a shared note.` : `${u.name} added a note to their memory.` });
  changed(u, scope);
  return c.json({ note: view(m) });
});

memoryRouter.patch('/notes/:id', async (c) => {
  const u = c.get('user');
  const m = getMemory(c.req.param('id'));
  if (!m || m.kind === 'brief' || m.status !== 'active' || !mayEdit(u, m) || !seen(u, m)) return c.json({ error: 'Note not found.' }, 404);
  const b = await body(c);
  const patch: { text?: string; kind?: Kind; pinned?: boolean; dataClass?: DataClass } = {};
  // The person may change a note's class within their clearance, lower included: it is written down (never the text).
  if (b.dataClass !== undefined) {
    const cls = chosenClass(u, b.dataClass);
    if (typeof cls !== 'string') return c.json({ error: cls.error, error_ar: cls.error_ar }, cls.status);
    if (cls !== noteClass(m)) patch.dataClass = cls;
  }
  if (b.text != null) {
    const text = tidy(b.text);
    if (text.length < 3) return c.json({ error: 'A note cannot be empty. Forget it instead.' }, 400);
    if (looksSecret(text)) return c.json({ error: 'This looks like a password, key or card number. Memory is not the place for it.' }, 400);
    const no = m.scope === 'personal' ? sensitive(u, text) : null;
    if (no) return c.json(no, 400);
    patch.text = text;
  }
  if ((KINDS as readonly string[]).includes(b.kind)) patch.kind = b.kind;
  if (typeof b.pinned === 'boolean') patch.pinned = b.pinned;
  const next = updateNote(m.id, patch)!;
  if (patch.dataClass)
    ledger({ actor: u.id, actorType: 'user', action: 'memory.classified', subject: m.id, summary: `${u.name} changed a ${m.scope === 'shared' ? 'shared ' : ''}note's class from ${className(noteClass(m))} to ${className(patch.dataClass)}.`, data: { from: noteClass(m), to: patch.dataClass } });
  if (patch.text != null) ledger({ actor: u.id, actorType: 'user', action: 'memory.edited', subject: m.id, summary: m.scope === 'shared' ? `${u.name} edited a shared note.` : `${u.name} edited a note in their memory.` });
  changed(u, m.scope);
  return c.json({ note: view(next) });
});

memoryRouter.delete('/notes/:id', (c) => {
  const u = c.get('user');
  const m = getMemory(c.req.param('id'));
  if (!m || m.kind === 'brief' || !mayEdit(u, m) || !seen(u, m)) return c.json({ error: 'Note not found.' }, 404);
  forgetNote(m.id);
  ledger({ actor: u.id, actorType: 'user', action: 'memory.forgotten', subject: m.id, summary: m.scope === 'shared' ? `${u.name} removed a shared note.` : `${u.name} had Sullam forget a note.` });
  changed(u, m.scope);
  return c.json({ ok: true });
});

// A note that waited for the person: yes makes it count, no removes it and it is not proposed again.
memoryRouter.post('/notes/:id/accept', (c) => {
  const u = c.get('user');
  const m = getMemory(c.req.param('id'));
  if (!m || m.status !== 'pending' || m.owner !== u.id || !seen(u, m)) return c.json({ error: 'Note not found.' }, 404);
  if (!m.agent_id && countNotes(u.id) >= LIMITS.notes) return c.json({ error: `Memory holds ${LIMITS.notes} notes. Forget some, or run a memory review to merge them.` }, 409);
  // Proposed before a kind was turned off, or before this rule: the yes is held to it as any new note is.
  const no = sensitive(u, m.text);
  if (no) return c.json(no, 400);
  const next = acceptPending(m.id)!;
  ledger({ actor: u.id, actorType: 'user', action: 'memory.accepted', subject: m.id, summary: `${u.name} accepted a note that was waiting.` });
  changed(u, 'personal');
  return c.json({ note: view(next) });
});
memoryRouter.post('/notes/:id/decline', (c) => {
  const u = c.get('user');
  const m = getMemory(c.req.param('id'));
  if (!m || m.status !== 'pending' || m.owner !== u.id || !seen(u, m)) return c.json({ error: 'Note not found.' }, 404);
  forgetNote(m.id);
  ledger({ actor: u.id, actorType: 'user', action: 'memory.declined', subject: m.id, summary: `${u.name} declined a note that was waiting.` });
  changed(u, 'personal');
  return c.json({ ok: true });
});
// A changed fact, undone: the older note comes back and the newer one goes.
memoryRouter.post('/notes/:id/undo', (c) => {
  const u = c.get('user');
  const m = getMemory(c.req.param('id'));
  if (!m || m.owner !== u.id || !m.replaces || !seen(u, m)) return c.json({ error: 'Nothing to undo.' }, 404);
  undoSupersede(m.id);
  changed(u, 'personal');
  return c.json({ ok: true });
});

memoryRouter.post('/dreams', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const d = startDream(u, { trigger: 'manual', instructions: typeof b.instructions === 'string' ? b.instructions : undefined });
  if (!('id' in d)) return c.json(d, 409);
  return c.json({ dream: d });
});
memoryRouter.get('/dreams/:id', (c) => {
  const d = getDream(c.req.param('id'));
  if (!d || d.owner !== c.get('user').id) return c.json({ error: 'Review not found.' }, 404);
  return c.json({ dream: d });
});
for (const [verb, fn] of [
  ['apply', applyDream],
  ['discard', discardDream],
  ['undo', undoDream],
] as const)
  memoryRouter.post(`/dreams/:id/${verb}`, async (c) => {
    // Someone else's review answers as a missing one does, as it does when read: 409 is for one of the caller's own
    // that is no longer waiting.
    const own = getDream(c.req.param('id'));
    if (!own || own.owner !== c.get('user').id) return c.json({ error: 'Review not found.' }, 404);
    const b = await body(c);
    const picks = Array.isArray(b.picks) ? b.picks.map(Number) : undefined;
    const d = verb === 'apply' ? applyDream(c.get('user'), own.id, picks) : fn(c.get('user'), own.id);
    if (!('id' in d)) return c.json(d, 409);
    return c.json({ dream: d });
  });
