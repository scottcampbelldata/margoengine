/** An embedding medium a part may pass into (packages/blender/FORMAT.md, "Embedding media"). */
export type EmbedMedium =
  | 'ground'
  | 'ballast'
  | 'gravel'
  | 'sand'
  | 'mud'
  | 'snow'
  | 'water'
  | 'foliage'
  | 'upholstery'
  | 'cloth';
/** The embedding media and the deepest any part may sit in each, in metres. */
export const EMBED_MEDIA: Readonly<Record<EmbedMedium, number>>;
/** The medium a glTF material name draws, from its words (`Moquette_red` is upholstery), or undefined. */
export function mediumOfMaterialName(name: unknown): EmbedMedium | undefined;
/** What a node declares about embedding: its medium (or its materials' one medium), the media it passes into, its own depth bound. */
export interface EmbedDeclaration {
  readonly medium?: EmbedMedium;
  readonly into?: readonly EmbedMedium[];
  readonly depth?: number;
}
export function embedOf(doc: unknown, index: number): EmbedDeclaration;
