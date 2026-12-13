// Runs the two-level delimitation off the main thread.
// Messages in:  { type: 'assembly', params } | { type: 'loksabha', params }
// Messages out: { type: 'progress', done, total, label } | { type: 'assembly', asm } | { type: 'loksabha', ls } | { type: 'error', message, stage }
import { loadUnits, generateAssembly, generateLokSabha } from './delimit.js';

let U = null, asm = null;
const ready = fetch('../data/units_graph.json').then((r) => r.json()).then((j) => { U = loadUnits(j); });

self.onmessage = async (e) => {
  const { type, params } = e.data;
  try {
    await ready;
    if (type === 'assembly') {
      let last = 0;
      asm = generateAssembly(U, params, (done, total, label) => { const now = Date.now(); if (now - last > 120) { last = now; self.postMessage({ type: 'progress', done, total, label }); } });
      self.postMessage({ type: 'assembly', asm: { ...asm, acOfUnit: Array.from(asm.acOfUnit) } });
    } else if (type === 'loksabha') {
      if (!asm) throw new Error('Generate the Assembly constituencies first.');
      const ls = generateLokSabha(U, asm, params, (done, total) => self.postMessage({ type: 'progress', done, total, label: 'Lok Sabha' }));
      self.postMessage({ type: 'loksabha', ls: { ...ls, pcOfAc: Array.from(ls.pcOfAc) } });
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message, stage: type });
  }
};
