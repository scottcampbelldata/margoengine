// A module that lost a declaration in a refactor (tests/film-undeclared-names.test.js).
import { carACentre } from './elsewhere.js';
export const walls = (consist) => carACentre(consist);
export const offset = (z) => z - centreA;
// KB-FILM-CLAMPREF1: a name only re-exported is no binding in the module.
export { clamp } from './elsewhere.js';
export const ease = (t) => clamp(t);
