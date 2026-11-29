import { MargoError } from '@margoengine/math/errors';
import type { ComponentStore as Component, Entity, World } from './index.js';
import { worldRelations, type Relation } from './relations.js';

/** Target written for an optional pair term that has no pair. */
export const NO_TARGET = 0xffffffff;

/** A pair term: a relation (or every relation), a target (or every target) and components required on the target. */
export interface RelationTerm {
  /** Relationship owned by this world, or '*' for every relation of the world that is not stopped. */
  relation: Relation | '*';
  /** Exact target id, or '*' for every target. Default '*'. */
  target?: Entity | '*';
  /** Components required on the target, with rows returned in term order. Default none. */
  with?: readonly Component[];
}
/** Source component filters and relationship pair terms. */
export interface RelationQueryTerms {
  /** Required pair terms. Wildcards enumerate every combination. Default none; needs a term here or in `with`. */
  relations?: readonly RelationTerm[];
  /**
   * Optional pair terms, after the required ones in target columns: every matching pair is enumerated like a
   * required term, and a source with none gets one match with target {@link NO_TARGET} and target rows -1.
   * Default none.
   */
  optionalRelations?: readonly RelationTerm[];
  /** Excluded pair terms: a source with any matching pair is left out. Default none. */
  withoutRelations?: readonly RelationTerm[];
  /** Required source components. Default none. */
  with?: readonly Component[];
  /** Excluded source components. Default none. */
  without?: readonly Component[];
  /** Optional source components; rows use -1 when absent. Default none. */
  optional?: readonly Component[];
}

interface Term {
  relation: Relation | '*';
  target: Entity | '*';
  with: Component[];
}
interface Pair {
  relation: Relation | undefined;
  target: Entity;
}
interface Match {
  source: Entity;
  targets: Entity[];
  relations: (Relation | undefined)[];
}

