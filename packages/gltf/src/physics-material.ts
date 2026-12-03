import type { CombineRule } from '@margoengine/physics';

export interface PhysicsMaterialDocument {
  staticFriction?: number;
  dynamicFriction?: number;
  restitution?: number;
  frictionCombine?: string;
  restitutionCombine?: string;
}

// KHR_physics_rigid_bodies schema defaults. Margo uses one Coulomb friction coefficient.
export function physicsMaterial(materials: PhysicsMaterialDocument[], index: number) {
  const m = materials[index];
  if (!Number.isSafeInteger(index) || !m)
    throw new TypeError('Invalid KHR_physics_rigid_bodies physicsMaterial; re-export the model with a valid material');
  const combine = (rule: string): CombineRule =>
    (rule === 'minimum' ? 'min' : rule === 'maximum' ? 'max' : rule) as CombineRule;
  return {
    friction: m.dynamicFriction ?? 0.6,
    restitution: m.restitution ?? 0,
    ...(m.frictionCombine ? { frictionCombine: combine(m.frictionCombine) } : {}),
    ...(m.restitutionCombine ? { restitutionCombine: combine(m.restitutionCombine) } : {}),
  };
}
