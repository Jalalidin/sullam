// create_file: the agent makes a file in the conversation (Word, Excel, Markdown, CSV, JSON, a web
// page, a drawing, other plain text). It changes nothing outside the conversation, like an answer
// does, so it runs without asking; the file appears as a card under the answer, where the person
// opens it, saves it anywhere, or asks for it to be put in a shared folder (save_file, approved).
import path from 'node:path';
import { registerTool } from '../agent/tools.ts';
import { AttachError, addMade } from '../attachments/service.ts';
import { attachToThread } from '../attachments/store.ts';
import { MakeError, makeFile } from './make.ts';

const KIND: Record<string, [string, string]> = {
  '.docx': ['Word document', 'مستند Word'],
  '.xlsx': ['Excel workbook', 'مصنف Excel'],
  '.md': ['Markdown file', 'ملف Markdown'],
  '.csv': ['CSV file', 'ملف CSV'],
  '.json': ['JSON file', 'ملف JSON'],
  '.html': ['web page', 'صفحة ويب'],
  '.svg': ['drawing', 'رسم'],
};
const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function registerCreateTools() {
  registerTool({
    name: 'create_file',
    title: { en: 'Make a file', ar: 'إنشاء ملف' },
    description:
      'Make a file the person can open and save; the extension in name sets its kind: .docx, .xlsx, .md, .txt, .csv, .json, .html, .svg or other plain text. ' +
      '.docx: content in Markdown, which becomes a formatted document (Arabic right to left). ' +
      '.xlsx: sheets, or CSV or Markdown tables in content; numbers, amounts with a currency (AED 1,250.50, 45,000 درهم), Arabic-Indic digits, percentages and dates (2026-12-15, or 15/12/2026 read day first) become real values shown as written, and a cell starting with = is a formula. ' +
      '.html opens in a locked preview with no internet: keep styles and scripts inline. ' +
      'The file shows under your answer: say in a sentence what it holds instead of repeating it. To change it, make it again with the same name; to put it in a shared folder, use save_file after.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'With its extension, e.g. "Trip plan.docx".' },
        content: { type: 'string', description: 'The text of the file.' },
        sheets: {
          type: 'array',
          description: 'For .xlsx or .csv. The first row holds the column names; a title goes in the name, not in a row above.',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, rows: { type: 'array', items: { type: 'array', items: {} } } },
            required: ['rows'],
          },
        },
      },
      required: ['name'],
    },
    risk: 'own',
    source: 'core',
    preview: (a) => `Make ${String(a?.name || 'a file')}`,
    handler: async (args, ctx) => {
      let made;
      try {
        made = await makeFile(args, ctx.user.name);
      } catch (e) {
        if (!(e instanceof MakeError)) throw e;
        return { content: e.message, isError: true, summary: e.message.slice(0, 160), data: { summary: { en: e.message.slice(0, 160), ar: 'تعذّر إنشاء الملف' } } };
      }
      let a;
      try {
        a = await addMade(ctx.user, made, ctx.jobId ?? null);
      } catch (e) {
        if (!(e instanceof AttachError)) throw e;
        return { content: e.message, isError: true, summary: e.message, data: { summary: { en: e.message, ar: 'تعذّر إنشاء الملف' } } };
      }
      if (ctx.threadId) attachToThread(a.id, ctx.threadId);
      const ext = path.extname(a.name).toLowerCase();
      const [en, ar] = KIND[ext] || ['file', 'ملف'];
      // A total that quietly left a cell out is wrong, so the model hears of it before the person opens the file.
      const notes = made.notes || [];
      const check = notes.length
        ? ` Check before you answer: ${notes.slice(0, 6).join('; ')}${notes.length > 6 ? `; and ${notes.length - 6} more` : ''}. Write such a cell as a plain number (45000), or as an amount written the usual way (AED 45,000), and make the file again with the same name.`
        : '';
      return {
        content: `Made ${a.name} (${en}, ${made.about}, ${sizeText(a.size)}), id ${a.id}. It is shown to the person under your answer, with Open and Save.${check}`,
        summary: `Made ${a.name}`,
        data: { summary: { en: `Made ${a.name} (${made.about})`, ar: `أنشأ ${a.name} (${ar})` }, attachmentId: a.id },
      };
    },
  });
}
