/** Measure the reaction of a named surface under a known rigid load in a dedicated gravity world. */
export function measureSupportLoad(physics, receiver, { mass, radius, start, settleSteps = 120, sampleSteps = 60 }) {
  if (
    !receiver?.valid ||
    !receiver.isEnabled() ||
    !Number.isFinite(mass) ||
    mass <= 0 ||
    !Number.isFinite(radius) ||
    radius <= 0 ||
    !Array.isArray(start) ||
    start.length !== 3 ||
    !start.every(Number.isFinite) ||
    !Number.isInteger(settleSteps) ||
    settleSteps <= 0 ||
    !Number.isInteger(sampleSteps) ||
    sampleSteps <= 0
  )
    throw Error('Support test requires an active surface and a finite load');
  const load = physics.addBody(null, {
    type: 'dynamic',
    position: start,
    ccd: true,
    canSleep: false,
    colliders: { shape: 'sphere', radius, mass, restitution: 0, friction: 0.6 },
  });
  try {
    for (let i = 0; i < settleSteps; i++) physics.step();
    let impulse = 0;
    let maxSpeed = 0;
    const ignoreOtherSurfaces = ({ bodyA, bodyB, colliderA, colliderB, impulse: normalImpulse }) => {
      if ((bodyA === load && colliderB === receiver) || (bodyB === load && colliderA === receiver))
        impulse += normalImpulse;
    };
    const off = physics.on('contactforce', ignoreOtherSurfaces);
    try {
      for (let i = 0; i < sampleSteps; i++) {
        physics.step();
        maxSpeed = Math.max(maxSpeed, Math.hypot(...load.linearVelocity));
      }
    } finally {
      off();
    }
    if (!(impulse > 0) || !Number.isFinite(maxSpeed) || maxSpeed > 0.025)
      throw Error('The specified surface did not hold the load at rest');
    return {
      mass,
      maxSpeed,
      position: load.position,
      reactionNewtons: impulse / (physics.fixedTimestep * sampleSteps),
    };
  } finally {
    physics.removeBody(load);
  }
}
