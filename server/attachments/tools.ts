// The agent's way back to attachments from earlier messages in the same conversation.
import { outsideHead } from '../agent/outside.ts';
import { hasUnsure, UNSURE_NOTE } from '../kb/figures.ts';
import { registerTool } from '../agent/tools.ts';
import type { DataClass } from '../config.ts';
import { citationFor, partsOf, pickParts } from './service.ts';
import { threadAttachments } from './store.ts';

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

export function registerAttachmentTools() {
  registerTool({
    name: 'read_attachment',
    title: { en: 'Read an attachment', ar: 'قراءة مرفق' },
    description:
      'Read files, web links or pasted text the person attached in this conversation. Give query to find the parts that matter, ' +
      'or id (att_… or the file name) to read one attachment, optionally with part (a number from an earlier result). Returns numbered parts; cite them as [n].',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for in the attachments, in plain words.' },
        id: { type: 'string', description: 'Optional attachment id (att_…) or file name.' },
        part: { type: 'integer', minimum: 0, description: 'Optional part number to read.' },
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
      const lines: string[] = [];
      let shown = 0;
      for (const a of chosen) {
        ctx.touchClass(a.classification as DataClass);
        const parts = partsOf(ctx.user, a);
        const want = Number.isInteger(args?.part) ? parts.filter((p) => p.part === args.part) : pickParts(parts, query, budget);
        for (const p of want) {
          const n = ctx.cite(citationFor(a, p));
          lines.push(`[${n}] ${a.name} · ${p.label} — ${clip(p.text.trim(), 2400)}`);
          shown++;
        }
      }
      const summary = `Read ${shown} ${shown === 1 ? 'part' : 'parts'} of ${chosen.length === 1 ? chosen[0].name : `${chosen.length} attachments`}`;
      return {
        content: lines.length ? `${outsideHead('an attached file')}\n${lines.join('\n')}${lines.some(hasUnsure) ? `\n(${UNSURE_NOTE})` : ''}` : 'No parts matched.',
        summary,
        data: { summary: { en: summary, ar: `قراءة ${shown} من أجزاء ${chosen.length === 1 ? chosen[0].name : `${chosen.length} مرفقات`}` }, outside: chosen.filter((a) => a.kind !== 'library' || a.meta?.source).map((a) => a.name) },
      };
    },
  });
}
