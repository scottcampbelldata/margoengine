// The survey ship's departure as physics (SEA-09), run once at load and read by the film at any vessel second:
// - the ship (`ShipSolver`, @margoengine/physics/ship): the MMG standard method with its propeller, race and rudder,
//   squat in the berth's 9.7 m of water, the quay's bank forces, the telegraph holding the departure's pace, the bow
//   thruster pushing her off the quay and the autopilot following the film's track. The survey ship has no published
//   captive tests, so its manoeuvring model is KVLCC2's Froude-scaled to its 68.68 m waterline (the nearest published
//   full hull form; its beam is 2.5 m less). Her engines are those of a survey ship of her length, NOAA's Okeanos
//   Explorer (224 ft overall): two 800 hp drive motors, 1,193 kW in all, a 500 hp (373 kW) bow thruster and two 250 hp
//   stern thrusters (NOAA
//   Marine Operations, "NOAA Ship Okeanos Explorer, General Specifications", 2013). Full ahead turns the screw as fast as
//   that power drives it at the ship's speed;
// - the hull on the harbour's chop (`HullSolver`, @margoengine/physics/seakeeping, SEA-08): heave, pitch and roll from
//   the wetted surface of a hull of the ship's lines.
// `shipVoyage` records the body's pose every step and gives the film the same track functions the scripted departure
// had (`shipPath`, `shipHeading`, `waterlinePath`, `shipPose`, `screwAngle`), so the wakes, foam, wet hull and tracking
// cameras follow the ship the physics sails.
import { atan2 } from '@margoengine/math/pinned';
import { Physics } from '@margoengine/physics';
import { HullSolver } from '@margoengine/physics/seakeeping';
import { SpectralSea } from '@margoengine/physics/sea';
import { KVLCC2_L7, scaleModel, ShipSolver } from '@margoengine/physics/ship';
import { WaveSolver } from '@margoengine/physics/waves';
import { PhysicsWorld, RigidSolver, worldMemory } from '@margoengine/physics/world';
import { surveyHull, waterlineOffset, waterlinePath } from './timeline.js';

export const RATE = 60;
/** Her engines, W: the two drive motors together, the bow thruster and the two stern thrusters together (Okeanos Explorer's,
 * NOAA's specification sheet). */
export const POWER = Object.freeze({ propulsion: 2 * 800 * 745.7, thruster: 500 * 745.7, stern: 2 * 250 * 745.7 });
/** The quay face, z, m, and the berth's depth, m. */
export const quayFace = -10.55;
export const berthDepth = 9.7;
const density = 1025;

/**
 * The survey ship's lines below the deck as a closed mesh, length along +Z (bow forward), y up from the design
 * waterline: a parallel midbody with a fine entrance and a fuller run, flat-bottomed with a round bilge.
 */
export function surveyLines() {
  const { length: L, beam: B, draft: T } = surveyHull,
    deck = 4.5,
    // [z from midship, half-breadth share, draught share]
    stations = [
      [-0.5, 0.62, 0.55],
      [-0.42, 0.86, 0.86],
      [-0.3, 0.99, 1],
      [0.1, 1, 1],
      [0.26, 0.93, 1],
      [0.38, 0.7, 0.96],
      [0.46, 0.38, 0.9],
      [0.5, 0.03, 0.8],
    ],
    sides = 12,
    points = [],
    triangles = [];
  for (const [s, b, t] of stations) {
    const half = (b * B) / 2,
      keel = -t * T;
    for (let k = 0; k < sides; k++) {
      // Round the section from the deck edge down the side and bilge to the keel and back up the other side.
      const a = (k / sides) * 2 * Math.PI,
        x = half * Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.25,
        y = Math.sin(a) > 0 ? deck * Math.sin(a) : keel * Math.abs(Math.sin(a)) ** 0.3;
      points.push(x, y, s * L);
    }
  }
  for (let j = 0; j < stations.length - 1; j++)
    for (let k = 0; k < sides; k++) {
      const a = j * sides + k,
        b = j * sides + ((k + 1) % sides);
      triangles.push(a, b, b + sides, a, b + sides, a + sides);
    }
  const last = (stations.length - 1) * sides;
  for (let k = 1; k < sides - 1; k++) triangles.push(0, k + 1, k, last, last + k, last + k + 1);
  return { vertices: new Float64Array(points), indices: new Uint32Array(triangles) };
}

