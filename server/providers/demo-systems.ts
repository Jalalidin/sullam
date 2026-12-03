// The built-in model's rules for connected systems and scheduled tasks. Like the rest of the demo
// model it writes no free text: it picks the operation whose name and description share the most
// words with the request, fills its values from the request (references, statuses, numbers, quoted
// text), and then shows what the system answered as a list or a table. The calls are real.
import type { ToolSpec } from './types.ts';

interface Done {
  name: string;
  args: any;
  content: string;
}
export interface PlannedCall {
  name: string;
  args: Record<string, any>;
}

const STOP = new Set('a an and are as at be by can could do does for from has have how i if in is it its me my of on or our please show tell that the their them there these this to us was we what when where which who why will with would you your about give all any each get list find check look up into than then also now today'.split(' '));
const WRITE = /\b(mark|clear|cleared|return|returned|recall|record|register|add|update|set|cancel|approve|create|post|log|note|change|close|reopen|assign|bounce)\b/i;
const SCHEDULE = /\b(every|each)\s+(morning|evening|night|day|weekday|working day|week|month|hour|sunday|monday|tuesday|wednesday|thursday|friday|saturday|\d+\s*min)|\b(daily|weekly|monthly|hourly)\b/i;
const ANY_REF = /\b[A-Z]{2,5}-\d{2,4}-\d{2,6}\b|\b[A-Z]{2,5}-\d{3,8}\b/g;

const stem = (w: string) => {
  let s = w.toLowerCase();
  if (s.length > 4 && s.endsWith('ies')) return s.slice(0, -3) + 'y';
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  return s;
};
const stems = (text: string) =>
  String(text || '')
    .replace(ANY_REF, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z]+/)
    .filter((w) => w.length > 2 && !STOP.has(w.toLowerCase()))
    .map(stem);

/** Operations of systems an administrator connected from their API description (packs' simulated systems keep their own flows). */
export const systemTools = (tools: ToolSpec[]) => tools.filter((t) => t.name.startsWith('system_') && / Live system\. /.test(t.description));
const changes = (t: ToolSpec) => /This changes data/.test(t.description);

/** The values an operation needs, read from the person's words. */
function argsFor(t: ToolSpec, clause: string, whole: string, used: Set<string>) {
  const props: Record<string, any> = t.parameters?.properties || {};
  const args: Record<string, any> = {};
  const cs = new Set(stems(clause));
  const refs = [...new Set(whole.match(ANY_REF) || [])];
  const quoted = /[“"]([^”"]{2,300})[”"]/.exec(whole)?.[1] || /:\s+([^.]{4,300})\.?\s*$/.exec(clause)?.[1];
  for (const [key, p] of Object.entries<any>(props)) {
    const desc = String(p?.description || '');
    if (Array.isArray(p?.enum)) {
      const hit = p.enum.find((v: string) => {
        const words = String(v).toLowerCase().split(/[_\s-]+/);
        return words.every((w) => cs.has(stem(w)) || clause.toLowerCase().includes(w));
      });
      if (hit != null) args[key] = hit;
      continue;
    }
    if (p?.type === 'number' && /(^|_)(no|number|seq|index)$/.test(key)) {
      // "instalment 3", "instalment no. 3"
      const word = key.split('_')[0];
      const n = new RegExp(`${word}\\w*\\s*(?:no\\.?|number|#)?\\s*(\\d{1,4})\\b`, 'i').exec(whole);
      if (n) args[key] = Number(n[1]);
      continue;
    }
    if (/(^|_)(id|no|number|ref|reference|code)$/.test(key)) {
      // The reference whose prefix matches the example in the description, else the first one not used yet.
      const example = /e\.g\.\s*"([A-Z]{2,5})-/.exec(desc)?.[1];
      const pick = (example && refs.find((r) => r.startsWith(`${example}-`))) || (!example ? refs.find((r) => !used.has(r)) : undefined);
      if (pick) {
        args[key] = pick;
        used.add(pick);
      }
      continue;
    }
    if (p?.type === 'number') {
      if (/day/.test(key)) {
        const n = /(\d{1,3})\s*(?:working\s+)?days?/i.exec(clause) || (/\bweek\b/i.test(clause) ? ['', '7'] : /\bmonth\b/i.test(clause) ? ['', '30'] : null);
        if (n) args[key] = Number(n[1]);
      } else if (/amount|value|paid|sum/.test(key)) {
        const n = /(?:aed|dhs?)\s*([\d,]+(?:\.\d+)?)/i.exec(whole) || /([\d,]{4,}(?:\.\d+)?)/.exec(whole.replace(ANY_REF, ' '));
        if (n) args[key] = Number(n[1].replace(/,/g, ''));
      }
      continue;
    }
    if (/^(text|note|notes|reason|comment|comments|remark|remarks|message)$/.test(key)) {
      if (quoted) args[key] = quoted.trim();
      continue;
    }
    if (/^(query|q|search|keyword|keywords|name|term)$/.test(key)) {
      const named = /\b(?:for|named|called|of|from)\s+([A-Z][\w&'.-]*(?:\s+[A-Z][\w&'.-]*){0,4})/.exec(clause.replace(ANY_REF, ' '));
      if (quoted && !Object.keys(props).some((k) => /^(text|note|reason|comment)$/.test(k))) args[key] = quoted.trim();
      else if (named) args[key] = named[1].trim();
      else if (refs.length && !Object.keys(args).length) args[key] = refs[0];
      continue;
    }
    if (/date/.test(key)) {
      const d = /\b\d{4}-\d{2}-\d{2}\b/.exec(whole);
      if (d) args[key] = d[0];
      else if (/\btoday\b/i.test(whole)) args[key] = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
      continue;
    }
    if (/method|channel/.test(key)) {
      const m = /\b(cash|cheque|transfer|card|online)\b/i.exec(whole);
      if (m) args[key] = m[1].toLowerCase();
    }
  }
  return args;
}

