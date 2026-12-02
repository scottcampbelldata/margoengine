// @margoengine/cinematic/ride: what a camera, a prop or a rider carried in a rail vehicle feels of its motion. The car
// body rolls out on curves and pitches when braking, floats on the track's irregularity, and a standing rider sways
// with the starts and stops. The ride runs on a fixed 1/240 s clock from its start, so a moment is a pure function of
// the time and the seed at any frame rate.
//
// Sources (docs/clean-room.md, "Riding camera"):
// - Roll: the lateral acceleration felt in a conventional car body is 15 to 30 percent above the track-plane value,
//   from the outward sway of the suspension (Persson 2008, Table 2-1), so the body rolls out by s a_y / g with s the
//   flexibility (roll) coefficient UIC 505-1 defines; 0.225 is the middle of that range.
// - Pitch: the same springs carry the pitch, at the bogie centres' lever instead of the springs' half spacing:
//   s (b / l)^2 with the half spacings b 0.72 m and l 3.3 m gives 0.0106 (an estimate, not measured).
// - Body modes: rigid car-body bounce, pitch and yaw near 0.9 to 1.0 Hz (Isacchi et al. 2023, Table 2). The damping
//   ratio 0.2 is Margo's assumption: no source read gives one.
// - Vibration: EN 12299's mean comfort index N_MV = 6 sqrt(a_x95^2 + a_y95^2 + a_z95^2), 1 to 2 'good comfort'
//   (Dumitriu and Stanica 2021); the default 1.5 is split equally between lateral and vertical, at the rigid-body
//   modes' 1 Hz, scaled with speed up to the rated speed.
// - Standing rider: an inverted pendulum on the ankles under delayed stiffness and damping control (Peterka 2002), with
//   healthy adults' normalised stiffness 1.58, damping 0.527 s and delay 132 ms, eyes open on a tilting floor (Campbell
//   et al. 2022); the control holds the body along the felt gravity, so a steady acceleration leans it by atan(a / g). Body landmarks by stature (Drillis and Contini 1966, via Winter 2009): eye 0.936, hip 0.530 and ankle
//   0.039; the centre of mass is taken at hip height.
import { atan, cos, sin } from '@margoengine/math/pinned';
import { gradientNoise } from './noise.js';

/** Where the vehicle is: its origin (the track centre at rail level) and its forward and up directions. */
export interface VehiclePose {
  readonly position: ArrayLike<number>;
  readonly forward: ArrayLike<number>;
  readonly up: ArrayLike<number>;
  /**
   * The vehicle's own velocity (m/s) and acceleration (m/s^2) in the world, from the simulation that moves it (a
   * RailConsist's run). Given both, the ride reads them instead of differencing positions 1/60 s apart.
   */
  readonly velocity?: ArrayLike<number>;
  readonly acceleration?: ArrayLike<number>;
}

/** Settings of a {@link VehicleRide}. */
export interface RideOptions {
  /** The vehicle at `time` seconds, 0 or more. Give a smooth path (a spline, a physics car): its accelerations matter. */
  vehicle: (time: number) => VehiclePose;
  /** Car-body roll out of a curve per unit of lateral acceleration over g, 0 to 1. Default 0.225. */
  rollCoefficient?: number;
  /** Car-body pitch forward per unit of braking over g, 0 to 1. Default 0.0106. */
  pitchCoefficient?: number;
  /** Natural frequency of the car body's roll and pitch on its springs, hertz, 0.2 to 5. Default 1. */
  bodyFrequency?: number;
  /** Damping ratio of the body's roll and pitch, 0.05 to 2. Default 0.2. */
  bodyDamping?: number;
  /** EN 12299 mean comfort index of the track's vibration at `ratedSpeed`, 0 to 6. 0 turns it off. Default 1.5. */
  comfort?: number;
  /** Speed in m/s at which the vibration reaches `comfort`; it scales with speed. Above 0. Default 15. */
  ratedSpeed?: number;
  /** 'standing' sways with starts and stops; 'seated' is held by the seat. Default 'standing'. */
  rider?: 'standing' | 'seated';
  /** The rider's stature in metres, above 0 and below 3. Default 1.75. */
  stature?: number;
  /** The same seed gives the same vibration. Default 0. */
  seed?: number;
}

