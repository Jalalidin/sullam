// A small PDF made by hand for the reading checks (ocr-check, arabic-reading-check): each page may paint one
// full-page greyscale image and some lines of real text in Helvetica.
import zlib from 'node:zlib';

const sharp = (await import('sharp')).default;

export type PdfPage = { image?: Buffer; text?: string[] };

/** A small PDF made by hand: each page may paint one full-page greyscale image and some lines of real text. */
export async function pdf(pages: PdfPage[]): Promise<Buffer> {
  const objs: Buffer[] = [];
  const add = (b: Buffer | string) => (objs.push(Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1')), objs.length);
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids: number[] = [];
  for (const p of pages) {
    let xobj = '';
    let draw = '';
    if (p.image) {
      const { data, info } = await sharp(p.image).grayscale().raw().toBuffer({ resolveWithObject: true });
      const z = zlib.deflateSync(data);
      const head = Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${z.length} >>\nstream\n`, 'latin1');
      const im = add(Buffer.concat([head, z, Buffer.from('\nendstream', 'latin1')]));
      xobj = `/XObject << /Im1 ${im} 0 R >>`;
      draw = 'q 595 0 0 842 0 0 cm /Im1 Do Q\n';
    }
    const lines = (p.text || []).map((l, i) => `BT /F1 10 Tf 40 ${p.image ? 20 + i * 12 : 780 - i * 14} Td (${l.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n');
    const content = draw + lines;
    const c = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> ${xobj} >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesObj} 0 R >>`, 'latin1');
  objs[pagesObj - 1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map((n) => `${n} 0 R`).join(' ')}] /Count ${kids.length} >>`, 'latin1');
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const offsets: number[] = [];
  let at = parts[0].length;
  objs.forEach((o, i) => {
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), o, Buffer.from('\nendobj\n', 'latin1')]);
    offsets.push(at);
    at += b.length;
    parts.push(b);
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(xref, 'latin1')]);
}
