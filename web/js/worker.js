// Runs the ReCom engine off the main thread so the page stays responsive.
import { makeGraph, generatePlan, runChains } from './recom.js';
import { graphMetrics, matchToReference, ess, rhat, autocorr, mean } from './metrics.js';

const METRICS = ['regionSplits', 'cutEdges', 'cutBorderKm', 'maxDev', 'multiDistrictSeats', 'populationRetained'];

self.onmessage = (e) => {
  const { type, spec, params, ref, kRef, ensemble } = e.data;
  try {
    const graph = makeGraph(spec.nodes, spec.edges, { barrierMode: params.barrierMode });
    if (type === 'plan') {
      const plan = generatePlan(graph, params, (s, n) => self.postMessage({ type: 'progress', done: s, total: n }));
      self.postMessage({ type: 'plan', plan });
    } else if (type === 'ensemble') {
      const measure = (assign) => {
        const m = graphMetrics(graph, assign, params.k);
        return { regionSplits: m.regionSplits, cutEdges: m.cutEdges, cutBorderKm: m.cutBorderKm, maxDev: m.maxDev,
          multiDistrictSeats: m.multiDistrictSeats, populationRetained: matchToReference(graph, assign, params.k, ref, kRef).populationRetained };
      };
      const run = runChains(graph, params, { ...ensemble, measure, onProgress: (d, t) => self.postMessage({ type: 'progress', done: d, total: t }) });
      // diagnostics per metric
      const diagnostics = {};
      for (const k of METRICS) {
        const perChain = run.chains.map((c) => c.draws.map((d) => d.m[k]));
        if (!perChain.length) continue;
        diagnostics[k] = {
          mean: mean(perChain.flat()),
          ess: perChain.reduce((s, x) => s + ess(x), 0),
          rhat: rhat(perChain),
          lag1: mean(perChain.map((x) => autocorr(x, 1))),
        };
      }
      const steps = run.chains.reduce((s, c) => s + c.accepted + c.rejectedNoBalancedCut, 0);
      self.postMessage({ type: 'ensemble', run, diagnostics, accounting: {
        chainsAttempted: run.attemptedChains, chainsCompleted: run.chains.length,
        initFailures: run.failures.init, otherFailures: run.failures.other,
        stepsRun: steps, stepsRejected: run.chains.reduce((s, c) => s + c.rejectedNoBalancedCut, 0),
        samples: run.chains.reduce((s, c) => s + c.draws.length, 0),
      } });
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message, kind: err.kind || null });
  }
};
