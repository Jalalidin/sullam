// File kinds Sullam can read, with the icon and words used for them everywhere (Library, chat
// attachments, sources). The server's list is in server/kb/ingest.ts; keep the two in step.

export const EXT_KIND: Record<string, string> = {
  '.md': 'md', '.markdown': 'md', '.txt': 'txt', '.log': 'txt', '.yaml': 'txt', '.yml': 'txt', '.xml': 'txt',
  '.pdf': 'pdf', '.docx': 'docx', '.odt': 'odt', '.rtf': 'rtf', '.html': 'html', '.htm': 'html', '.eml': 'eml', '.json': 'json',
  '.pptx': 'pptx', '.csv': 'csv', '.tsv': 'csv', '.xlsx': 'xlsx', '.xlsm': 'xlsx', '.vtt': 'vtt', '.srt': 'vtt',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.gif': 'image',
  '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.aac': 'audio', '.ogg': 'audio', '.oga': 'audio', '.opus': 'audio', '.flac': 'audio', '.wma': 'audio', '.amr': 'audio',
  '.mp4': 'video', '.m4v': 'video', '.mov': 'video', '.webm': 'video', '.mkv': 'video', '.avi': 'video', '.wmv': 'video', '.3gp': 'video',
};
/** Kinds read as moments in time (transcripts and recordings). */
export const TIMED = new Set(['vtt', 'audio', 'video']);
export const ACCEPT = Object.keys(EXT_KIND).join(',');
export const extOf = (name: string) => (name.match(/\.[a-z0-9]+$/i)?.[0] || '').toLowerCase();
export const kindOfName = (name: string) => EXT_KIND[extOf(name)];

export const KIND_ICON: Record<string, string> = {
  md: 'file-text',
  txt: 'file-text',
  docx: 'file-type',
  odt: 'file-type',
  rtf: 'file-type',
  pdf: 'file-text',
  html: 'globe',
  svg: 'pencil-ruler',
  eml: 'mail',
  json: 'file-json',
  pptx: 'presentation',
  csv: 'file-spreadsheet',
  xlsx: 'file-spreadsheet',
  vtt: 'captions',
  image: 'image',
  audio: 'audio-lines',
  video: 'video',
  link: 'link',
  text: 'clipboard-type',
  library: 'library-big',
  error: 'file-x',
};

export const KIND_TEXT: Record<string, { en: string; ar: string }> = {
  md: { en: 'Document', ar: 'مستند' },
  txt: { en: 'Text', ar: 'نص' },
  docx: { en: 'Word document', ar: 'مستند Word' },
  odt: { en: 'OpenDocument text', ar: 'مستند OpenDocument' },
  rtf: { en: 'Rich text', ar: 'نص منسّق' },
  pdf: { en: 'PDF', ar: 'PDF' },
  html: { en: 'Web page', ar: 'صفحة ويب' },
  svg: { en: 'Drawing', ar: 'رسم' },
  eml: { en: 'Email', ar: 'رسالة بريد' },
  json: { en: 'JSON data', ar: 'بيانات JSON' },
  pptx: { en: 'Slide deck', ar: 'عرض شرائح' },
  csv: { en: 'Dataset', ar: 'جدول بيانات' },
  xlsx: { en: 'Spreadsheet', ar: 'جدول Excel' },
  vtt: { en: 'Meeting transcript', ar: 'نص اجتماع' },
  image: { en: 'Image', ar: 'صورة' },
  audio: { en: 'Recording', ar: 'تسجيل صوتي' },
  video: { en: 'Video recording', ar: 'تسجيل فيديو' },
  link: { en: 'Link', ar: 'رابط' },
  text: { en: 'Pasted text', ar: 'نص ملصق' },
  library: { en: 'From the Library', ar: 'من المكتبة' },
};

/** Colour family of a kind's tile, so a PDF, a spreadsheet and a deck are told apart at a glance (always with words too). */
export const KIND_TONE: Record<string, string> = {
  pdf: 'danger', docx: 'info', odt: 'info', rtf: 'info', md: 'info', eml: 'info',
  csv: 'ok', xlsx: 'ok', pptx: 'attention', html: 'accent', svg: 'accent', link: 'accent', library: 'accent', vtt: 'info', audio: 'info', video: 'info', error: 'danger',
};

export function fileSize(n: number | null | undefined, lang: string) {
  if (!n) return '';
  const kb = n / 1024;
  const v = kb < 1024 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`;
  return lang === 'ar' ? v.replace('KB', 'ك.ب').replace('MB', 'م.ب') : v;
}

export const LIMITS = { fileMb: 25, linkMb: 15, perMessage: 10, pasteChars: 200_000, longPaste: 4000 };

const OLD_OFFICE: Record<string, string> = { '.doc': '.docx', '.xls': '.xlsx', '.ppt': '.pptx', '.pps': '.pptx' };

/** Why a file cannot be read, saying what to do instead (mirrors unsupportedReason on the server). */
export function whyNot(name: string): { en: string; ar: string } | null {
  const ext = extOf(name);
  if (EXT_KIND[ext]) return null;
  if (OLD_OFFICE[ext]) return { en: `Older Office format. Save it as ${OLD_OFFICE[ext]} and add it again.`, ar: `صيغة Office قديمة. احفظه بصيغة ${OLD_OFFICE[ext]} ثم أضفه مجددًا.` };
  if (ext === '.msg') return { en: 'Outlook .msg cannot be read yet. Drag the email out as .eml, or save it as PDF.', ar: 'لا يمكن قراءة ‎.msg بعد. اسحب الرسالة بصيغة ‎.eml أو احفظها PDF.' };
  if (ext === '.heic' || ext === '.heif') return { en: 'HEIC photos are not supported yet. Share the photo as JPEG.', ar: 'صور HEIC غير مدعومة بعد. شارك الصورة بصيغة JPEG.' };
  if (/^\.(zip|rar|7z|tar|gz)$/.test(ext)) return { en: 'Archives are not opened. Unzip it and add the files you need.', ar: 'لا تُفتح الملفات المضغوطة. فكّ الضغط وأضف الملفات التي تحتاجها.' };
  if (ext === '.svg') return { en: 'SVG drawings can carry scripts. Export a PNG instead.', ar: 'قد تحمل رسومات SVG نصوصًا برمجية. صدّرها بصيغة PNG.' };
  return { en: `This file type (${ext || 'no extension'}) is not supported.`, ar: `نوع الملف (${ext || 'بلا امتداد'}) غير مدعوم.` };
}

export const FORMATS_TEXT = {
  en: 'PDF (scans too), Word, Excel, PowerPoint, OpenDocument, RTF, email (.eml), web pages, Markdown, text, CSV, JSON, transcripts (.vtt, .srt), images and recordings (audio and video)',
  ar: 'PDF (والمسح الضوئي) وWord وExcel وPowerPoint وOpenDocument وRTF والبريد (‎.eml) وصفحات الويب وMarkdown والنصوص وCSV وJSON ونصوص الاجتماعات (‎.vtt و‎.srt) والصور والتسجيلات الصوتية والمرئية',
};
