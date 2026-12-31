/**
 * A made-up scan, written here byte by byte: one page that is a picture, with
 * its words over it again as text nobody sees, as a scanner's own text
 * recognition leaves it. What the reader sees of "Order form" is two dark bars
 * in the picture; what can be searched and copied is the unseen text.
 */
export function scannedPage(words = 'Order form'): Buffer {
  const [width, height] = [150, 200];
  let picture = '';
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inked = y >= 40 && y < 44 && x >= 25 && x < 58 && x !== 41 && x !== 42;
      picture += inked ? '00' : 'fa';
    }
  }
  const stream = (dictionary: string, body: string) => `<<${dictionary} /Length ${body.length}>>\nstream\n${body}\nendstream`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> /XObject << /Im 6 0 R >> >> /Contents 4 0 R >>',
    // The picture fills the page; the words lie over their bars, in rendering mode 3: neither filled nor stroked.
    stream('', `q 600 0 0 800 0 0 cm /Im Do Q BT 3 Tr /F1 26 Tf 100 622 Td (${words}) Tj ET`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    stream(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode`, `${picture}>`),
  ];
  let out = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((body, n) => {
    offsets.push(out.length);
    out += `${n + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
