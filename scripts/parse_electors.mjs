// Parse AC-wise electors from the CEO West Bengal PDF text dump -> data/processed/electors_2026.csv
import fs from 'node:fs';
const text = fs.readFileSync('data/raw/electors/electors.txt', 'utf8').split('\n').join(' | ');
const re = /\b([1-8]) \| ([A-Z][A-Z0-9 .&-]+?) \| (\d{1,3}) \| ([^|]+?) \| (\d+) \| (\d+) \| (\d+) \| (\d+)/g;
const rows = new Map();
for (const m of text.matchAll(re)) {
  const [, , dist, ac, name, male, female, tg, total] = m;
  if (+male + +female + +tg !== +total) continue;          // sanity check
  rows.set(+ac, { ac: +ac, district: dist.trim(), name: name.trim(), total: +total });
}
const missing = []; for (let i = 1; i <= 294; i++) if (!rows.has(i)) missing.push(i);
console.log('parsed', rows.size, 'missing', missing);
fs.mkdirSync('data/processed', { recursive: true });
fs.writeFileSync('data/processed/electors_2026.csv', 'ac_no,district,ac_name,electors\n' +
  [...rows.values()].sort((a, b) => a.ac - b.ac).map(r => `${r.ac},${r.district},"${r.name}",${r.total}`).join('\n') + '\n');
console.log('sum', [...rows.values()].reduce((s, r) => s + r.total, 0));
