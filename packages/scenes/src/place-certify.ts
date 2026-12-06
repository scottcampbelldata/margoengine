// Place certification, the same idea as a vehicle's (`tools/asset-gate.mjs --certify`): a place is certified by checks that
// ran, recorded on the place with a fingerprint of what they ran on, and a library or a run refuses a place without a current
// record. Fail closed: PASS, FAIL and NOT RUN are three results and only PASS certifies; a check that cannot run (no evidence,
// zero items checked) is NOT RUN, never a pass.
// The checks:
// - `contacts`: the contact audit (tools/shot/contact-audit.mjs) at every level-of-detail state of every era that builds
//   something, each state with at least one contact checked and none missed. The audit needs the models and a GPU-free
//   physics world, so it runs in the tool and its results come in as `evidence.contacts`.
// - `corridor`: the terrain corridor band under every rail route the place holds. The ground the band draws
//   (`evidence.drawnHeight`, e.g. `corridorHeightAt` of the stream) must meet the formation (top of rail less the ballast)
//   within a tolerance at the centreline and half way to the band's edge, at least every 10 m; a sea lane's water
//   (`evidence.waterDepth`) must hold the draught plus the under-keel clearance along the lane and across its width.
// - `headless`: the place dressed in every era, in two seasons, three weathers and the four named times, with every
//   number of the result finite and no throw; no GPU, no page.
// The fingerprint covers every field of the place but the record itself, so an edit after certifying voids it. It detects
// edits, not forgery: the evidence is only as honest as the tool that gathered it.
import { dressPlace, NAMED_TIMES, PLACE_KINDS, type DressedPlace, type Place, type PlaceCertification, type PlaceRailRoute, type PlaceRoute, type PlaceSeaRoute } from './place.js';

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Top of rail above the formation, metres: the ballast depth `layRail` lays (`@margoengine/terrain/route-lay`). */
export const BALLAST = 0.5;
/** The checks every place needs, and the ones a place's content adds. */
export const BASE_CHECKS = Object.freeze(['headless']);

/** Canonical text of a value: keys sorted, so the fingerprint does not depend on key order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object')
    return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
/** Two FNV-1a 32-bit passes over the canonical text (different offsets), 16 hex digits. */
export function placeFingerprint(place: Place): string {
  const { certification: _record, ...rest } = place as Place & { certification?: unknown };
  void _record;
  const text = canonical(rest);
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (c + i), 0x01000193) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/** The checks a place needs: `headless` always, `contacts` when any era builds something, `corridor` when it holds a route. */
export function requiredChecks(place: Place): string[] {
  const need = [...BASE_CHECKS];
  if (Object.values(place.eras).some((e) => e.built.length)) need.push('contacts');
  if (place.routes?.length) need.push('corridor');
  return need;
}

/**
 * The gate: throws unless the place carries a passing record, made on exactly this place, that holds every check it needs.
 * @throws RangeError naming what is missing and how to certify.
 */
export function assertCertified(place: Place): void {
  const how = 'certify it with node tools/place-certify.mjs <place folder> --certify';
  const c = place.certification;
  if (!c || typeof c !== 'object') throw new RangeError(`Place ${place.id} is not certified: it has no certification record; ${how}.`);
  if (c.result !== 'pass') throw new RangeError(`Place ${place.id} is not certified: its record says ${JSON.stringify(c.result)}, not "pass"; ${how}.`);
  if (typeof c.engine !== 'string' || !c.engine || typeof c.date !== 'string' || !Number.isFinite(Date.parse(c.date)) || !Array.isArray(c.checks))
    throw new RangeError(`Place ${place.id} is not certified: its record needs { result, engine, date, checks, fingerprint }; ${how}.`);
  const now = placeFingerprint(place);
  if (c.fingerprint !== now) throw new RangeError(`Place ${place.id} was changed after it was certified (fingerprint ${String(c.fingerprint)}, now ${now}); ${how} again.`);
  const missing = requiredChecks(place).filter((n) => !c.checks.includes(n));
  if (missing.length) throw new RangeError(`Place ${place.id} is not certified for ${missing.join(', ')}: the record lists ${c.checks.join(', ') || 'no checks'}; ${how}.`);
}

/** One contact audit result: the era and level-of-detail state it ran on, the contacts it checked and the ones that missed. */
export interface ContactEvidence { readonly era: string; readonly lod: number; readonly checked: number; readonly missed: number }
/** What the checks read. A check with its evidence missing is NOT RUN. */
export interface PlaceEvidence {
  readonly contacts?: readonly ContactEvidence[];
  /** The ground the terrain corridor band draws at world (x, z), metres (e.g. `corridorHeightAt` of the stream the film uses). */
  readonly drawnHeight?: (x: number, z: number) => number;
  /** The water depth at (x, z), metres below the surface (positive), 0 or less on land. */
  readonly waterDepth?: (x: number, z: number) => number;
  /** Metres the drawn ground may differ from the formation. Default 0.25. */
  readonly tolerance?: number;
  /** The engine commit the evidence was gathered on. */
  readonly engine: string;
  /** The ISO date; default now. */
  readonly date?: string;
}
export type CheckResult = 'pass' | 'fail' | 'not-run';
export interface PlaceCheck { readonly name: string; readonly result: CheckResult; readonly details: readonly string[] }
export interface PlaceCertReport {
  readonly id: string;
  readonly result: CheckResult;
  readonly checks: readonly PlaceCheck[];
  /** The place with its record, on PASS only. */
  readonly place?: Place;
}