/** Words every operation's name shares (the system's own name) say nothing about which one is meant. */
function sharedWords(sys: ToolSpec[]) {
  const sets = sys.map((t) => new Set(stems(t.name.replace(/^system_/, '').replace(/_/g, ' '))));
  return new Set([...(sets[0] || [])].filter((w) => sys.length > 1 && sets.every((x) => x.has(w))));
}
function score(t: ToolSpec, clause: string, shared: Set<string>) {
  const cs = [...new Set(stems(clause))].filter((w) => !shared.has(w));
  const name = new Set(stems(t.name.replace(/^system_/, '').replace(/_/g, ' ')));
  const props: Record<string, any> = t.parameters?.properties || {};
  const more = new Set(stems(`${t.description} ${Object.keys(props).join(' ')} ${Object.values<any>(props).flatMap((p) => p?.enum || []).join(' ')}`));
  return cs.reduce((n, w) => n + (name.has(w) ? 2 : more.has(w) ? 1 : 0), 0);
}

/** The schedule a person asked for and the request with it taken out ("every weekday at 7, list … and brief me"). */
function scheduleParts(query: string) {
  const m = /\b(?:(?:every|each)\s+(?:\w+\s+){0,2}?(?:morning|evening|night|day|weekday|working day|week|month|hour|sunday|monday|tuesday|wednesday|thursday|friday|saturday|\d+\s*min(?:utes)?)|daily|weekly|monthly|hourly)(?:\s+(?:morning|evening))?(?:\s+at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?/i.exec(query);
  if (!m) return null;
  const rest = (query.slice(0, m.index) + query.slice(m.index + m[0].length))
    .replace(/^[\s,:;-]+|[\s,;-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^(please\s+)?(can you|could you|i want you to|i need you to)\s+/i, '');
  const instructions = rest ? rest[0].toUpperCase() + rest.slice(1) : '';
  const topic = instructions
    .replace(/^(please\s+)?(list|show|check|tell me|give me|find|get|summari[sz]e|review|look at|brief me on|report on|report)\s+(me\s+)?(the\s+|all\s+|any\s+)?/i, '')
    .replace(/[,;]?\s*(and|then)\s+(brief|tell|notify|send|report|message|alert|let)\b.*$/i, '')
    .replace(/\b(which|what|whether|if any)\s+/gi, '')
    .replace(/[.!?]+$/, '');
  // Whole words only: a title is never cut in the middle of one.
  const short = topic.length > 56 ? topic.slice(0, 57).replace(/\s+\S*$/, '').replace(/\s+(and|or|the|of|to|for|are|is|have|has)$/i, '') : topic;
  const title = short ? short[0].toUpperCase() + short.slice(1) : 'Scheduled task';
  return { schedule: m[0].trim(), instructions, title };
}

/** Which connected-system operations to call for this request (first turn only), or a task to schedule. */
export function planSystems(query: string, tools: ToolSpec[], done: Done[]): PlannedCall[] {
  const sys = systemTools(tools);
  const sched = tools.find((t) => t.name === 'schedule_task');
  if (done.some((d) => d.name.startsWith('system_') || d.name === 'schedule_task')) return [];
  if (sched && SCHEDULE.test(query) && sys.length) {
    const p = scheduleParts(query);
    if (p?.instructions) return [{ name: 'schedule_task', args: p }];
  }
  if (!sys.length) return [];
  const calls: PlannedCall[] = [];
  const used = new Set<string>();
  const shared = sharedWords(sys);
  const clauses = query
    .split(/\s*(?:[;?!]|\.(?=\s|$)|,?\s+\band\b\s+(?!(?:brief|tell|notify|send|report|let)\b)|,?\s+\bthen\b\s+)\s*/i)
    .map((c) => c.trim())
    .filter((c) => c.length > 3);
  for (const clause of clauses.length ? clauses : [query]) {
    const write = WRITE.test(clause);
    // The best match; between equals, the operation that names one thing (a contract) beats a search.
    const ranked = sys
      .filter((t) => changes(t) === write)
      .map((t) => ({ t, s: score(t, clause, shared) }))
      .filter((x) => x.s >= 2)
      .sort((a, b) => b.s - a.s || (b.t.parameters?.required?.length || 0) - (a.t.parameters?.required?.length || 0));
    for (const { t } of ranked) {
      const args = argsFor(t, clause, query, new Set(used));
      const required: string[] = t.parameters?.required || [];
      if (!required.every((r) => args[r] != null && args[r] !== '')) continue;
      for (const v of Object.values(args)) if (typeof v === 'string' && ANY_REF.test(v)) used.add(v);
      ANY_REF.lastIndex = 0;
      if (!calls.some((c) => c.name === t.name && JSON.stringify(c.args) === JSON.stringify(args))) calls.push({ name: t.name, args });
      break;
    }
    if (calls.length >= 3) break;
  }
  return calls;
}

// ---- answers ---------------------------------------------------------------------------------------
const label = (k: string) => {
  const w = k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  return w[0].toUpperCase() + w.slice(1);
};
const MONEY = /amount|total|balance|rent|paid|due$|outstanding|value|collected|overdue$/i;
function show(k: string, v: any): string {
  if (v == null || v === '') return '–';
  if (typeof v === 'number') return MONEY.test(k) || Math.abs(v) >= 10000 ? v.toLocaleString('en-US') : String(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string') return /^[A-Z][A-Z_]{3,}$/.test(v) ? label(v) : v.replace(/\|/g, '/').replace(/\n+/g, ' ');
  if (Array.isArray(v)) return v.every((x) => typeof x !== 'object') ? v.join(', ') : `${v.length} ${v.length === 1 ? 'item' : 'items'}`;
  const o = Object.entries(v).filter(([, x]) => x == null || typeof x !== 'object');
  return o.slice(0, 3).map(([, x]) => show('', x)).join(' · ');
}
const isRows = (v: any) => Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object' && !Array.isArray(x));
function table(rows: any[], max = 12) {
  const keys = Object.keys(rows[0]).filter((k) => rows.some((r) => r[k] != null && (typeof r[k] !== 'object' || Array.isArray(r[k])))).slice(0, 7);
  const lines = [`| ${keys.map(label).join(' | ')} |`, `| ${keys.map(() => '---').join(' | ')} |`, ...rows.slice(0, max).map((r) => `| ${keys.map((k) => show(k, r[k])).join(' | ')} |`)];
  if (rows.length > max) lines.push(`\n…and ${rows.length - max} more.`);
  return lines.join('\n');
}
function render(v: any, depth = 0): string {
  if (isRows(v)) return table(v);
  if (Array.isArray(v)) return v.length ? v.map((x) => `- ${show('', x)}`).join('\n') : 'Nothing was returned.';
  if (!v || typeof v !== 'object') return String(v ?? 'No content.');
  const out: string[] = [];
  const flat = Object.entries(v).filter(([, x]) => x == null || typeof x !== 'object');
  if (flat.length) out.push(flat.map(([k, x]) => `- **${label(k)}:** ${show(k, x)}`).join('\n'));
  for (const [k, x] of Object.entries<any>(v)) {
    if (x == null || typeof x !== 'object') continue;
    if (Array.isArray(x) && !x.length) continue;
    if (Array.isArray(x) && x.every((y) => typeof y !== 'object')) out.push(`**${label(k)}**\n${x.map((y) => `- ${y}`).join('\n')}`);
    else if (depth < 2) out.push(`**${label(k)}**${isRows(x) ? ` (${x.length})` : ''}\n\n${render(x, depth + 1)}`);
  }
  return out.join('\n\n');
}

/** What the connected systems answered, as lists and tables; null when none was called. */
export function composeSystems(done: Done[]): string | null {
  const parts: string[] = [];
  for (const d of done) {
    if (d.name === 'schedule_task') {
      parts.push(/^Scheduled/.test(d.content) ? d.content.replace(/^Scheduled/, 'Done. I scheduled') : d.content);
      continue;
    }
    if (!d.name.startsWith('system_')) continue;
    const m = /^(.+?) answered(?: \(simulated\))?: ([\s\S]*)$/.exec(d.content);
    if (!m) {
      parts.push(d.content || 'The system gave no answer.');
      continue;
    }
    let body = m[2].replace(/\. Saved on [^.]+: [^.]+\.$/, '');
    let data: any;
    try {
      data = JSON.parse(body);
    } catch {
      data = undefined;
    }
    // "system_property_leasing_system_list_cheques" → "list cheques" (the system is already named).
    const own = m[1].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const full = d.name.replace(/^system_/, '').replace(/_/g, ' ');
    const what = full.startsWith(`${own} `) ? full.slice(own.length + 1) : full;
    const given = Object.entries(d.args || {}).filter(([, v]) => v != null && v !== '' && typeof v !== 'object');
    const count = isRows(data) ? ` with ${data.length} ${data.length === 1 ? 'row' : 'rows'}` : Array.isArray(data) && !data.length ? ' with nothing' : '';
    const head = `**${m[1]}** answered (${what}${given.length ? `: ${given.map(([, v]) => v).join(', ')}` : ''})${count}:`;
    parts.push(Array.isArray(data) && !data.length ? head.replace(/:$/, '.') : `${head}\n\n${data === undefined ? body.slice(0, 1500) : render(data)}`);
  }
  return parts.length ? parts.join('\n\n') : null;
}
