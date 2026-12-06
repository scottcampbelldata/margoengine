/** Test a model in a dedicated, stationary zero-gravity QA world. Each probe checks both
 * a swept sphere and the motion of a rigid sphere. Distances are metres. */
export function probePassage(physics, binding, cases, { model, observe } = {}) {
  if (!binding.bodies.length || !Array.isArray(cases) || !cases.length) throw Error('Missing model or passage probes');
  binding.sync();
  const receivers = new Map();
  for (const [i, body] of binding.bodies.entries())
    for (const collider of body.colliders) receivers.set(collider, model?.primitives[i].node.name ?? String(i));
  const failures = [];
  const results = cases.map(({ name, start, direction, radius, speed, steps, range, contact, receiver }) => {
    if (
      !name ||
      !Array.isArray(start) ||
      start.length !== 3 ||
      !start.every(Number.isFinite) ||
      !Array.isArray(direction) ||
      direction.length !== 3 ||
      !direction.every(Number.isFinite) ||
      Math.abs(Math.hypot(...direction) - 1) > 1e-6 ||
      !Number.isFinite(radius) ||
      radius <= 0 ||
      !Number.isFinite(speed) ||
      speed <= 0 ||
      !Number.isSafeInteger(steps) ||
      steps <= 0 ||
      !Array.isArray(range) ||
      range.length !== 2 ||
      !range.every(Number.isFinite) ||
      range[0] <= 0 ||
      range[1] < range[0] ||
      typeof contact !== 'boolean'
    )
      throw Error('Invalid passage probe ' + name);
    const shape = { shape: 'sphere', radius };
    const sweep = physics.shapeCast(shape, start, [0, 0, 0, 1], direction, { maxDistance: range[1] });
    const body = physics.addBody(null, {
      type: 'dynamic',
      position: start,
      linearVelocity: direction.map((d) => d * speed),
      ccd: true,
      colliders: { ...shape, restitution: 0 },
    });
    const contacts = new Set();
    let impulse = 0;
    // The body may rebound within one solver step, leaving neither a touching pair nor a
    // manifold at readback. A measured normal impulse on this exact pair records the impact.
    const off = physics.on('contactforce', (event) => {
      const other = event.bodyA === body ? event.colliderB : event.bodyB === body ? event.colliderA : null;
      if (receivers.has(other) && event.impulse > 0) {
        contacts.add(receivers.get(other));
        impulse += event.impulse;
      }
    });
    try {
      let travel = 0;
      for (let i = 0; i < steps; i++) {
        physics.step();
        const p = body.position;
        travel = Math.max(
          travel,
          direction.reduce((sum, d, k) => sum + d * (p[k] - start[k]), 0),
        );
        for (const c of physics.contactPairsWith(body.colliders[0]))
          if (receivers.has(c)) contacts.add(receivers.get(c));
        if (!contacts.size)
          for (const [c, part] of receivers)
            if (physics.contactShape(c, shape, p, [0, 0, 0, 1], 0.0001).length) contacts.add(part);
      }
      const result = {
        name,
        maximumTravel: travel,
        sweepDistance: sweep?.distance ?? null,
        sweepReceiver: receivers.get(sweep?.collider) ?? null,
        contact: contacts.size > 0,
        receivers: [...contacts],
        impulse,
        steps,
      };
      observe?.(result);
      const inRange = (value) => value >= range[0] && value <= range[1];
      if (
        !inRange(travel) ||
        result.contact !== contact ||
        Boolean(sweep) !== contact ||
        (sweep && !inRange(sweep.distance)) ||
        (receiver && (result.sweepReceiver !== receiver || !contacts.has(receiver)))
      )
        failures.push('Passage probe ' + name + ' traveled ' + travel + ' m; ' + JSON.stringify(result));
      return result;
    } finally {
      off();
      physics.removeBody(body);
    }
  });
  if (failures.length) throw Error(failures.join('\n'));
  return results;
}