/** The volume of a closed mesh below y = 0, m^3, by the divergence theorem on its clipped triangles (sampled). */
function volumeBelow({ vertices, indices }) {
  let v = 0;
  const n = 24;
  for (let i = 0; i < indices.length; i += 3) {
    const a = vertices.subarray(3 * indices[i], 3 * indices[i] + 3),
      b = vertices.subarray(3 * indices[i + 1], 3 * indices[i + 1] + 3),
      c = vertices.subarray(3 * indices[i + 2], 3 * indices[i + 2] + 3);
    // Sub-sample each triangle so the waterline cut is resolved: sum y n_y dA over the wet part.
    const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
      ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
      nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
      area = 0.5 * Math.hypot(nx, ny, nz),
      unit = ny / (2 * area);
    for (let p = 0; p < n; p++)
      for (let q = 0; q < n - p; q++) {
        const u = (p + 1 / 3) / n,
          w = (q + 1 / 3) / n,
          y = a[1] + u * (b[1] - a[1]) + w * (c[1] - a[1]);
        if (y < 0) v += y * unit * (area / ((n * (n + 1)) / 2));
      }
  }
  return v;
}

/**
 * The bridge's orders at vessel second `t`: held by its lines to 1.65 s; then the bow and stern thrusters push her bodily off
 * the quay, against its suction, to 20 s, easing off by 28 s, while the telegraph rings slow ahead; half ahead from 16 s and
 * full ahead from 30 s, easing to half ahead at 51 s into the turning basin (the old track's pace). The autopilot steers the
 * track.
 */
export function ordersAt(t) {
  if (t < 1.65) return { speed: 0, thruster: 0 };
  return {
    speed: t < 16 ? 1.5 : t < 30 ? 2.6 : t < 51 ? 3.6 : 2.2,
    thruster: t < 20 ? 1 : t < 28 ? (28 - t) / 8 : 0,
  };
}

/**
 * Sails the departure once from vessel second 0 to `end`, yielding to the page every `chunk` steps, and returns the
 * track the film reads: the same functions of vessel time as the scripted departure, from the recorded poses.
 * `observe(t, status, body)`, if given, reads the ship's status after each step.
 */
