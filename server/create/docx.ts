// A Word document from Markdown: headings, paragraphs, bulleted and numbered lists, tables, quotes,
// code and links, on A4 pages. Arabic paragraphs run right to left. Built as Office Open XML (a zip
// of XML parts) with JSZip, so Word, Pages, LibreOffice and Google Docs open it as a normal document.
import JSZip from 'jszip';
import { isArabicText } from '../kb/text.ts';
import { isolateRuns } from './bidi.ts';
import { blocks, clean, runs, type Block, type Run } from './markdown.ts';

/** The complex-script font. Arial has no Arabic, so other programs were drawing a fallback (issue 219). */
const ARABIC_FONT = 'Geeza Pro';

export const esc = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TEXT_WIDTH = 9026; // A4 less 2.54 cm margins, in twentieths of a point
const SAFE_LINK = /^(https?:|mailto:)/i;

/**
 * label: the organisation's line saying the document was prepared with AI help (server/labels.ts). It goes in
 * the page footer and in a document property; without one the document has neither.
 * rtl: every paragraph and table runs right to left, even one that holds more Latin letters than Arabic (an
 * Arabic document that names models and systems); without it each paragraph goes by its own text.
 */
export async function makeDocx(markdown: string, o: { title: string; author?: string; label?: { text: string; lang: 'en' | 'ar' } | null; rtl?: boolean }): Promise<Buffer> {
  const links: string[] = [];
  const nums: { ordered: boolean }[] = [];
  const listNum = new Map<string, number>();
  const body: string[] = [];
  const list = blocks(markdown);
  for (const b of list) body.push(block(b, links, nums, listNum, !!o.rtl));
  if (!list.length || list[list.length - 1].t === 'table') body.push('<w:p/>');
  const label = o.label?.text.trim() ? o.label : null;

  const z = new JSZip();
  z.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${label ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>' : ''}</Types>`,
  );
  z.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>${label ? '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/>' : ''}</Relationships>`,
  );
  z.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${label ? '<Relationship Id="rIdFooter1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : ''}${links
      .map((u, i) => `<Relationship Id="rId${i + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${esc(u)}" TargetMode="External"/>`)
      .join('')}</Relationships>`,
  );
  z.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join('')}<w:sectPr>${label ? '<w:footerReference w:type="default" r:id="rIdFooter1"/>' : ''}${o.rtl ? '<w:bidi/>' : ''}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  );
  z.file('word/styles.xml', STYLES);
  z.file('word/numbering.xml', numbering(nums));
  const at = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  z.file(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(o.title)}</dc:title>${o.author ? `<dc:creator>${esc(o.author)}</dc:creator>` : ''}<dcterms:created xsi:type="dcterms:W3CDTF">${at}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${at}</dcterms:modified></cp:coreProperties>`,
  );
  if (label) {
    const rtl = label.lang === 'ar';
    z.file(
      'word/footer1.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="${W}" xmlns:r="${R}"><w:p><w:pPr>${rtl ? '<w:bidi/>' : ''}<w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:color w:val="595959"/><w:sz w:val="18"/><w:szCs w:val="18"/>${rtl ? '<w:rtl/>' : ''}</w:rPr><w:t xml:space="preserve">${esc(label.text)}</w:t></w:r></w:p></w:ftr>`,
    );
    z.file(
      'docProps/custom.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="${rtl ? 'المساعدة بالذكاء الاصطناعي' : 'AI assistance'}"><vt:lpwstr>${esc(label.text)}</vt:lpwstr></property></Properties>`,
    );
  }
  z.file('docProps/app.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Sullam</Application></Properties>`);
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function block(b: Block, links: string[], nums: { ordered: boolean }[], listNum: Map<string, number>, rtl = false): string {
  switch (b.t) {
    case 'h':
      return para(b.text, links, { style: `Heading${Math.min(4, b.level)}`, rtl });
    case 'p':
      return para(b.text, links, { rtl });
    case 'quote':
      return para(b.text, links, { style: 'Quote', rtl });
    case 'code':
      return para(b.text, links, { style: 'Code', raw: true });
    case 'hr':
      return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="A6A6A6"/></w:pBdr></w:pPr></w:p>';
    case 'li': {
      // One numbering per list and kind: bullets under a numbered item get their own, so the
      // numbered items around them keep counting.
      const key = `${b.list}:${b.ordered}`;
      let n = listNum.get(key);
      if (n == null) {
        nums.push({ ordered: b.ordered });
        n = nums.length;
        listNum.set(key, n);
      }
      return para(b.text, links, { style: 'ListParagraph', num: n, level: b.depth, rtl });
    }
    case 'table':
      return table(b.rows, links, rtl);
  }
}

function para(text: string, links: string[], o: { style?: string; num?: number; level?: number; raw?: boolean; bold?: boolean; rtl?: boolean }) {
  // Own letters decide a paragraph that stands alone. o.rtl is the whole document (an Arabic letter, the
  // privacy-record export): every paragraph follows it, including one that is mostly a Latin name.
  const own = isArabicText(text);
  const bidi = own || !!o.rtl;
  const props = [
    o.style ? `<w:pStyle w:val="${o.style}"/>` : '',
    o.num ? `<w:numPr><w:ilvl w:val="${o.level || 0}"/><w:numId w:val="${o.num}"/></w:numPr>` : '',
    bidi ? '<w:bidi/>' : '',
  ].join('');
  const rs: Run[] = o.raw ? [{ text }] : runs(text);
  // A code block stays as written. Inside an Arabic paragraph, a number in a run is isolated.
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${rs.map((r) => run(o.bold ? { ...r, b: true } : r, own, bidi && !o.raw, links)).join('')}</w:p>`;
}

function run(r: Run, paragraphArabic: boolean, isolate: boolean, links: string[]): string {
  const text = isolate ? isolateRuns(r.text) : r.text;
  // A run that is mostly Latin still reads right to left when the paragraph does and it holds Arabic
  // letters, so the recipient line of a letter is not laid out left to right (issue 802).
  const arabicLetter = /[\u0600-\u065F\u066A-\u06EF\u06FA-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(r.text);
  const rtlRun = paragraphArabic || isArabicText(r.text) || (isolate && arabicLetter);
  const props = [r.link ? '<w:rStyle w:val="Hyperlink"/>' : '', r.b ? '<w:b/><w:bCs/>' : '', r.i ? '<w:i/><w:iCs/>' : '', r.code ? '<w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Menlo"/><w:sz w:val="20"/>' : '', rtlRun && !r.code ? `<w:rtl/><w:rFonts w:cs="${ARABIC_FONT}" w:hint="cs"/>` : rtlRun ? '<w:rtl/>' : ''].join('');
  // A line break inside a paragraph (two spaces or a backslash at the end of a Markdown line, or a code line).
  const parts = text.split('\n');
  const inner = parts.map((t, i) => `${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(t)}</w:t>`).join('');
  const xml = `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${inner}</w:r>`;
  if (!r.link || !SAFE_LINK.test(r.link)) return xml;
  let i = links.indexOf(r.link);
  if (i < 0) i = links.push(r.link) - 1;
  return `<w:hyperlink r:id="rId${i + 3}">${xml}</w:hyperlink>`;
}

function table(rows: string[][], links: string[], forceRtl = false) {
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const rtl = forceRtl || isArabicText(rows.flat().join(' '));
  const width = Math.floor(TEXT_WIDTH / cols);
  const cell = (text: string, head: boolean) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="EDEDED"/>' : ''}</w:tcPr>${para(text, links, { style: 'TableText', bold: head, rtl: forceRtl })}</w:tc>`;
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/>${rtl ? '<w:bidiVisual/>' : ''}<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${Array.from({ length: cols }, () => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${rows
    .map((r, i) => `<w:tr>${i === 0 && rows.length > 1 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({ length: cols }, (_, c) => cell(r[c] ?? '', i === 0 && rows.length > 1)).join('')}</w:tr>`)
    .join('')}</w:tbl>`;
}

function numbering(nums: { ordered: boolean }[]) {
  const bullets = ['•', '◦', '▪', '•'];
  const lvl = (ordered: boolean) =>
    Array.from(
      { length: 4 },
      (_, l) =>
        `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? (l === 1 ? 'lowerLetter' : l === 2 ? 'lowerRoman' : 'decimal') : 'bullet'}"/><w:lvlText w:val="${ordered ? `%${l + 1}.` : bullets[l]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`,
    ).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvl(false)}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvl(true)}</w:abstractNum>${nums
    .map((n, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${n.ordered ? 1 : 0}"/>${n.ordered ? '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>' : ''}</w:num>`)
    .join('')}</w:numbering>`;
}

const heading = (id: string, name: string, size: number, before: number) =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="120"/><w:outlineLvl w:val="${Number(id.slice(-1)) - 1}"/></w:pPr><w:rPr><w:b/><w:bCs/><w:color w:val="1F2937"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Geeza Pro"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-GB" w:bidi="ar-AE"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${heading('Heading1', 'heading 1', 36, 360)}${heading('Heading2', 'heading 2', 28, 280)}${heading('Heading3', 'heading 3', 24, 240)}${heading('Heading4', 'heading 4', 22, 200)}<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="60"/><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="29"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BFBFBF"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:i/><w:iCs/><w:color w:val="404040"/></w:rPr></w:style><w:style w:type="paragraph" w:customStyle="1" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F4F4F4"/><w:spacing w:after="120" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Menlo"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style><w:style w:type="paragraph" w:customStyle="1" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/></w:pPr></w:style><w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:uiPriority w:val="99"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/></w:tblBorders></w:tblPr></w:style></w:styles>`;

/** The document's title: its first heading, else the file name. */
export const titleOf = (markdown: string, fallback: string) => {
  const h = blocks(markdown).find((b) => b.t === 'h');
  return (h && h.t === 'h' ? clean(h.text) : '') || fallback;
};
