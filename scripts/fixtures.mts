// Small Office files built in memory for tests: an Excel workbook and a PowerPoint deck with
// speaker notes, plus OpenDocument text. Only the parts Sullam reads are included.
import JSZip from 'jszip';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const col = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** Cells that are numbers stay numbers; Date cells become serial numbers with a date style. */
export async function buildXlsx(sheets: { name: string; rows: (string | number | Date | null)[][] }[]) {
  const z = new JSZip();
  const shared: string[] = [];
  const si = (s: string) => {
    let i = shared.indexOf(s);
    if (i < 0) i = shared.push(s) - 1;
    return i;
  };
  z.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  z.file('xl/workbook.xml', `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  z.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0"?><Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`);
  z.file('xl/styles.xml', '<?xml version="1.0"?><styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>');
  sheets.forEach((s, i) => {
    const rows = s.rows
      .map((r, ri) => {
        const cells = r
          .map((v, ci) => {
            const ref = `${col(ci)}${ri + 1}`;
            if (v == null || v === '') return '';
            if (v instanceof Date) return `<c r="${ref}" s="1"><v>${v.getTime() / 86400000 + 25569}</v></c>`;
            if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
            return `<c r="${ref}" t="s"><v>${si(v)}</v></c>`;
          })
          .join('');
        return `<row r="${ri + 1}">${cells}</row>`;
      })
      .join('');
    z.file(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0"?><worksheet><sheetData>${rows}</sheetData></worksheet>`);
  });
  z.file('xl/sharedStrings.xml', `<?xml version="1.0"?><sst>${shared.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`);
  return z.generateAsync({ type: 'nodebuffer' });
}

/**
 * A cell as Excel and other writers store it: a value, a number format written into styles.xml the way every
 * XML writer must (a quote as &quot;), a formula with or without the value it last worked out (openpyxl and
 * pandas save none), and Excel's shared formulas (the first cell holds the text, the rest point at it).
 */
export type BookCell = string | number | null | { v?: string | number | null; fmt?: string; f?: string; shared?: { si: number; ref?: string }; str?: boolean };
export interface BookSheet {
  name: string;
  rows: BookCell[][];
  state?: 'hidden' | 'veryHidden';
  /** Merged ranges such as "B1:C1". */
  merges?: string[];
  /** Write the rows from this Excel row number on (a title block can sit lower down). */
  from?: number;
}

export async function buildWorkbook(sheets: BookSheet[]) {
  const z = new JSZip();
  const shared: string[] = [];
  const si = (s: string) => {
    let i = shared.indexOf(s);
    if (i < 0) i = shared.push(s) - 1;
    return i;
  };
  // Built-in format ids are written as numbers; anything else gets a custom id from 164 up, as Excel does.
  const fmts: string[] = [];
  const style = (fmt?: string) => {
    if (!fmt) return 0;
    let i = fmts.indexOf(fmt);
    if (i < 0) i = fmts.push(fmt) - 1;
    return i + 1;
  };
  // A whole package, as a spreadsheet program expects to open it, not only the parts Sullam reads.
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  z.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${CT}.sharedStrings+xml"/></Types>`,
  );
  z.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  z.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ''} r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
  );
  z.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId${sheets.length + 2}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
  );
  sheets.forEach((s, i) => {
    const at = s.from ?? 1;
    const parts: string[] = [];
    s.rows.forEach((r, ri) => {
      const cells = r
        .map((c, ci) => {
          const ref = `${col(ci)}${ri + at}`;
          if (c == null || c === '') return '';
          const cell = typeof c === 'object' ? c : { v: c };
          const st = style(cell.fmt);
          const sAttr = st ? ` s="${st}"` : '';
          const f = cell.shared
            ? `<f t="shared" si="${cell.shared.si}"${cell.shared.ref ? ` ref="${cell.shared.ref}"` : ''}${cell.f ? `>${esc(cell.f)}</f>` : '/>'}`
            : cell.f
              ? `<f>${esc(cell.f)}</f>`
              : '';
          const v = cell.v;
          // A formula with no value: openpyxl writes an empty <v/>; other writers leave it out.
          if (v === '' && f) return `<c r="${ref}"${sAttr}>${f}<v></v></c>`;
          if (v == null || v === '') return f ? `<c r="${ref}"${sAttr}>${f}</c>` : '';
          if (typeof v === 'number') return `<c r="${ref}"${sAttr}>${f}<v>${v}</v></c>`;
          if (cell.str || f) return `<c r="${ref}"${sAttr} t="str">${f}<v>${esc(v)}</v></c>`;
          return `<c r="${ref}"${sAttr} t="s"><v>${si(v)}</v></c>`;
        })
        .join('');
      parts.push(`<row r="${ri + at}">${cells}</row>`);
    });
    const merges = s.merges?.length ? `<mergeCells count="${s.merges.length}">${s.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
    z.file(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}" xmlns:r="${REL}"><sheetData>${parts.join('')}</sheetData>${merges}</worksheet>`);
  });
  const custom = fmts.map((f, i) => (/^\d+$/.test(f) ? '' : `<numFmt numFmtId="${164 + i}" formatCode="${esc(f)}"/>`)).join('');
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>', ...fmts.map((f, i) => `<xf numFmtId="${/^\d+$/.test(f) ? f : 164 + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`)].join('');
  z.file(
    'xl/styles.xml',
    `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="${NS}">${custom ? `<numFmts count="${fmts.filter((f) => !/^\d+$/.test(f)).length}">${custom}</numFmts>` : ''}<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${fmts.length + 1}">${xfs}</cellXfs></styleSheet>`,
  );
  z.file('xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="${NS}" count="${shared.length}" uniqueCount="${shared.length}">${shared.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`);
  return z.generateAsync({ type: 'nodebuffer' });
}

