// The implicit elastic solve of a structure's rigid elements and face springs (`ElasticStructure`), which StructureSolver
// steps its intact elements by. Its own entry, so a world without a structure does not carry it.
export {
  ElasticStructure,
  type ElasticElement,
  type ElasticOptions,
  type ElasticSpring,
} from '../structure/elastic.js';
