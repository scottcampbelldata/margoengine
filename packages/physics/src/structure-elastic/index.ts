// The implicit elastic solve of a structure's rigid elements and face springs (`ElasticStructure`), which StructureSolver
// steps its intact elements by. Its own entry, so a world without a structure does not carry it.
export {
  ElasticBodies,
  type ElasticElement,
  type ElasticFace,
  type ElasticOptions,
  type ElasticSpring,
  ElasticStructure,
  type ElasticWork,
  faceStiffness,
} from '../structure/elastic.js';