export async function buildPptx(slides: { title: string; bullets: string[]; notes?: string }[]) {
  const z = new JSZip();
  const para = (t: string) => `<a:p><a:r><a:t>${esc(t)}</a:t></a:r></a:p>`;
  z.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  z.file('ppt/presentation.xml', `<?xml version="1.0"?><p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('')}</p:sldIdLst></p:presentation>`);
  z.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0"?><Relationships>${slides.map((_, i) => `<Relationship Id="rId${i + 1}" Type="slide" Target="slides/slide${i + 1}.xml"/>`).join('')}</Relationships>`);
  slides.forEach((s, i) => {
    z.file(
      `ppt/slides/slide${i + 1}.xml`,
      `<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>` +
        `<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody>${para(s.title)}</p:txBody></p:sp>` +
        `<p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:txBody>${s.bullets.map(para).join('')}</p:txBody></p:sp>` +
        `<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody>${para(String(i + 1))}</p:txBody></p:sp>` +
        `</p:spTree></p:cSld></p:sld>`,
    );
    if (s.notes) {
      z.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, `<?xml version="1.0"?><Relationships><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${i + 1}.xml"/></Relationships>`);
      z.file(
        `ppt/notesSlides/notesSlide${i + 1}.xml`,
        `<?xml version="1.0"?><p:notes xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr></p:sp>` +
          `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody>${para(s.notes)}</p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
      );
    }
  });
  return z.generateAsync({ type: 'nodebuffer' });
}

export async function buildOdt(blocks: { h?: string; p?: string }[]) {
  const z = new JSZip();
  z.file('mimetype', 'application/vnd.oasis.opendocument.text');
  const body = blocks.map((b) => (b.h ? `<text:h text:outline-level="2">${esc(b.h)}</text:h>` : `<text:p>${esc(b.p || '')}</text:p>`)).join('');
  z.file('content.xml', `<?xml version="1.0"?><office:document-content xmlns:office="o" xmlns:text="t"><office:body><office:text>${body}</office:text></office:body></office:document-content>`);
  return z.generateAsync({ type: 'nodebuffer' });
}

/**
 * A zip built by hand, part by part and streaming, so a test never holds what a large part expands to. A
 * part's body is text or bytes, or `[chunk, times]` for a chunk repeated that many times. With `lie`, the
 * headers claim the part is 1 KB, as zip bombs do.
 */
export async function buildZip(parts: { name: string; body: (string | Buffer | [string | Buffer, number])[]; lie?: boolean }[]) {
  const zlib = await import('node:zlib');
  const out: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const p of parts) {
    const packed: Buffer[] = [];
    const def = zlib.createDeflateRaw({ level: 9 });
    def.on('data', (d: Buffer) => packed.push(d));
    const done = new Promise((r) => def.on('end', r));
    let crc = 0;
    let size = 0;
    const write = async (chunk: Buffer) => {
      crc = zlib.crc32(chunk, crc);
      size += chunk.length;
      if (!def.write(chunk)) await new Promise((r) => def.once('drain', r));
    };
    for (const piece of p.body) {
      const [one, times] = Array.isArray(piece) ? [Buffer.from(piece[0]), piece[1]] : [Buffer.from(piece), 1];
      // A small piece repeated is written in blocks of about 1 MB, not one call per piece.
      const per = Math.max(1, Math.min(times, Math.floor((1024 * 1024) / Math.max(1, one.length))));
      const block = per > 1 ? Buffer.concat(Array(per).fill(one)) : one;
      for (let i = 0; i < Math.floor(times / per); i++) await write(block);
      if (times % per) await write(Buffer.concat(Array(times % per).fill(one)));
    }
    def.end();
    await done;
    const data = Buffer.concat(packed);
    const name = Buffer.from(p.name);
    const said = p.lie ? 1024 : size;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(said, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc >>> 0, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(said, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    out.push(local, name, data);
    central.push(entry, name);
    offset += local.length + name.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...out, dir, end]);
}

/**
 * A Word file whose document part is `mb` megabytes of zeros: a few hundred KB on disk. With `lie`,
 * the zip headers claim the part is 1 KB, as real zip bombs do.
 */
export const buildZipBomb = (mb: number, lie = false) => buildZip([{ name: 'word/document.xml', body: [[Buffer.alloc(1024 * 1024), mb]], lie }]);
