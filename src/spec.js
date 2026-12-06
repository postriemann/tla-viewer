// Combines a module, its model config and TLC's output into what the viewer shows.

import { analyze } from './tla.js';
import { parseCfg } from './cfg.js';
import { parseTlcOutput } from './tlc.js';

export function buildSpec({ id, source, cfgSource = null, outputSource = null, files = {} }) {
  const cfg = cfgSource ? parseCfg(cfgSource) : null;
  const tlc = outputSource ? parseTlcOutput(outputSource) : null;
  const model = analyze(source, cfg);
  const properties = model.properties.map(p => ({ ...p, ...propertyStatus(p, tlc) }));
  return {
    id, files, ...model, properties, cfg,
    result: tlc ? summarize(tlc, properties) : null,
    trace: tlc?.trace ?? [],
    source, cfgSource,
  };
}

// Just enough for the list of specs.
export function summarizeSpec(spec) {
  return {
    id: spec.id, module: spec.module, files: spec.files,
    summary: spec.doc.split('\n\n')[0] || '',
    counts: { variables: spec.variables.length, actions: spec.actions.length, properties: spec.properties.length },
    result: spec.result ? { status: spec.result.status, headline: spec.result.headline } : null,
  };
}

function propertyStatus(p, tlc) {
  if (!tlc) return { status: 'unchecked', note: 'No TLC output found for this spec.' };
  const err = tlc.error;
  const states = tlc.distinct != null ? `${tlc.distinct.toLocaleString('en-US')} distinct states` : 'every state';
  if (err && err.name === p.name) return { status: 'violated', note: `Violated after ${Math.max(0, tlc.trace.length - 1)} steps.` };
  if (err && err.kind === 'temporal' && p.kind === 'property') return { status: 'violated', note: 'TLC reported a temporal property violation.' };
  if (tlc.completed) return { status: 'holds', note: `Holds in all ${states}.` };
  if (err && p.kind === 'invariant') return { status: 'held', note: `Held in all ${states} TLC reached before it stopped.` };
  if (err) return { status: 'unchecked', note: 'Not checked. TLC stopped at the first error, before checking temporal properties.' };
  return { status: 'unchecked', note: 'TLC did not finish.' };
}

function summarize(tlc, properties) {
  const steps = Math.max(0, tlc.trace.length - 1);
  const stats = { generated: tlc.generated, distinct: tlc.distinct, queue: tlc.queue, depth: tlc.depth, duration: tlc.duration, version: tlc.version, started: tlc.started, workers: tlc.workers };
  const err = tlc.error;
  if (tlc.completed) return { status: 'ok', headline: 'TLC found no errors.', stats };
  if (!err) return { status: 'unknown', headline: 'TLC did not finish.', stats };
  const headline = {
    invariant: `${err.name} is violated.`,
    action: `${err.name} is violated.`,
    temporal: 'A temporal property is violated.',
    deadlock: 'TLC reached a deadlock.',
    other: err.message,
  }[err.kind];
  const detail = tlc.trace.length ? `TLC found a ${steps}-step behavior that shows it.` : '';
  return { status: 'error', headline, detail, error: err, steps, stats, checked: properties.length };
}
