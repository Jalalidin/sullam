// Figures that text recognition may have misread (issue 216), and what the model is told about them.
//
// A page can be 87% sure overall while every figure written in Arabic-Indic digits on it is wrong:
// Tesseract's Arabic model reads the words well and those digits badly, and a misread
// figure looks right. Its confidence in each word gives it away: on the pages measured, every misread
// figure scored 60 or less and every figure read right 90 or more. So a figure is marked unsure when its
// word scored under 80, or when it mixes Latin and Arabic-Indic digits (no real number does), and so is
// a short Latin word scored under 70 in an Arabic line (٣٠ read as "To"). A second, digits-only reading
// was tried and left out: it cannot read Arabic-Indic digits either, and it disagreed with figures read
// right ("615" as "15"), which would warn on clean pages.

const DIGIT = /[0-9\u0660-\u0669\u06F0-\u06F9]/;
const FIGURE_SURE = 80;
const LATIN_WORD_SURE = 70;
const BIDI_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export function figureDoubt(word: string, confidence: number, arabicLine: boolean): boolean {
  const w = word.replace(BIDI_MARKS, '').trim();
  if (!w) return false;
  if (DIGIT.test(w)) return confidence < FIGURE_SURE || (/[0-9]/.test(w) && /[\u0660-\u0669\u06F0-\u06F9]/.test(w));
  return arabicLine && /^[A-Za-z]{1,4}$/.test(w) && confidence < LATIN_WORD_SURE;
}

/** Tesseract's text with each doubtful figure marked, and the list of them. The text is unchanged when none is. */
export function markFigures(data: any): { text: string; unsure: UnsureFigure[] } {
  const text = String(data?.text || '');
  const unsure: UnsureFigure[] = [];
  const paragraphs: string[] = [];
  for (const b of data?.blocks || [])
    for (const p of b.paragraphs || []) {
      const lines: string[] = [];
      for (const l of p.lines || []) {
        const words: any[] = l.words || [];
        const plain = words.map((w) => String(w.text || '')).join(' ');
        const ar = (plain.match(/(?=\p{Script=Arabic})\p{L}/gu) || []).length;
        const lat = (plain.match(/\p{Script=Latin}/gu) || []).length;
        const doubtful = new Set<number>();
        words.forEach((w, i) => figureDoubt(String(w.text || ''), Number(w.confidence) || 0, ar > lat) && doubtful.add(i));
        const line = words.map((w, i) => (doubtful.has(i) ? `[unsure: ${String(w.text).replace(BIDI_MARKS, '').trim()}]` : String(w.text || ''))).join(' ');
        for (const i of doubtful) unsure.push({ text: String(words[i].text).replace(BIDI_MARKS, '').trim(), line: line.replace(BIDI_MARKS, '').trim().slice(0, 160), confidence: Math.round(Number(words[i].confidence) || 0) });
        lines.push(line);
      }
      paragraphs.push(lines.join('\n'));
    }
  return unsure.length ? { text: paragraphs.join('\n\n'), unsure } : { text, unsure };
}


/** A figure in recognised text that may be wrong, and the line it is on (with the mark). */
export interface UnsureFigure {
  text: string;
  line: string;
  confidence: number;
}

/** What the model is told wherever recognised text with a marked figure reaches it. */
export const UNSURE_NOTE = 'A figure shown as [unsure: …] was read by a machine from a scan and may be wrong (scans often misread Arabic-Indic digits): say it is unsure when you use it, and never give it as certain.';
export const hasUnsure = (s: string) => s.includes('[unsure: ');