export async function shipVoyage({ end = 100, chunk = 120, signal, seakeeping = true, observe } = {}) {
  await Physics.load();
  const world = new PhysicsWorld({ rate: { num: RATE, den: 1 }, gravity: [0, -9.81, 0], memory: worldMemory(false) }),
    physics = new Physics(null, { fixedTimestep: 1 / RATE, arena: world.arena, gravity: [0, -9.81, 0] }),
    lines = surveyLines(),
    displaced = volumeBelow(lines),
    tanker = scaleModel(KVLCC2_L7, surveyHull.length / KVLCC2_L7.length),
    // The survey ship's own displacement (its lines') and its own screw, 3.36 m across (./survey-screw.glb's blades reach
    // 1.68 m), on the tanker's derivatives.
    model = { ...tanker, volume: displaced, propeller: { ...tanker.propeller, diameter: 3.36 } },
    [x0, z0] = waterlinePath(0),
    body = physics.addBody(null, {
      position: [x0, 0, z0],
      // The lines run along +Z; the ship leaves heading +X.
      rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
      // Without the hull on the sea: held at her waterline, turning only about the vertical.
      ...(seakeeping ? {} : { gravityScale: 0, enabledRotations: [false, true, false] }),
      colliders: { shape: 'convexHull', points: lines.vertices, mass: density * displaced },
    }),
    hull = new HullSolver('hull', { minimumRadius: 1.5, advance: true }),
    waves = new WaveSolver(),
    ships = new ShipSolver();
  // The quay: its concrete face from the bed to the apron, solid to the hull.
  physics.addBody(null, {
    type: 'fixed',
    position: [62, -4, quayFace - 1.5],
    colliders: { shape: 'box', halfExtents: [142, 6, 1.5] },
  });
  // The harbour's chop: a short sea in a 4.4 m/s breeze across a sheltered fetch.
  world.add(waves, { start: { height: 0.22, period: 2.6, direction: 0.72 } });
  const sea = new SpectralSea({ waves: waves.field, seed: 1944 });
  world.add(new RigidSolver(), { physics }).add(ships, {
    ships: [
      {
        row: body.row,
        model,
        forward: [0, 0, 1],
        rudderRate: ((2.32 * Math.PI) / 180) * 3,
        // A harbour pilot's tight heading loop at slow speed: three times the default bandwidth.
        autopilot: { bandwidth: 3, damping: 0.9 },
        // Her bow thruster, 500 hp (373 kW), a 2.0 m tunnel unit.
        thruster: { diameter: 2.0, power: POWER.thruster, position: 0.42 * surveyHull.length },
        // Her two stern thrusters, 250 hp each, as one unit of their joint power and tunnel area (two 1.4 m tunnels, an
        // assumption: the sheet gives no diameter), which gives the same momentum thrust.
        sternThruster: { diameter: 1.4 * Math.SQRT2, power: POWER.stern, position: -0.42 * surveyHull.length },
      },
    ],
    depth: berthDepth,
    walls: [{ from: [-80, quayFace], to: [205, quayFace] }],
  });
  if (seakeeping)
    world.add(hull, {
      hulls: [{ row: body.row, mesh: lines }],
      sea,
      addedMass: false,
      radiation: false,
      greenWater: false,
      slamming: false,
    });
  world.couple(seakeeping ? ['ship', 'hull', 'rigid'] : ['ship', 'rigid'], 'staggered');
  // The track: the film's departure line, as waypoints for the autopilot; the telegraph its pace.
  const waypoints = [];
  for (let t = 8; t <= Math.max(end, 20); t += 6) waypoints.push(waterlinePath(t));
  const control = ships.control(0);
  control.track = { waypoints, lookahead: surveyHull.length, acceptance: surveyHull.length / 2 };
  // Full ahead: the revolutions at which the screw absorbs her propulsion power at her speed, P = 2 pi rho n^3 D^5 K_Q(J),
  // J = u (1 - w) / (n D), by a few fixed-point passes from bollard pull.
  const { diameter: D, curves, wake } = model.propeller,
    full = (u) => {
      let n = (POWER.propulsion / (2 * Math.PI * density * D ** 5 * curves.torque[0])) ** (1 / 3);
      for (let k = 0; k < 6; k++) {
        const J = Math.max(0, (u * (1 - wake)) / (n * D)),
          kq = curves.torque[0] + curves.torque[1] * J + curves.torque[2] * J * J;
        n = (POWER.propulsion / (2 * Math.PI * density * D ** 5 * Math.max(kq, 1e-4))) ** (1 / 3);
      }
      return n;
    };
  // The engine room answers the telegraph: full ahead while she gathers way, then the self-propulsion revolutions for the
  // ordered speed once she is within a tenth of it, never more than full ahead, as a master orders.
  const order = (t) => {
    const { speed, thruster } = ordersAt(t),
      [vx, , vz] = body.linearVelocity,
      [qx, qy, qz, qw] = body.rotation,
      fx = 2 * (qx * qz + qw * qy),
      fz = 1 - 2 * (qx * qx + qy * qy),
      u = (vx * fx + vz * fz) / Math.max(1e-9, Math.hypot(fx, fz)),
      most = full(Math.max(0, u));
    control.speed = null;
    control.revolutions = speed > 0 ? (u < 0.9 * speed ? most : Math.min(most, ships.revolutionsFor(0, speed))) : 0;
    control.thruster = thruster;
    control.sternThruster = thruster;
  };
  const steps = Math.round(end * RATE),
    // Per step: the waterline centre's position, the body's quaternion and the screw's turned angle, rad.
    pose = new Float64Array((steps + 1) * 8);
  const record = (tick) => {
    const at = tick * 8,
      [x, y, z] = body.position,
      [qx, qy, qz, qw] = body.rotation,
      turned = tick > 0 ? pose[at - 1] + (2 * Math.PI * control.revolutions) / RATE : 0;
    pose.set([x, y, z, qx, qy, qz, qw, turned], at);
  };
  record(0);
  for (let tick = 1; tick <= steps; tick++) {
    order(tick / RATE);
    world.advance(tick);
    record(tick);
    observe?.(tick / RATE, ships.status(0), body);
    if (tick % chunk === 0) {
      signal?.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  physics[Symbol.dispose]?.();
  return makeTrack(pose, RATE, end);
}

/**
 * The film's track from recorded poses: `pose` holds, per sample at `rate` a second from vessel second 0 to `end`, the
 * waterline centre's position, the body's quaternion and the screw's turned angle (8 numbers).
 */
export function makeTrack(pose, rate, end) {
  const last = Math.floor(pose.length / 8) - 1,
    sample = (t) => {
      const f = Math.max(0, Math.min(last, t * rate)),
        i = Math.min(Math.max(0, last - 1), Math.floor(f)),
        u = Math.min(1, f - i),
        a = i * 8,
        b = Math.min(last, i + 1) * 8;
      return (k) => pose[a + k] + (pose[b + k] - pose[a + k]) * u;
    },
    heading = (t) => {
      const at = sample(t),
        [qx, qy, qz, qw] = [at(3), at(4), at(5), at(6)];
      // Pinned: Node's tools and the page's browser must read one heading from one track (KB-FILMS-WAKEHEADING1).
      return atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
    };
  return {
    end,
    pose,
    rate,
    /** The waterline centre, [x, z] m, at vessel second t. */
    waterlinePath(t) {
      const at = sample(t);
      return [at(0), at(2)];
    },
    /** The heading, rad: the bow toward (sin h, cos h). */
    shipHeading: heading,
    /** The ship's centre, [x, z] m (the waterline centre less the film's waterline offset along the heading). */
    shipPath(t) {
      const at = sample(t),
        h = heading(t);
      return [at(0) - waterlineOffset * Math.sin(h), at(2) - waterlineOffset * Math.cos(h)];
    },
    /** The hull's pose: the waterline centre (its heave in y) and its quaternion. */
    shipPose(t) {
      const at = sample(t);
      return { position: [at(0), at(1), at(2)], quaternion: [at(3), at(4), at(5), at(6)] };
    },
    /** The screw's turned angle, rad, from its revolutions (the film's sense). */
    screwAngle(t) {
      return -sample(t)(7);
    },
  };
}
