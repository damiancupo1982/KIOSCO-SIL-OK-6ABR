export interface ReportDocument {
  title: string;
  header: string[];
  sections: string[][];
}

// PDF text uses WinAnsi. Escape the literal and use octal for high bytes
// so object offsets can be measured directly from the ASCII document.
const winAnsiOverrides: Record<string, number> = {
  '€': 128, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151,
};
function pdfString(text: string) {
  return Array.from(text, (character) => {
    const code = winAnsiOverrides[character] ?? character.charCodeAt(0);
    if (code === 40 || code === 41 || code === 92) return '\\' + character;
    if (code >= 32 && code < 127) return character;
    if (code >= 160 && code <= 255 || winAnsiOverrides[character]) return '\\' + code.toString(8).padStart(3, '0');
    return '?';
  }).join('');
}

function wrap(text: string, max = 100): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').flatMap((word) => {
    const parts: string[] = [];
    for (let index = 0; index < word.length; index += max) parts.push(word.slice(index, index + max));
    return parts;
  });
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && line.length + word.length + 1 > max) {
      lines.push(line);
      line = '';
    }
    line = line ? line + ' ' + word : word;
  }
  if (line) lines.push(line);
  return lines;
}

export function createSettlementPdf(report: ReportDocument, filename: string) {
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>',
  ];
  const pageIds: number[] = [];
  let page: string[] = [];
  let y = 807;
  function line(value: string, size = 9, bold = false) {
    page.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf 28 ${y} Td (${pdfString(value)}) Tj ET`);
    y -= size + 4;
  }
  function start() {
    y = 807;
    page = [];
    line(report.title, 15, true);
    report.header.flatMap((value) => wrap(value)).forEach((value) => line(value));
    line(`Página ${pageIds.length + 1}`);
    y -= 8;
  }
  function end() {
    const pageId = objects.length + 1;
    const body = page.join('\n');
    pageIds.push(pageId);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`);
    objects.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  }
  start();
  for (const section of report.sections) {
    const lines = section.flatMap((value) => wrap(value));
    if (y - lines.length * 13 < 32 && lines.length < 45) { end(); start(); }
    lines.forEach((value, index) => {
      if (y < 32) { end(); start(); }
      line(value, 9, index === 0);
    });
    y -= 7;
  }
  end();
  objects[1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`;
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new File([pdf], filename, { type: 'application/pdf' });
}
