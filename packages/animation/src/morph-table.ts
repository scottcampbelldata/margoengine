// A primitive's morph deltas kept sparse, stored by vertex (compressed sparse row, Saad 2003 section 3.4): the blend
// is the product of a vertices-by-targets matrix of deltas and the weight vector, and most of that matrix is zero (a
// face target moves a few thousand of a head's vertices). One GPU thread walks its own vertex's entries, in target
// order, as Bell and Garland's CSR scalar kernel does (SC '09); see docs/clean-room.md "Sparse morph targets".

/** One morph attribute's moved rows (ascending file vertices) and their deltas, three floats each. */
export interface MorphRows {
  readonly rows: Uint32Array;
  readonly values: Float32Array;
}

/**
 * The table, in the 32-bit words the deformation shader reads. Words 0 to `count` are each vertex's first entry, then
 * the end (row pointers); the entries start at word `header`, a multiple of 4. An entry is `stride` words: the
 * position delta and the target's index (bits, word 3), the normal delta and a zero, and with `stride` 12 the tangent
 * delta and a zero. Float words are Float32 bits.
 */
export interface MorphTable {
  readonly count: number;
  readonly targets: number;
  /** Words per entry: 8 (position and normal) or 12 (with the tangent). */
  readonly stride: 8 | 12;
  readonly header: number;
  readonly words: Uint32Array;
  /** `words` read as floats. */
  readonly floats: Float32Array;
}

/** Words before the entries: one row pointer per vertex and the end, rounded up to a vec4. */
export const morphHeader = (count: number): number => Math.ceil((count + 1) / 4) * 4;

/**
 * Builds the table of `count` vertices from each target's attributes (position, normal, tangent; undefined where the
 * target has none) as `@margoengine/gltf` `sparseAccessor` reads them, rows in the file's vertices. With `vertexMap`
 * (a part of a split primitive) vertex k of the table is the file's vertex `vertexMap[k]`.
 */
export function morphTable(
  attributes: readonly (readonly (MorphRows | undefined)[])[],
  count: number,
  sourceCount: number,
  stride: 8 | 12,
  vertexMap?: Uint32Array,
): MorphTable {
  const targets = attributes.length,
    // Entries per file vertex, then (as row pointers) where each file vertex's start.
    fileRows = new Uint32Array(sourceCount + 1),
    seen = new Int32Array(sourceCount).fill(-1);
  attributes.forEach((list, t) => {
    for (const values of list)
      if (values)
        for (const row of values.rows)
          if (seen[row] !== t) {
            seen[row] = t;
            fileRows[row + 1]++;
          }
  });
  for (let i = 0; i < sourceCount; i++) fileRows[i + 1] += fileRows[i];
  // The file's entries, each vertex's in target order (targets are visited in order).
  const fileEntries = fileRows[sourceCount],
    file = new Uint32Array(fileEntries * stride),
    fileFloats = new Float32Array(file.buffer),
    next = fileRows.slice(0, sourceCount),
    entryOf = new Uint32Array(sourceCount);
  seen.fill(-1);
  attributes.forEach((list, t) =>
    list.forEach((values, k) => {
      if (!values) return;
      const { rows, values: data } = values;
      for (let j = 0; j < rows.length; j++) {
        const row = rows[j];
        if (seen[row] !== t) {
          seen[row] = t;
          entryOf[row] = next[row]++;
          file[entryOf[row] * stride + 3] = t;
        }
        const at = entryOf[row] * stride + k * 4;
        fileFloats[at] = data[j * 3];
        fileFloats[at + 1] = data[j * 3 + 1];
        fileFloats[at + 2] = data[j * 3 + 2];
      }
    }),
  );
  const header = morphHeader(count);
  if (!vertexMap) {
    const words = new Uint32Array(header + file.length);
    words.set(fileRows);
    words.set(file, header);
    return {
      count,
      targets,
      stride,
      header,
      words,
      floats: new Float32Array(words.buffer),
    };
  }
  // A part gathers its vertices' entries from the file's.
  let entries = 0;
  for (let k = 0; k < count; k++) entries += fileRows[vertexMap[k] + 1] - fileRows[vertexMap[k]];
  const words = new Uint32Array(header + entries * stride);
  let at = 0;
  for (let k = 0; k < count; k++) {
    const v = vertexMap[k],
      from = fileRows[v],
      to = fileRows[v + 1];
    words[k] = at;
    words.set(file.subarray(from * stride, to * stride), header + at * stride);
    at += to - from;
  }
  words[count] = at;
  return {
    count,
    targets,
    stride,
    header,
    words,
    floats: new Float32Array(words.buffer),
  };
}
