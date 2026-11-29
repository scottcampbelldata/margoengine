import { MargoError } from '@margoengine/math/errors';
import { cos, sin } from '@margoengine/math/pinned';

/** Parameters for a non-bulbous wedge-shaped bow with negligible rake and flare. */
export interface ShipFoamWaterline {
  /** The design draft at the bow, m. */
  readonly draft: number;
  /** Half the waterline's entrance angle at the stem, degrees in (0, 90]. */
  readonly entrance: number;
}

/**
 * Bow-wave geometry for steady relative motion through calm water, used to place the bow foam source.
 * Noblesse et al., Ship bow waves (2013), equations 6b, 8 and 10, https://doi.org/10.1016/S1001-6058(11)60388-1.
 * An overturning sheet can still generate foam where it hits the water. The regime gives no optical brightness or decay.
 */
export function shipBowWaterline(
  speed: number,
  gravity: number,
  shape: ShipFoamWaterline,
): {
  regime: 'still' | 'overturning' | 'unsteady';
  /** Crest height above mean water, m. */
  height: number;
  /** Distance aft from the stem, m. The overturning-wave formula is a placement estimate in the unsteady regime. */
  crestDistance: number;
} {
  const draft = shape?.draft;
  const entrance = shape?.entrance;
  if (
    !(speed >= 0 && Number.isFinite(speed) && gravity > 0 && Number.isFinite(gravity)) ||
    !(draft > 0 && Number.isFinite(draft) && entrance > 0 && entrance <= 90)
  )
    throw new MargoError(
      'unsupported',
      'Pass a finite nonnegative water-relative speed, positive gravity and draft, and a half entrance angle above 0 and at most 90 degrees. See https://margoengine.com/errors#sea-foam',
    );
  if (speed === 0) return { regime: 'still', height: 0, crestDistance: 0 };

  const angle = (entrance * Math.PI) / 180;
  const cosine = entrance === 90 ? 0 : cos(angle);
  const cosineSquared = cosine * cosine;
  const cosineFourth = cosineSquared * cosineSquared;
  const froude = speed / (Math.sqrt(gravity) * Math.sqrt(draft));
  const head = (speed / gravity) * speed;
  const crestDistance = (head / (1 + froude)) * (1.1 * cosineFourth * cosineFourth);
  if (!Number.isFinite(froude) || !Number.isFinite(head) || !Number.isFinite(crestDistance))
    throw new MargoError(
      'unsupported',
      'The bow wave scale exceeds the numeric range. Pass speed, draft and gravity at the scale of a ship. See https://margoengine.com/errors#sea-foam',
    );
  // Compare the uncapped height with the Bernoulli limit before dividing by cos², including a square entry.
  const numerator = 2.2 * sin(angle);
  const denominator = (1 + froude) * cosineSquared;
  const unsteady = numerator > 0.5 * denominator;
  return {
    regime: unsteady ? 'unsteady' : 'overturning',
    height: head * (unsteady ? 0.5 : numerator / denominator),
    crestDistance,
  };
}