const STEP = 1 / 240;
/** Seconds either side for the vehicle's velocity and acceleration. */
const DIFF = 1 / 60;
const G = 9.80665;
/** Root mean square of `gradientNoise` over its unit amplitude, measured over 10^7 samples. */
const NOISE_RMS = 0.28;
const DELAY = Math.round(0.132 / STEP);
const STIFFNESS = 1.578;
const DAMPING = 0.527;

/**
 * A rail vehicle's ride, for whatever it carries. Call {@link VehicleRide.at} with the time, then place points of the
 * car in the world with {@link VehicleRide.toWorld} and the rider's eye with {@link VehicleRide.eye}. Local points are in
 * the vehicle's model space as glTF has it, metres from its origin: +z forward (its front), +y up, +x to its left.
 */
export class VehicleRide {
  /** The car body's frame in the world at the last `at`: origin and unit axes. */
  readonly origin = new Float64Array(3);
  readonly right = new Float64Array(3);
  readonly up = new Float64Array(3);
  readonly forward = new Float64Array(3);
  /** Gravity as felt in the car body on its model axes `[x, y, z]` (left, up, forward), m/s^2: g less acceleration. */
  readonly gravity = new Float64Array(3);
  /** Car-body roll out of the curve and pitch forward, radians, relative to the track. */
  roll = 0;
  pitch = 0;
  /** The standing rider's forward lean relative to the car floor, radians. */
  lean = 0;
  /** Vehicle speed, m/s. */
  speed = 0;
  private readonly vehicle: (time: number) => VehiclePose;
  private readonly rollCoefficient: number;
  private readonly pitchCoefficient: number;
  private readonly omega: number;
  private readonly zeta: number;
  private readonly comfort: number;
  private readonly rated: number;
  private readonly standing: boolean;
  private readonly seed: number;
  private readonly eyeHeight: number;
  /** Centre of mass height over g, s^2. */
  private readonly inertia: number;
  /** Grid state: time, roll, roll rate, pitch, pitch rate, lean, lean rate, felt forward over g. */
  private readonly state = new Float64Array(8);
  private readonly scratch = new Float64Array(8);
  /** The last DELAY steps' lean, lean rate and felt forward over g, oldest at `head`. */
  private readonly history = new Float64Array(DELAY * 3);
  private head = 0;
  private started = false;
  private readonly p = [new Float64Array(3), new Float64Array(3), new Float64Array(3)];
  private readonly basis = new Float64Array(9);
  /** Felt lateral and forward over g, and speed, of the last kinematics read. */
  private readonly felt = new Float64Array(3);
  /** The vehicle's specific force (acceleration less gravity) in the world, m/s^2. */
  private readonly force = new Float64Array(3);
  private readonly ankle: number;
  /** @throws RangeError for a missing vehicle or an option out of range. */
  constructor(options: RideOptions) {
    const {
      vehicle,
      rollCoefficient = 0.225,
      pitchCoefficient = 0.0106,
      bodyFrequency = 1,
      bodyDamping = 0.2,
      comfort = 1.5,
      ratedSpeed = 15,
      rider = 'standing',
      stature = 1.75,
      seed = 0,
    } = options ?? ({} as RideOptions);
    if (typeof vehicle !== 'function') throw new RangeError('Invalid ride; pass vehicle, a function of time');
    if (
      !(rollCoefficient >= 0 && rollCoefficient <= 1) ||
      !(pitchCoefficient >= 0 && pitchCoefficient <= 1) ||
      !(bodyFrequency >= 0.2 && bodyFrequency <= 5) ||
      !(bodyDamping >= 0.05 && bodyDamping <= 2) ||
      !(comfort >= 0 && comfort <= 6) ||
      !(ratedSpeed > 0 && ratedSpeed < Infinity) ||
      (rider !== 'standing' && rider !== 'seated') ||
      !(stature > 0 && stature < 3) ||
      !Number.isFinite(seed)
    )
      throw new RangeError(
        'Invalid ride options; pass coefficients from 0 to 1, a bodyFrequency of 0.2 to 5 Hz, a bodyDamping of 0.05 to 2, a comfort of 0 to 6, a ratedSpeed above 0, rider standing or seated, a stature below 3 m and a finite seed',
      );
    this.vehicle = vehicle;
    this.rollCoefficient = rollCoefficient;
    this.pitchCoefficient = pitchCoefficient;
    this.omega = 2 * Math.PI * bodyFrequency;
    this.zeta = bodyDamping;
    this.comfort = comfort;
    this.rated = ratedSpeed;
    this.standing = rider === 'standing';
    this.seed = seed | 0;
    this.eyeHeight = (0.936 - 0.039) * stature;
    this.ankle = 0.039 * stature;
    this.inertia = ((0.53 - 0.039) * stature) / G;
  }
  /**
   * Moves the ride to `time` seconds, 0 or more, and updates the frame, `gravity`, `roll`, `pitch` and `lean`. An earlier
   * time replays from the start. @throws RangeError for a bad time or a vehicle pose that is not finite.
   */
  at(time: number): this {
    if (!(time >= 0 && time < Infinity)) throw new RangeError('Invalid ride time; pass 0 or more seconds');
    const s = this.state;
    if (!this.started || time < s[0]) this.restart();
    while (s[0] + STEP <= time) this.step(s, STEP, true);
    const c = this.scratch;
    c.set(s);
    if (time > c[0]) this.step(c, time - c[0], false);
    this.frame(c);
    return this;
  }
  /** A point of the car body in its model space (+x left, +y up, +z forward), in the world at the last `at`. */
  toWorld(local: ArrayLike<number>, out = new Float64Array(3)): Float64Array {
    const { origin: o, right: r, up: u, forward: f } = this,
      x = local[0],
      y = local[1],
      z = local[2];
    // +x is the left: minus right. Read first, so `out` may be `local`.
    for (let i = 0; i < 3; i++) out[i] = o[i] - r[i] * x + u[i] * y + f[i] * z;
    return out;
  }
  /**
   * The rider's eye in the world: `feet` is where the rider stands on the floor, in the model space; the eye
   * is above it at stature, leaning with the rider. A seated rider's eye does not lean.
   */
  eye(feet: ArrayLike<number>, out = new Float64Array(3)): Float64Array {
    const lean = this.lean,
      h = this.eyeHeight;
    out[0] = feet[0];
    out[1] = feet[1] + this.ankle + h * cos(lean);
    out[2] = feet[2] + h * sin(lean);
    return this.toWorld(out, out);
  }
  private restart(): void {
    this.started = true;
    this.kinematics(0);
    const s = this.state,
      [lateral, forward] = this.felt;
    s.fill(0);
    s[1] = -this.rollCoefficient * lateral;
    s[3] = -this.pitchCoefficient * forward;
    s[5] = this.standing ? atan(forward) : 0;
    s[7] = forward;
    for (let i = 0; i < DELAY; i++) {
      this.history[i * 3] = s[5];
      this.history[i * 3 + 1] = 0;
      this.history[i * 3 + 2] = forward;
    }
    this.head = 0;
  }
  /** Reads the vehicle around `time`: its unit frame into `basis`, its specific force into `force`, felt lateral and
   * forward over g and speed into `felt`, and its origin at `time` into `p[1]`. */
  private kinematics(time: number): void {
    const [a, b, c] = this.p,
      m = this.basis,
      own = this.vehicle(time),
      given = own?.velocity && own?.acceleration,
      t = given ? time : Math.max(time, DIFF);
    for (let k = given ? 1 : 0; k < (given ? 2 : 3); k++) {
      const pose = k === 1 && t === time ? own : this.vehicle(t + (k - 1) * DIFF);
      for (let i = 0; i < 3; i++) this.p[k][i] = Number(pose?.position?.[i]);
      if (k === 1)
        for (let i = 0; i < 3; i++) {
          m[6 + i] = Number(pose?.forward?.[i]);
          m[3 + i] = Number(pose?.up?.[i]);
        }
    }
    const fl = Math.hypot(m[6], m[7], m[8]);
    for (let i = 6; i < 9; i++) m[i] /= fl;
    const d = m[3] * m[6] + m[4] * m[7] + m[5] * m[8];
    for (let i = 0; i < 3; i++) m[3 + i] -= d * m[6 + i];
    const ul = Math.hypot(m[3], m[4], m[5]);
    for (let i = 3; i < 6; i++) m[i] /= ul;
    // right = forward x up
    m[0] = m[7] * m[5] - m[8] * m[4];
    m[1] = m[8] * m[3] - m[6] * m[5];
    m[2] = m[6] * m[4] - m[7] * m[3];
    let lateral = 0,
      forward = 0,
      speed = 0;
    for (let i = 0; i < 3; i++) {
      // Specific force: acceleration less gravity (world y up), the vehicle's own or by central differences.
      const f = (given ? Number(own.acceleration![i]) : (a[i] - 2 * b[i] + c[i]) / (DIFF * DIFF)) + (i === 1 ? G : 0);
      this.force[i] = f;
      lateral += f * m[i];
      forward += f * m[6 + i];
      speed += (given ? Number(own.velocity![i]) : (c[i] - a[i]) / (2 * DIFF)) ** 2;
    }
    if (time !== t) for (let i = 0; i < 3; i++) b[i] = Number(own?.position?.[i]);
    if (!(fl > 0 && ul > 0) || ![...m, ...b, lateral, forward, speed].every(Number.isFinite))
      throw new RangeError('Invalid vehicle pose; return a finite position and non-parallel forward and up');
    this.felt[0] = lateral / G;
    this.felt[1] = forward / G;
    this.felt[2] = Math.sqrt(speed);
  }
  /** Moves the grid state `s` on by `dt`; the rider's delay line moves only when `record`. */
  private step(s: Float64Array, dt: number, record: boolean): void {
    this.kinematics(s[0]);
    const [lateral, forward] = this.felt,
      w = this.omega,
      z = this.zeta;
    // Car body: second order towards its quasi-static roll and pitch (semi-implicit Euler).
    s[2] += (w * w * (-this.rollCoefficient * lateral - s[1]) - 2 * z * w * s[2]) * dt;
    s[1] += s[2] * dt;
    s[4] += (w * w * (-this.pitchCoefficient * forward - s[3]) - 2 * z * w * s[4]) * dt;
    s[3] += s[4] * dt;
    if (this.standing) {
      const k = this.head * 3,
        old = this.history,
        // Gravity and the felt push tip the body (zero along the felt gravity, at atan(a / g)); the delayed control
        // holds it there (Peterka 2002), all over m g h.
        torque = sin(s[5]) - forward * cos(s[5]) - STIFFNESS * (old[k] - atan(old[k + 2])) - DAMPING * old[k + 1];
      s[6] += (torque / this.inertia) * dt;
      s[5] += s[6] * dt;
      if (record) {
        old[k] = s[5];
        old[k + 1] = s[6];
        old[k + 2] = forward;
        this.head = (this.head + 1) % DELAY;
      }
    }
    s[7] = forward;
    s[0] += dt;
  }
  /** Writes the public frame from state `s` at its time. */
  private frame(s: Float64Array): void {
    this.kinematics(s[0]);
    const m = this.basis,
      roll = s[1],
      pitch = s[3],
      cr = cos(roll),
      sr = sin(roll),
      cp = cos(pitch),
      sp = sin(pitch);
    this.roll = roll;
    this.pitch = pitch;
    this.lean = s[5];
    this.speed = this.felt[2];
    for (let i = 0; i < 3; i++) {
      // Roll about forward (up leans to the right), then pitch about the rolled right (up leans forward).
      const r = m[i] * cr - m[3 + i] * sr,
        u = m[3 + i] * cr + m[i] * sr,
        f = m[6 + i];
      this.right[i] = r;
      this.up[i] = u * cp + f * sp;
      this.forward[i] = f * cp - u * sp;
    }
    // Vibration: displacement rms a / (2 pi f)^2 at 1 Hz, each axis carrying half the comfort index's power.
    const rms = ((this.comfort / (6 * Math.SQRT2)) * Math.min(this.speed / this.rated, 1e3)) / (2 * Math.PI) ** 2,
      amplitude = rms / NOISE_RMS,
      x = amplitude * gradientNoise(s[0] * 2, this.seed),
      y = amplitude * gradientNoise(s[0] * 2, this.seed ^ 0x5bd1e995);
    for (let i = 0; i < 3; i++) this.origin[i] = this.p[1][i] + this.right[i] * x + this.up[i] * y;
    // Felt gravity in the body: the specific force, reversed, on the body's axes.
    let fx = 0,
      fy = 0,
      fz = 0;
    for (let i = 0; i < 3; i++) {
      fx -= this.force[i] * this.right[i];
      fy += this.force[i] * this.up[i];
      fz += this.force[i] * this.forward[i];
    }
    this.gravity[0] = -fx;
    this.gravity[1] = -fy;
    this.gravity[2] = -fz;
  }
}