/** A relation join query returning source rows, matched targets and target component rows. */
export class RelationQuery {
  private readonly required: Term[];
  private readonly optionalTerms: Term[];
  private readonly excludedTerms: Term[];
  private readonly with: Component[];
  private readonly without: Component[];
  private readonly optional: Component[];
  private visiting = false;
  private scratch = new Uint32Array(0);
  /**
   * @throws TypeError with no required pair term and no `with` component, for an invalid relation or target, or for
   * terms of another world.
   */
  constructor(
    readonly world: World,
    terms: RelationQueryTerms,
  ) {
    const term = (t: RelationTerm): Term => ({
      relation: t.relation,
      target: t.target ?? '*',
      with: [...(t.with ?? [])],
    });
    const required = (terms.relations ?? []).map(term),
      optionalTerms = (terms.optionalRelations ?? []).map(term),
      excludedTerms = (terms.withoutRelations ?? []).map(term);
    const all = [...required, ...optionalTerms, ...excludedTerms];
    this.with = [...(terms.with ?? [])];
    this.without = [...(terms.without ?? [])];
    this.optional = [...(terms.optional ?? [])];
    if (
      (!required.length && !this.with.length) ||
      all.some(
        (t) =>
          (t.relation !== '*' &&
            (typeof t.relation !== 'object' || t.relation === null || t.relation.world !== world)) ||
          (t.target !== '*' && (!Number.isInteger(t.target) || t.target < 0 || t.target > 0xffffffff)),
      ) ||
      [...this.with, ...this.without, ...this.optional, ...all.flatMap((t) => t.with)].some((c) => c.world !== world)
    )
      throw new TypeError(
        'Invalid relation query; use a pair term or a with component, relations of this world or *, and Uint32 targets or *',
      );
    this.required = required;
    this.optionalTerms = optionalTerms;
    this.excludedTerms = excludedTerms;
  }
  /** Target columns: required pair terms, then optional ones. */
  get termCount(): number {
    return this.required.length + this.optionalTerms.length;
  }
  /** A target buffer that fits every target of one source (`world.capacity`), grown with a growable world. */
  private buffer(): Uint32Array {
    if (this.scratch.length < this.world.capacity) this.scratch = new Uint32Array(this.world.capacity);
    return this.scratch;
  }
  private relationsOf(term: Term): readonly Relation[] {
    return term.relation === '*' ? worldRelations(this.world) : [term.relation];
  }
  private targetOk(term: Term, target: Entity): boolean {
    return (term.target === '*' || term.target === target) && term.with.every((c) => c.has(target));
  }
  /** Every pair of the term, grouped by source. */
  private pairs(term: Term): Map<Entity, Pair[]> {
    const map = new Map<Entity, Pair[]>();
    for (const relation of this.relationsOf(term))
      relation.forEach((source, target) => {
        if (!this.targetOk(term, target)) return;
        const list = map.get(source);
        if (list) list.push({ relation, target });
        else map.set(source, [{ relation, target }]);
      });
    return map;
  }
  /** True when `source` has a pair matching an excluded term now. */
  private excluded(source: Entity): boolean {
    for (const term of this.excludedTerms)
      for (const relation of this.relationsOf(term)) {
        if (term.target !== '*') {
          if (relation.has(source, term.target) && this.targetOk(term, term.target)) return true;
          continue;
        }
        const scratch = this.buffer(),
          n = relation.targets(source, scratch);
        for (let i = 0; i < n; i++) if (this.targetOk(term, scratch[i])) return true;
      }
    return false;
  }
  private allowed(source: Entity, match?: Match): boolean {
    if (
      !this.world.alive(source) ||
      !this.with.every((c) => c.has(source)) ||
      this.without.some((c) => c.has(source)) ||
      this.excluded(source)
    )
      return false;
    if (!match) return true;
    return [...this.required, ...this.optionalTerms].every((term, i) => {
      const relation = match.relations[i],
        target = match.targets[i];
      // An absent optional pair stays absent for this visit; pairs added since wait for the next call.
      if (!relation) return true;
      return this.world.alive(target) && relation.has(source, target) && term.with.every((c) => c.has(target));
    });
  }
  private collect(): Match[] {
    if (this.visiting)
      throw new MargoError('state', 'Relation query is visiting; use a second query for a nested call');
    const required = this.required.map((t) => this.pairs(t)),
      optional = this.optionalTerms.map((t) => this.pairs(t));
    let sources: Iterable<Entity>;
    if (required.length) sources = required[0].keys();
    else {
      const out = new Uint32Array(this.world.capacity);
      sources = out.subarray(0, this.world.query(this.with, out));
    }
    const absent: Pair[] = [{ relation: undefined, target: NO_TARGET }];
    const matches: Match[] = [];
    for (const source of sources) {
      if (required.some((m) => !m.has(source)) || !this.allowed(source)) continue;
      const lists = [...required.map((m) => m.get(source)!), ...optional.map((m) => m.get(source) ?? absent)];
      // Iterative product has no recursion limit for many pair terms.
      let products: Pair[][] = [[]];
      for (const list of lists) products = products.flatMap((prefix) => list.map((pair) => [...prefix, pair]));
      for (const pairs of products)
        matches.push({ source, targets: pairs.map((p) => p.target), relations: pairs.map((p) => p.relation) });
    }
    return matches;
  }
  /**
   * Write sources (repeated for each matching pair combination) and optional target columns, one per required and
   * then optional pair term; an absent optional pair writes {@link NO_TARGET}.
   * @throws RangeError when any output is too small, or target column count differs from the term count.
   */
  run(output: Uint32Array, targets?: readonly Uint32Array[]): number {
    const matches = this.collect();
    if (
      output.length < matches.length ||
      (targets && (targets.length !== this.termCount || targets.some((t) => t.length < matches.length)))
    )
      throw new RangeError(
        'Relation query output is too small; allocate one row per pair combination and one target column per term',
      );
    matches.forEach((m, row) => {
      output[row] = m.source;
      targets?.forEach((column, i) => {
        column[row] = m.targets[i];
      });
    });
    return matches.length;
  }
  /**
   * Visit snapshot matches, rechecking membership and resolving current rows before each call.
   * Source rows are with then optional. Target rows flatten each pair term's with list, required terms then optional
   * ones, and are -1 for an absent optional pair. `relations` holds the relation each term matched (useful with a
   * relation wildcard), undefined for an absent optional pair.
   * Callback arrays are reused. Added pairs wait for the next call; removed pairs, and sources that gained an excluded
   * pair, are passed over.
   * @throws MargoError 'state' for a nested call on this query.
   */
  forEach(
    visit: (
      source: Entity,
      rows: Int32Array,
      targets: Uint32Array,
      targetRows: Int32Array,
      relations: readonly (Relation | undefined)[],
    ) => void,
  ): number {
    const matches = this.collect(),
      reads = [...this.with, ...this.optional],
      terms = [...this.required, ...this.optionalTerms];
    const rows = new Int32Array(reads.length),
      targets = new Uint32Array(terms.length),
      relations: (Relation | undefined)[] = new Array(terms.length);
    const targetRows = new Int32Array(terms.reduce((n, t) => n + t.with.length, 0));
    let count = 0;
    this.visiting = true;
    try {
      for (const match of matches) {
        if (!this.allowed(match.source, match)) continue;
        reads.forEach((c, i) => {
          rows[i] = c.index(match.source);
        });
        targets.set(match.targets);
        let at = 0;
        terms.forEach((t, i) => {
          relations[i] = match.relations[i];
          for (const c of t.with) targetRows[at++] = match.relations[i] ? c.index(targets[i]) : -1;
        });
        visit(match.source, rows, targets, targetRows, relations);
        count++;
      }
    } finally {
      this.visiting = false;
    }
    return count;
  }
}
