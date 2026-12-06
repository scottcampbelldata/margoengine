// One sourced spec value, as the library's physical spec files write them (`margo-rail-spec`, `margo-ship-spec`):
// `{ value, unit, kind, source }`. Both readers check every value here, so a rail vehicle and a ship are held to one rule
// (AGENTS.md, "Every mandatory gate fails closed"): no kind, an unknown source, an assumption without its reasoning or a
// value `from` several sources without its working refuses the value by name; nothing is ever defaulted.

/** Where a value comes from, in order of preference: a published figure, the asset's own geometry, a cited typical value, a reasoned assumption. */
export type SpecKind = 'measured' | 'geometry' | 'typical' | 'assumed';
export const SPEC_KINDS: readonly SpecKind[] = Object.freeze(['measured', 'geometry', 'typical', 'assumed']);

/** One value of a spec file (the shape of `RailSpecValue` and `ShipSpecValue`). */
export interface SpecValue {
  readonly value: number | string | readonly number[];
  readonly unit: string;
  readonly kind: SpecKind;
  readonly source?: string;
  readonly from?: readonly string[];
  readonly derived?: string;
  readonly assumed?: string;
  readonly note?: string;
}

/**
 * Checks one value against the file's `sources` and returns it.
 * @throws what `refuse(problem)` makes, naming what is wrong.
 */
export function checkSpecValue<V extends SpecValue>(
  sources: Readonly<Record<string, unknown>>,
  v: V | undefined,
  refuse: (problem: string) => Error,
): V {
  if (!v || typeof v !== 'object') throw refuse('give it as { value, unit, kind, source }.');
  if (!SPEC_KINDS.includes(v.kind))
    throw refuse(`no source kind; give "kind" as ${SPEC_KINDS.join(', ')} (a value with none is never used).`);
  if (v.kind === 'assumed' && !(typeof v.assumed === 'string' && v.assumed.trim()))
    throw refuse('an assumed value needs its reasoning in "assumed" (what it is scaled or derived from).');
  const ids = v.source !== undefined ? [v.source] : (v.from ?? (v.kind === 'assumed' ? [] : undefined));
  if (!Array.isArray(ids) || (!ids.length && v.kind !== 'assumed'))
    throw refuse('no source; name a "source" id, or "from" ids with the "derived" working.');
  if (v.source === undefined && v.kind !== 'assumed' && !(typeof v.derived === 'string' && v.derived))
    throw refuse('a value "from" sources needs its "derived" working.');
  for (const id of ids)
    if (typeof id !== 'string' || !Object.hasOwn(sources, id))
      throw refuse(`source "${String(id)}" is not in the file's sources.`);
  if (typeof v.unit !== 'string') throw refuse('give its unit ("" for none).');
  return v;
}