const lodCount = (place: Place): number => place.lods ?? 1;

function contactsCheck(place: Place, evidence: PlaceEvidence): PlaceCheck {
  const name = 'contacts', details: string[] = [];
  const built = Object.entries(place.eras).filter(([, e]) => e.built.length);
  if (!built.length) return { name, result: 'pass', details: ['no era builds anything: nothing to audit'] };
  const list = evidence.contacts;
  if (!Array.isArray(list) || !list.length) return { name, result: 'not-run', details: ['no contact audit results were given'] };
  for (const e of list)
    if (!Object.hasOwn(place.eras, e.era) || !Number.isInteger(e.lod) || e.lod < 0 || e.lod >= lodCount(place))
      details.push(`the audit names era ${JSON.stringify(e.era)} level ${e.lod}, which the place does not have`);
  let fail = details.length > 0, notRun = false;
  for (const [era] of built)
    for (let lod = 0; lod < lodCount(place); lod++) {
      const hit = list.filter((e) => e.era === era && e.lod === lod);
      if (!hit.length) { notRun = true; details.push(`era ${era} level ${lod}: no audit result`); continue; }
      const checked = hit.reduce((n, e) => n + e.checked, 0), missed = hit.reduce((n, e) => n + e.missed, 0);
      if (!hit.every((e) => finite(e.checked) && finite(e.missed) && e.checked >= 0 && e.missed >= 0)) { fail = true; details.push(`era ${era} level ${lod}: the audit result is not a count`); continue; }
      if (missed > 0) { fail = true; details.push(`era ${era} level ${lod}: ${missed} of ${checked} contacts miss`); }
      else if (checked === 0) { notRun = true; details.push(`era ${era} level ${lod}: the audit checked no contact`); }
    }
  return { name, result: fail ? 'fail' : notRun ? 'not-run' : 'pass', details };
}

function railFindings(route: PlaceRailRoute, drawn: (x: number, z: number) => number, tol: number): string[] {
  const out: string[] = [], half = route.halfWidth ?? 6;
  if (!(half > 0)) return [`route ${route.id}: halfWidth ${half} is not above 0, so there is no band`];
  let samples = 0;
  const at = (x: number, y: number, z: number, where: string) => {
    samples++;
    const g = drawn(x, z), want = y - BALLAST;
    if (!finite(g)) out.push(`route ${route.id} ${where}: the drawn ground is not a number`);
    else if (Math.abs(g - want) > tol) out.push(`route ${route.id} ${where}: the band draws ${g.toFixed(2)} m where the formation is ${want.toFixed(2)} m`);
  };
  for (let i = 0; i < route.centreline.length - 1; i++) {
    const [x0, y0, z0] = route.centreline[i]!, [x1, y1, z1] = route.centreline[i + 1]!;
    const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(len / 10));
    const nx = len > 0 ? -(z1 - z0) / len : 0, nz = len > 0 ? (x1 - x0) / len : 0;
    for (let k = 0; k <= n; k++) {
      if (k === 0 && i > 0) continue;
      const t = k / n, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, z = z0 + (z1 - z0) * t, d = `at ${(len * t).toFixed(0)} m of leg ${i}`;
      at(x, y, z, d);
      for (const side of [-1, 1]) at(x + nx * half * 0.5 * side, y, z + nz * half * 0.5 * side, `${d}, ${side < 0 ? 'left' : 'right'} of it`);
    }
  }
  return samples ? out.slice(0, 8) : [`route ${route.id}: no sample`];
}
function seaFindings(route: PlaceSeaRoute, depth: (x: number, z: number) => number): string[] {
  const out: string[] = [], need = route.draught * (1 + (route.underKeel ?? 0.1));
  for (let i = 0; i < route.waypoints.length - 1; i++) {
    const [x0, z0] = route.waypoints[i]!, [x1, z1] = route.waypoints[i + 1]!;
    const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(len / 50));
    const nx = len > 0 ? -(z1 - z0) / len : 0, nz = len > 0 ? (x1 - x0) / len : 0;
    for (let k = 0; k <= n; k++) {
      if (k === 0 && i > 0) continue;
      const t = k / n, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
      for (const side of [-1, 0, 1]) {
        const d = depth(x + nx * route.width * 0.5 * side, z + nz * route.width * 0.5 * side);
        if (!finite(d) || d < need) out.push(`route ${route.id} at ${(len * t).toFixed(0)} m of leg ${i}${side ? (side < 0 ? ', left edge' : ', right edge') : ''}: depth ${finite(d) ? d.toFixed(1) : 'not a number'} m, needs ${need.toFixed(1)} m`);
      }
    }
  }
  return out.slice(0, 8);
}
function corridorCheck(place: Place, evidence: PlaceEvidence): PlaceCheck {
  const name = 'corridor', routes = place.routes ?? [];
  if (!routes.length) return { name, result: 'pass', details: ['the place holds no route'] };
  const details: string[] = [], tol = evidence.tolerance ?? 0.25;
  if (!(finite(tol) && tol > 0)) return { name, result: 'fail', details: ['tolerance is above 0 metres'] };
  let fail = false, notRun = false;
  for (const route of routes) {
    if (route.kind === 'rail') {
      if (!evidence.drawnHeight) { notRun = true; details.push(`route ${route.id}: no drawn-ground function was given`); continue; }
      const f = railFindings(route, evidence.drawnHeight, tol);
      if (f.length) { fail = true; details.push(...f); }
    } else {
      if (!evidence.waterDepth) { notRun = true; details.push(`route ${route.id}: no water-depth function was given`); continue; }
      const f = seaFindings(route, evidence.waterDepth);
      if (f.length) { fail = true; details.push(...f); }
    }
  }
  return { name, result: fail ? 'fail' : notRun ? 'not-run' : 'pass', details };
}

