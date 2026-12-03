import { isDeepStrictEqual } from 'node:util';
import { frameSourceDigest } from './capture-record.mjs';

/** The engine snapshot and environment supplied by the render runner. */
export function runOn(env = process.env) {
  return {
    ...(env.MARGO_BASELINE ? { baseline: env.MARGO_BASELINE } : {}),
    ...(env.MARGO_ENVIRONMENT ? { environment: JSON.parse(env.MARGO_ENVIRONMENT) } : {}),
  };
}

/** Read the fields authenticated by the capture, without restamping an older render at encode time. */
export function captureRun({ baseline, environment }) {
  return { ...(baseline ? { baseline } : {}), ...(environment ? { environment } : {}) };
}

export function renderSourceDigest(sources, record) {
  const run = captureRun(record);
  return frameSourceDigest(Object.keys(run).length ? { sources, run } : sources);
}

/** Require one baseline and render environment across the verified inputs to an edit. */
export function commonFootageRun(records, expected = process.env.MARGO_BASELINE) {
  if (!records.length) throw Error('An edit needs verified footage');
  const first = captureRun(records[0]);
  for (const record of records) {
    if (!isDeepStrictEqual(captureRun(record), first))
      throw Error('The edit combines footage from different render baselines or environments');
  }
  if (first.baseline && expected && !(first.baseline.startsWith(expected) || expected.startsWith(first.baseline)))
    throw Error('The verified footage was not rendered on the edit baseline ' + expected);
  return first;
}
