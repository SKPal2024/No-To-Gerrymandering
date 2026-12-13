import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import fs from 'node:fs';
const doc = await getDocument({ data: new Uint8Array(fs.readFileSync(process.argv[2])) }).promise;
for (let p = 1; p <= doc.numPages; p++) {
  const tc = await (await doc.getPage(p)).getTextContent();
  // group items into lines by y coordinate
  const rows = new Map();
  for (const it of tc.items) { const y = Math.round(it.transform[5]); (rows.get(y) ?? rows.set(y, []).get(y)).push([it.transform[4], it.str]); }
  for (const y of [...rows.keys()].sort((a, b) => b - a))
    console.log(rows.get(y).sort((a, b) => a[0] - b[0]).map(x => x[1]).filter(s => s.trim()).join(' | '));
}