function nonFinite(v: unknown, path: string, out: string[]): void {
  if (out.length >= 8) return;
  if (typeof v === 'number') { if (!Number.isFinite(v)) out.push(`${path} is ${v}`); }
  else if (v instanceof Date) { if (!Number.isFinite(v.getTime())) out.push(`${path} is an invalid date`); }
  else if (Array.isArray(v) || ArrayBuffer.isView(v)) { let i = 0; for (const x of Array.from(v as ArrayLike<unknown>)) nonFinite(x, `${path}[${i++}]`, out); }
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (typeof x !== 'function') nonFinite(x, `${path}.${k}`, out);
}
function headlessCheck(place: Place): PlaceCheck {
  const name = 'headless', details: string[] = [];
  let runs = 0;
  for (const era of Object.keys(place.eras))
    for (const season of ['summer', 'winter'] as const)
      for (const weather of [0, 6, 10])
        for (const time of NAMED_TIMES) {
          if (details.length >= 8) break;
          try {
            const d: DressedPlace = dressPlace(place, { era, season, weather, time });
            runs++;
            nonFinite(d, `${era} ${season} force ${weather} ${time}`, details);
          } catch (e) {
            details.push(`${era} ${season} force ${weather} ${time}: ${(e as Error).message}`);
          }
        }
  if (details.length) return { name, result: 'fail', details };
  return runs ? { name, result: 'pass', details } : { name, result: 'not-run', details: ['no dressing ran'] };
}

/**
 * Runs the checks a place needs on `evidence` and, only when every one passes, returns the place with its certification record.
 * @throws TypeError for a non-place or evidence without an engine commit; checks that fail or cannot run are in the report, not thrown.
 * @example
 * const report = certifyPlace(place, { engine: 'abc1234', contacts: [{ era: '1903', lod: 0, checked: 12, missed: 0 }] });
 * report.result; // 'pass' | 'fail' | 'not-run'
 */
export function certifyPlace(place: Place, evidence: PlaceEvidence): PlaceCertReport {
  if (!place || typeof place !== 'object' || typeof place.id !== 'string' || !PLACE_KINDS.includes(place.kind)) throw new TypeError('certifyPlace needs a place (parsePlaceData).');
  if (!evidence || typeof evidence.engine !== 'string' || !evidence.engine) throw new TypeError('certifyPlace needs evidence.engine, the commit the evidence was gathered on.');
  const date = evidence.date ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(date))) throw new RangeError('evidence.date is an ISO date.');
  const need = requiredChecks(place);
  const run: Record<string, () => PlaceCheck> = { headless: () => headlessCheck(place), contacts: () => contactsCheck(place, evidence), corridor: () => corridorCheck(place, evidence) };
  const checks = need.map((n) => {
    try { return run[n]!(); } catch (e) { return { name: n, result: 'not-run' as const, details: [(e as Error).message] }; }
  });
  const result: CheckResult = checks.some((c) => c.result === 'fail') ? 'fail' : checks.some((c) => c.result === 'not-run') ? 'not-run' : 'pass';
  if (result !== 'pass') return Object.freeze({ id: place.id, result, checks });
  const { certification: _old, ...rest } = place as Place & { certification?: unknown };
  void _old;
  const record: PlaceCertification = Object.freeze({ result: 'pass', engine: evidence.engine, date, checks: Object.freeze(need), fingerprint: placeFingerprint(place) });
  return Object.freeze({ id: place.id, result, checks, place: Object.freeze({ ...rest, certification: record }) as Place });
}

/** The length of a route, metres (plan). */
export function routeLength(route: PlaceRoute): number {
  const pts: readonly (readonly number[])[] = route.kind === 'rail' ? route.centreline.map((p) => [p[0], p[2]]) : route.waypoints;
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i]![0]! - pts[i - 1]![0]!, pts[i]![1]! - pts[i - 1]![1]!);
  return s;
}
