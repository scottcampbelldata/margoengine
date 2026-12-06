// Test fixtures: a made-up place with a real certification record, made by certifyPlace on stand-in evidence (every state
// audited with 3 contacts and no miss, the drawn ground meeting the formation, deep water). Not a way round the gate: the
// gate checks the record against the place, so a place edited after this is refused.
import { certifyPlace, parsePlaceData, placeFile } from '../dist/place-route.js';

/** @param {object} data a margo-place file without `certification`; @param {object} [evidence] overrides of the stand-in evidence */
export function certified(data, evidence = {}) {
  const place = parsePlaceData({ format: 'margo-place', version: 1, ...data });
  const contacts = [];
  for (const [era, e] of Object.entries(place.eras)) if (e.built.length) for (let lod = 0; lod < (place.lods ?? 1); lod++) contacts.push({ era, lod, checked: 3, missed: 0 });
  const drawnHeight = (x, z) => {
    const r = (place.routes ?? []).find((q) => q.kind === 'rail');
    if (!r) return 0;
    let best = Infinity, y = 0;
    for (const p of r.centreline) { const d = Math.hypot(p[0] - x, p[2] - z); if (d < best) { best = d; y = p[1]; } }
    return y - 0.5;
  };
  const report = certifyPlace(place, { engine: 'fixture0', contacts, drawnHeight, waterDepth: () => 50, ...evidence });
  if (report.result !== 'pass') throw new Error(`fixture ${data.id} did not certify: ${JSON.stringify(report.checks)}`);
  return placeFile(report.place);
}
