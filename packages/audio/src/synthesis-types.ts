/** Optional offline sound generator for original, sample-free music and effects. */
export interface SoundProgram {
  /** Render length in seconds. Rounded to the nearest sample. */
  readonly duration: number;
  /** Integer samples per second from 16,000 to 96,000. Default 48,000. */
  readonly sampleRate?: number;
  /** Unsigned 32-bit random seed. Default 1. */
  readonly seed?: number;
  readonly tracks: readonly SoundTrack[];
}

export interface SoundTrack {
  /** Unique name made of letters, numbers, dashes and underscores. */
  readonly id: string;
  /** Linear gain from 0 to 2. Default 1. */
  readonly gain?: number;
  /** Stereo balance from -1 (left) to +1 (right). Default 0. */
  readonly pan?: number;
  readonly events: readonly SoundEvent[];
}

interface SoundTime {
  /** Seconds from the beginning of the program. */
  readonly at: number;
  /** Seconds of output including the release tail. */
  readonly duration: number;
  /** Linear gain from 0 to 2. Default 1. */
  readonly gain?: number;
  /** Stereo position relative to the track, from -1 to +1. Default 0. */
  readonly pan?: number;
}

export interface SoundSpeed {
  /**
   * Seconds from the beginning of this event. First point must be at 0; later points may lie past the event's end (a
   * curve cut short with its event plays up to the end, following the segment that crosses it).
   */
  readonly at: number;
  /** Metres per second for wind or rail, revolutions per minute for a rotor. */
  readonly speed: number;
}

/** A level at a moment of an event, for curves that change over it (a rail's curve squeal, say). */
export interface SoundLevel {
  /** Seconds from the beginning of this event. First point must be at 0; later points may lie past the event's end. */
  readonly at: number;
  /** Level in [0, 1]. Linear between points, held after the last. */
  readonly level: number;
}

/** Struck bodies: `glass` a pane or a cup, `bell` a cast bronze clock bell, `cowbell` a riveted sheet-iron bell. */
export type SoundMaterial = 'steel' | 'rubber' | 'wood' | 'stone' | 'glass' | 'bell' | 'cowbell';

/** What a footstep lands on. `gravel` and `snow` crunch with many grain contacts; the rest ring a short modal body. */
export type SoundSurface = 'gravel' | 'snow' | 'wood' | 'stone' | 'metal';

export type SoundEvent = SoundTime &
  (
    | {
        readonly kind: 'impact';
        readonly material: SoundMaterial;
        /** Normalized hit strength in [0, 1]. Default 0.8. */
        readonly strength?: number;
        /** Effective force-pulse length in seconds. Default follows the material. */
        readonly contact?: number;
      }
    | {
        readonly kind: 'rotor';
        readonly blades: number;
        readonly motion: readonly SoundSpeed[];
        /** Relative amount of tonal blade noise, in [0, 1]. Default 0.35. */
        readonly tone?: number;
      }
    | {
        readonly kind: 'wind';
        readonly motion: readonly SoundSpeed[];
        /** Open exposure in [0, 1]. Default 0.7. Lower values muffle the treble. */
        readonly exposure?: number;
        /** Gust variation in [0, 1]. Default 0.44. */
        readonly gust?: number;
        /** Diameter in metres of a tone-producing obstacle, from 0.004 to 2. Default: open wind. */
        readonly edgeDiameter?: number;
      }
    | {
        readonly kind: 'rail';
        readonly motion: readonly SoundSpeed[];
        /** Effective wheel radius in metres. Default 0.46. */
        readonly wheelRadius?: number;
        /** Joint separation in metres. Set 0 for continuous welded rail. Default 12.5. */
        readonly jointSpacing?: number;
        /** Axle offsets in metres measured behind the first axle. Default [0, 2.5, 12.6, 15.1]. */
        readonly axles?: readonly number[];
        /** Curve squeal level in [0, 1], or a level curve over the event (by the track's curvature). Default 0. */
        readonly squeal?: number | readonly SoundLevel[];
      }
    | {
        readonly kind: 'motor';
        /** Motor shaft speed in revolutions per minute. */
        readonly motion: readonly SoundSpeed[];
        /** Teeth on the pinion: the gear-mesh whine sits at shaft revolutions a second times this. Default 17. */
        readonly teeth?: number;
        /** Torque the motor gives, in [0, 1]: the whine and the magnetic hum grow with it. Default 0.6. */
        readonly load?: number;
        /** Supply frequency in Hz for an AC commutator motor (16.7 on Swiss lines); 0 for direct current. Default 0. */
        readonly supply?: number;
      }
    | {
        readonly kind: 'water';
        /** Bubbles entrained a second: a few for a fountain's drips, hundreds for a mountain stream. Default 80. */
        readonly rate?: number;
        /** Smallest and largest bubble radius in metres; each rings at about 3 / radius Hz. Default [0.0015, 0.008]. */
        readonly radius?: readonly [number, number];
        /** Broadband wash of the moving surface, in [0, 1]. Default 0.5. */
        readonly flow?: number;
      }
    | {
        readonly kind: 'bird';
        /** Middle pitch of the song in Hz, from 800 to 9,000. Default 4,200. */
        readonly pitch?: number;
        /** Syllables a second within a phrase, from 1 to 30. Default 7. */
        readonly rate?: number;
        /** Syllables in a phrase, from 1 to 40; phrases repeat with pauses over the event. Default 6. */
        readonly notes?: number;
      }
    | {
        readonly kind: 'step';
        readonly surface: SoundSurface;
        /** Normalized footfall strength in [0, 1]. Default 0.7. */
        readonly strength?: number;
      }
    | {
        readonly kind: 'creak';
        /** Stick-slip pulses a second, from 5 to 400. Default 45. */
        readonly rate?: number;
        /** Normalized strength in [0, 1]. Default 0.6. */
        readonly strength?: number;
      }
    | {
        readonly kind: 'pluck' | 'pad';
        /** MIDI 1.0 note number from 24 to 96, with A4 = 69. */
        readonly note: number;
        /** Note velocity in [0, 1]. Default 0.7. */
        readonly velocity?: number;
        /** Harmonic brightness in [0, 1]. Default 0.45. */
        readonly tone?: number;
      }
  );

export interface SoundRenderOptions {
  /** Include one stereo stem for each track. Default false. */
  readonly stems?: boolean;
  /** Cancellation checkpoint; render in a Worker for cancellation during synchronous DSP. */
  readonly signal?: AbortSignal;
}

export interface RenderedSound {
  readonly sampleRate: number;
  /** Left and right PCM. Linear sums preserve the gain balance and may exceed full scale. */
  readonly channels: [Float32Array, Float32Array];
  /** Unmastered stereo track buffers, present when requested. */
  readonly stems?: Readonly<Record<string, [Float32Array, Float32Array]>>;
}
