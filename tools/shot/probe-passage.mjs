/** Move a real rigid body through a bound model, in a dedicated zero-gravity QA world.
 * Each case declares the expected interval of forward travel (metres) and whether it must hit the model.
 * Test output only. The capture and assembly paths do not consume these measurements. */
export function probePassage(physics, binding, cases) {
  if (!binding.bodies.length || !Array.isArray(cases) || !cases.length) throw Error('Missing model or passage probes');
  binding.sync();
  const receivers = new Set(binding.bodies.flatMap(body => body.colliders));
  return cases.map(({name, start, direction, radius, speed, steps, range, contact}) => {
    if (!name || !Array.isArray(start) || start.length !== 3 || !start.every(Number.isFinite) ||
        !Array.isArray(direction) || direction.length !== 3 || !direction.every(Number.isFinite) ||
        Math.abs(Math.hypot(...direction)-1)>1e-6 || !Number.isFinite(radius) || radius<=0 ||
        !Number.isFinite(speed) || speed<=0 || !Number.isSafeInteger(steps) || steps<=0 ||
        !Array.isArray(range) || range.length!==2 || !range.every(Number.isFinite) ||
        range[0]<=0 || range[1]<range[0] || typeof contact!=='boolean') throw Error('Invalid passage probe '+name);
    const body = physics.addBody(null, {type:'dynamic', position:start, linearVelocity:direction.map(d=>d*speed),
      ccd:true, colliders:{shape:'sphere',radius,restitution:0}});
    try {
      let travel=0, touched=false;
      for(let i=0;i<steps;i++) {
        physics.step();
        const p=body.position;
        travel=Math.max(travel,direction.reduce((sum,d,k)=>sum+d*(p[k]-start[k]),0));
        // CCD may stop a body just short of overlap. Ask the narrow phase for its
        // contact manifold at 0.1 mm prediction as well as the step's touching pairs.
        touched ||= physics.contactPairsWith(body.colliders[0]).some(c=>receivers.has(c)) ||
          [...receivers].some(c=>physics.contactShape(c,{shape:'sphere',radius},p,[0,0,0,1],.0001).length>0);
      }
      if (!(travel>=range[0] && travel<=range[1]) || touched!==contact)
        throw Error('Passage probe '+name+' traveled '+travel+' m; solver contact '+touched);
      return {name, maximumTravel:travel, contact:touched, steps};
    } finally { physics.removeBody(body); }
  });
}
