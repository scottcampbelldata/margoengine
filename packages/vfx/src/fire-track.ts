/// <reference lib="esnext.disposable" preserve="true" />
// Fires on a film clock: a fire made when its flames rise, sized and stood on the ground every film second, put out when
// they go, so a seek in any order (back before it caught included) shows the fire that second has; and the options of a
// burning bed's fire at a second of its burn (`burningBed` of ./flame).
import { MargoError } from '@margoengine/math/errors';
import type { BurningBed } from '@margoengine/vfx/flame';

type Vec3 = readonly [number, number, number];

/** What a {@link FireTrack} needs of the fires it keeps: a `Fire` of @margoengine/vfx/fire, or any like it. */
export interface TrackableFire {
  setLength(length: number): unknown;
  setPosition(position: Vec3): unknown;
  dispose(): void;
}

/** What should burn at a film second: at least its flames' length, metres, and the foot's place on the ground. */
export interface FireMoment {
  readonly flameLength: number;
  readonly position: Vec3;
}

/**
 * One fire kept in step with a film second. `step(options)` takes what should burn that second (undefined for nothing):
 * it makes the fire with `make` when they first come, sizes it to their `flameLength` and stands it at their `position`
 * (the ground as it is that second) while they last, and puts it out when they go. Seeking back before the fire caught
 * puts it out; seeking forward again makes it anew.
 * @example
 * import { Fire } from '@margoengine/vfx/fire';
 * import { FireTrack, bedFire } from '@margoengine/vfx/fire-track';
 * import { burningBed, INCENDIARY_4LB } from '@margoengine/vfx/flame';
 *
 * const bed = burningBed({ ...INCENDIARY_4LB, fuel: 1000 * INCENDIARY_4LB.itemMass, area: 50, spread: 5 });
 * const track = new FireTrack((options) => Fire.attach(engine, options));
 * // Every frame, at film second t: the bed caught at film second 10.
 * track.step(bedFire(bed, { position: [0, 0, 0], since: t - 10 }));
 */
export class FireTrack<F extends TrackableFire, O extends FireMoment = FireMoment> {
  #fire: F | undefined;
  #disposed = false;
  /** @param make - makes the fire for the first options that come (called again after each put-out). */
  constructor(private readonly make: (options: O) => F) {
    if (typeof make !== 'function')
      throw new MargoError('unsupported', 'A FireTrack needs a function that makes its fire; pass one.');
  }
  /** The fire burning now, or undefined. */
  get fire(): F | undefined {
    return this.#fire;
  }
  /** Brings the fire to the film second whose options are `options` (undefined: nothing burns). Returns the fire. */
  step(options: O | undefined): F | undefined {
    if (this.#disposed) throw new MargoError('disposed', 'This FireTrack is disposed; make a new one.');
    if (!options) {
      this.#fire?.dispose();
      this.#fire = undefined;
      return undefined;
    }
    if (
      !(
        Number.isFinite(options.flameLength) &&
        options.position?.length === 3 &&
        options.position.every(Number.isFinite)
      )
    )
      throw new MargoError('unsupported', 'A fire moment needs a finite flameLength and a finite [x, y, z] position.');
    if (!this.#fire) this.#fire = this.make(options);
    else {
      this.#fire.setLength(options.flameLength);
      this.#fire.setPosition(options.position);
    }
    return this.#fire;
  }
  /** Puts the fire out and ends the track. */
  dispose(): void {
    this.#fire?.dispose();
    this.#fire = undefined;
    this.#disposed = true;
  }
  [Symbol.dispose](): void {
    this.dispose();
  }
}

/** Options of {@link bedFire}. */
export interface BedFireOptions {
  /** The bed's centre on the ground that second, [x, y, z] m. */
  readonly position: Vec3;
  /** Seconds since the bed's first piece caught (negative before). */
  readonly since: number;
  /** The wind the flames lean in and the smoke drifts with, [x, z] m/s. Default none. */
  readonly wind?: readonly [number, number];
  /** The smoke's colour, linear RGB 0 to 1. Default the Smoke's own. */
  readonly smokeColor?: Vec3;
  /** The smoke's puff sizes as the smallest's share of the largest, 0 to 1. Default the Smoke's own. */
  readonly smokeSizes?: number;
}

/** The `Fire` options {@link bedFire} gives. */
export interface BedFireMoment extends FireMoment {
  readonly width: number;
  readonly breadth: number;
  readonly wind?: readonly [number, number];
  readonly smoke: { readonly prewarm: number; readonly color?: Vec3; readonly sizeRange?: number };
}

/**
 * The `Fire` options of a burning bed `since` seconds after it caught: its flames that second (`bed.flameLength`) over
 * its diameter, leaning in `wind`, with its smoke grown since it caught. Undefined while the bed has no flame above it
 * (before enough pieces have caught, and once they are out): the {@link FireTrack} then puts its fire out.
 * @throws MargoError (`unsupported`) for a position or time that is not finite.
 */
export function bedFire(bed: BurningBed, options: BedFireOptions): BedFireMoment | undefined {
  const { position, since } = options;
  if (!(position?.length === 3 && position.every(Number.isFinite) && Number.isFinite(since)))
    throw new MargoError('unsupported', 'bedFire needs a finite [x, y, z] position and a finite time since it caught.');
  const flameLength = bed.flameLength(since);
  if (!(flameLength >= 0.05)) return undefined;
  return {
    position: [position[0], position[1], position[2]],
    flameLength,
    width: bed.diameter,
    breadth: bed.diameter,
    ...(options.wind ? { wind: [options.wind[0], options.wind[1]] as const } : {}),
    smoke: {
      prewarm: since,
      ...(options.smokeColor ? { color: [...options.smokeColor] as unknown as Vec3 } : {}),
      ...(options.smokeSizes !== undefined ? { sizeRange: options.smokeSizes } : {}),
    },
  };
}
