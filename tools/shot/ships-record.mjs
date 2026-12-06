// The floating ships of a shot's measure (docs/shots.md, Measure, `page.ships`): each ship the page floats on its water
// with `@margoengine/water/ships` Floater, read as the measure finds it after the warm-up: the hull's own size and
// draft, its waterline amidships, its heading, pitch and roll, and its keel at the bow, amidships and the stern with
// the sea's height over each. A film pipeline's rules gate judges from it that a ship sits in the water at her draft,
// neither floating out of it nor sunk through it, where the sea is the ground (open water). It runs in the page
// (page.evaluate) and in node with a stand-in driver.

/** Shares of the hull's length, forward of amidships, at which the keel is read: bow, amidships, stern. */
export const KEEL_STATIONS = [0.45, 0, -0.45];

/**
 * Reads the page's floating ships.
 * @param {{ ships: string, sea: string | null }} options `ships` names a page value (dotted path from globalThis):
 *   an array, or a function returning one, of `{ name, floater, key? }`: floater a Floater, or a physics ride's pose
 *   (`RideBake.hullAt`, the same terms), key the ride bake's key. `sea` names the page's sea
 *   height function `(x, z) => metres`, or null (then each keel's `sea` is null).
 * @returns {{ name: string, length: number, beam: number, draft: number, waterline: number[], heading: number,
 *   pitch: number, roll: number, aground: boolean, key: string | null, keel: { along: number, point: number[], sea: number | null }[] }[]}
 */
export function readShips({ ships: shipsName, sea: seaName }) {
  // The stations are written here, not read from KEEL_STATIONS: page.evaluate sends this function's source alone, so a
  // module binding is not defined in the page (KB-SHOT-KEELSTATIONS1). The test keeps the two equal.
  const stations = [0.45, 0, -0.45];
  const driver = globalThis.__margoShot;
  let list = driver.get(shipsName);
  if (typeof list === 'function') list = list();
  if (!Array.isArray(list)) throw new TypeError(`${shipsName} is not an array of { name, floater } in the page`);
  const sea = seaName ? driver.get(seaName) : null;
  if (seaName && typeof sea !== 'function')
    throw new TypeError(`${seaName} is not a function (x, z) => metres in the page`);
  const num = (v, what, name) => {
    if (typeof v !== 'number' || !Number.isFinite(v))
      throw new TypeError(`${shipsName}: ${name}'s ${what} is not a finite number`);
    return v;
  };
  return list.map((entry, i) => {
    const f = entry?.floater,
      name = typeof entry?.name === 'string' && entry.name ? entry.name : `ship ${i}`;
    if (!f || !f.hull || !Array.isArray(f.position)) throw new TypeError(`${shipsName}[${i}] has no Floater (floater)`);
    const length = num(f.hull.length, 'hull length', name),
      beam = num(f.hull.beam, 'hull beam', name),
      draft = num(f.hull.draft, 'hull draft', name),
      pitch = num(f.pitch, 'pitch', name),
      roll = num(f.roll, 'roll', name),
      heading = num(f.heading, 'heading', name),
      [x, y, z] = f.position.map((v) => num(v, 'position', name));
    // The Floater's frame: heading 0 is +Z, 90 is +X; pitch bow up about the beam, roll about the keel line. A keel
    // station `along` metres forward lies along the pitched centreline, the draft under it along the hull's up.
    const a = (heading * Math.PI) / 180,
      fx = Math.sin(a),
      fz = Math.cos(a);
    const keel = stations.map((share) => {
      const along = share * length,
        horizontal = along * Math.cos(pitch) + draft * Math.sin(pitch) * Math.cos(roll),
        point = [
          x + fx * horizontal,
          y + along * Math.sin(pitch) - draft * Math.cos(pitch) * Math.cos(roll),
          z + fz * horizontal,
        ];
      const h = sea ? sea(point[0], point[2]) : null;
      if (sea && !Number.isFinite(h))
        throw new TypeError(`${seaName} gave ${h} under ${name}'s keel; it must give metres`);
      return { along, point, sea: sea ? h : null };
    });
    // A baked ride's key (a physics ride bake, `RideBake.data.key`), when the page gives one: a still depends on it.
    const key = typeof entry.key === 'string' ? entry.key : null;
    return { name, length, beam, draft, waterline: [x, y, z], heading, pitch, roll, aground: !!f.aground, keel, key };
  });
}
