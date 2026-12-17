// The agent's way back to attachments from earlier messages in the same conversation.
import { outsideHead } from '../agent/outside.ts';
import { hasUnsure, UNSURE_NOTE } from '../kb/figures.ts';
import { registerTool } from '../agent/tools.ts';
import type { DataClass } from '../config.ts';
import { citationFor, orderedParts, partsOf, pickParts } from './service.ts';
import { threadAttachments } from './store.ts';

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

export function registerAttachmentTools() {
  registerTool({
    name: 'read_attachment',
    title: { en: 'Read an attachment', ar: 'قراءة مرفق' },
    description:
      'Read files, web links or pasted text the person attached in this conversation. Give query to find the parts that matter, ' +
      'or id (att_… or the file name) to read one attachment. part reads one stored part (a number from an earlier result, starting at 0). ' +
      'from and to read a run of parts in order (numbers starting at 1; to is the last part). The result says how many parts are left. Cite parts as [n].',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for in the attachments, in plain words.' },
        id: { type: 'string', description: 'Optional attachment id (att_…) or file name.' },
        part: { type: 'integer', minimum: 0, description: 'One stored part, starting at 0, as numbered in an earlier result.' },
        from: { type: 'integer', minimum: 1, description: 'First part to read, starting at 1. Reads the following parts in order, up to the character budget.' },
        to: { type: 'integer', minimum: 1, description: 'Last part to read, starting at 1. Used with from.' },
      },
    },
    risk: 'read',
    // Files, links and pasted text are someone else's words (server/agent/outside.ts); a Library document is the
    // organisation's own unless it was filed from a link or a chat.
    outside: (_args, res) => (res.data?.outside?.length ? `an attachment (${String(res.data.outside.join(', ')).slice(0, 80)})` : null),
    source: 'knowledge',
    preview: (a) => (a?.query ? `Look in the attachments for "${a.query}"` : `Read ${a?.id || 'the attachments'}`),
    handler: async (args, ctx) => {
      // Images count only when text was read from them (or, for Library images, someone wrote a caption).
      const rows = ctx.threadId ? threadAttachments(ctx.threadId).filter((a) => a.user_id === ctx.user.id && (a.doc_kind !== 'image' || !!a.library_doc || (a.chunks?.length ?? 0) > 0)) : [];
      const key = String(args?.id || '').trim().toLowerCase();
      const chosen = key ? rows.filter((a) => a.id.toLowerCase() === key || a.name.toLowerCase() === key) : rows;
      if (!chosen.length)
        return {
          content: key ? `No attachment "${args.id}" in this conversation. Attached: ${rows.map((a) => `${a.name} (${a.id})`).join(', ') || 'none'}.` : 'Nothing readable is attached in this conversation.',
          summary: 'No matching attachment',
          isError: !rows.length,
          data: { summary: { en: 'No matching attachment', ar: 'لا يوجد مرفق مطابق' } },
        };
      const query = String(args?.query || '').trim();
      const budget = Math.max(2500, Math.floor(9000 / chosen.length));
      const from = Number.isInteger(args?.from) && args.from >= 1 ? (args.from as number) : null;
      const to = Number.isInteger(args?.to) && args.to >= 1 ? (args.to as number) : null;
      const lines: string[] = [];
      const tails: string[] = [];
      const reads: { attachmentId: string; parts: number[]; total: number; left: number }[] = [];
      let shown = 0;
      for (const a of chosen) {
        ctx.touchClass(a.classification as DataClass);
        const parts = partsOf(ctx.user, a);
        const want = from != null ? orderedParts(parts, budget, from, to ?? undefined) : Number.isInteger(args?.part) ? parts.filter((p) => p.part === args.part) : pickParts(parts, query, budget);
        if (from != null && !want.length) lines.push(`${a.name}: no parts from ${from}; this file has ${parts.length}.`);
        for (const p of want) {
          const n = ctx.cite(citationFor(a, p));
          lines.push(`[${n}] ${a.name} · ${p.label} — ${clip(p.text.trim(), 2400)}`);
          shown++;
        }
        if (want.length && (from != null || Number.isInteger(args?.part))) {
          const last = want[want.length - 1].part + 1;
          const left = parts.length - last;
          reads.push({ attachmentId: a.id, parts: want.map((p) => p.part + 1), total: parts.length, left });
          if (from != null) tails.push(`Parts ${want[0].part + 1} to ${last} of ${parts.length}; ${left} left.`);
        }
      }
      const summary = `Read ${shown} ${shown === 1 ? 'part' : 'parts'} of ${chosen.length === 1 ? chosen[0].name : `${chosen.length} attachments`}`;
      const one = reads.length === 1 ? reads[0] : null;
      return {
        content: lines.length ? `${outsideHead('an attached file')}\n${lines.join('\n')}${tails.length ? `\n${tails.join('\n')}` : ''}${lines.some(hasUnsure) ? `\n(${UNSURE_NOTE})` : ''}` : 'No parts matched.',
        summary,
        data: {
          summary: { en: summary, ar: `قراءة ${shown} من أجزاء ${chosen.length === 1 ? chosen[0].name : `${chosen.length} مرفقات`}` },
          outside: chosen.filter((a) => a.kind !== 'library' || a.meta?.source).map((a) => a.name),
          ...(one ? { parts: one.parts, total: one.total, left: one.left, attachmentId: one.attachmentId, ordered: from != null } : {}),
          ...(reads.length ? { reads } : {}),
        },
      };
    },
  });
}
