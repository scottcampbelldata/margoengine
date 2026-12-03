// Model contact certificates cast from 2 mm behind the drawn vertex to 3 mm beyond it.
export const contactWitnessDistance = 0.005;

export function contactWitnessOrigin(positions, vertex, direction) {
  return direction.map((component, axis) => positions[3 * vertex + axis] - 0.002 * component);
}

export function contactWitnessFacesSource(normal, direction) {
  return normal.reduce((dot, component, axis) => dot + component * direction[axis], 0) < -0.5;
}
