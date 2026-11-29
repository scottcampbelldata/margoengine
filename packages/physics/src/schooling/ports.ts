import { SWIM_WAKE_FIELD } from '../life/wake.js';
import type { FieldDescriptor } from '../world/solver.js';

/**
 * The medium's side of a point-mass school's momentum: one `SWIM_WAKE_LAYOUT` row per member, [x,y,z, Ix,Iy,Iz,
 * radius, 1], the impulse (N s) the member's thrust and drag put into the water or air over the tick, which is minus
 * the member's own momentum change less any body contact. A reader of the swimming wake format takes it as it is.
 */
export const SCHOOL_WAKE_FIELD: FieldDescriptor = Object.freeze({
  ...SWIM_WAKE_FIELD,
  name: 'schoolWakeImpulse',
  quantity: 'position, medium impulse of thrust and drag, smoothing radius and immersed fraction',
});

/** Layout version of the school ports. Kinematics rows are six f64 words. Intent rows are three f64 words. */
export const SCHOOL_LAYOUT = 1;
/** School member input for an intent-only solver. Rows are x, y, z, vx, vy, vz in the writer's cell. */
export const SCHOOL_KINEMATICS_FIELD: FieldDescriptor = Object.freeze({
  name: 'schoolKinematics',
  kind: 'particleSet',
  centring: 'particle',
  quantity: 'position and linear velocity',
  unit: 'm, m/s',
});
/** Predators: rows are x, y, z, vx, vy, vz in the writer's cell. */
export const SCHOOL_PREDATORS_FIELD: FieldDescriptor = Object.freeze({
  ...SCHOOL_KINEMATICS_FIELD,
  name: 'schoolPredators',
});
/** Desired medium-relative velocity, three f64 words per member in input row order. */
export const SCHOOL_INTENT_FIELD: FieldDescriptor = Object.freeze({
  name: 'schoolIntent',
  kind: 'particleSet',
  centring: 'particle',
  quantity: 'velocity',
  unit: 'm/s',
});
