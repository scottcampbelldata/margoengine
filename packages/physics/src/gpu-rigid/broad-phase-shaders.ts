export const GPU_RIGID_GROUP_SIZE = 64;

// Each center occupies one cell. A cell at least as wide as the maximum sphere
// diameter places every potential contact in this cell or one of its neighbors.
function walk(emit: boolean): string {
  return /* wgsl */ `
struct Grid { count: u32, nx: u32, ny: u32, nz: u32 }
@group(0) @binding(0) var<uniform> grid: Grid;
@group(0) @binding(1) var<storage, read> keys: array<u32>;
@group(0) @binding(2) var<storage, read> sortedKeys: array<u32>;
@group(0) @binding(3) var<storage, read> sortedRows: array<u32>;
${
  emit
    ? `@group(0) @binding(4) var<storage, read> offsets: array<u32>;
@group(0) @binding(5) var<storage, read_write> pairs: array<u32>;`
    : `@group(0) @binding(4) var<storage, read_write> counts: array<u32>;
@group(0) @binding(5) var<storage, read_write> receipt: array<atomic<u32>>;`
}

fn lowerBound(key: u32) -> u32 {
  var lo = 0u;
  var hi = grid.count;
  while (lo < hi) {
    let mid = lo + (hi - lo) / 2u;
    if (sortedKeys[mid] < key) {
      lo = mid + 1u;
    } else {
      hi = mid;
    }
  }
  return lo;
}

// The stable radix sort leaves row IDs ascending within every cell. Skip
// preceding owners by binary search, even if millions of pairs are refused.
fn afterOwner(first: u32, last: u32, owner: u32) -> u32 {
  var lo = first;
  var hi = last;
  while (lo < hi) {
    let mid = lo + (hi - lo) / 2u;
    if (sortedRows[mid] <= owner) {
      lo = mid + 1u;
    } else {
      hi = mid;
    }
  }
  return lo;
}

@compute @workgroup_size(${GPU_RIGID_GROUP_SIZE})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let a = gid.x;
  if (a >= grid.count) { return; }
  let key = keys[a];
  let center = vec3i(i32(key % grid.nx), i32((key / grid.nx) % grid.ny), i32((key / grid.nx) / grid.ny));
  let dims = vec3i(i32(grid.nx), i32(grid.ny), i32(grid.nz));
  ${emit ? 'var at = offsets[a];' : 'var at = 0u;'}
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let cell = center + vec3i(x, y, z);
        if (any(cell < vec3i(0)) || any(cell >= dims)) { continue; }
        let neighbor = (u32(cell.z) * grid.ny + u32(cell.y)) * grid.nx + u32(cell.x);
        let last = lowerBound(neighbor + 1u);
        let first = afterOwner(lowerBound(neighbor), last, a);
        ${
          emit
            ? `for (var slot = first; slot < last; slot++) {
          pairs[2u * at] = a;
          pairs[2u * at + 1u] = sortedRows[slot];
          at++;
        }`
            : 'at += last - first;'
        }
      }
    }
  }
  ${
    emit
      ? ''
      : `
  counts[a] = at;
  if (a == 0u) {
    counts[grid.count] = 0u;
    atomicAdd(&receipt[1], 1u);
  } else if (sortedKeys[a] != sortedKeys[a - 1u]) {
    atomicAdd(&receipt[1], 1u);
  }
  atomicAdd(&receipt[2], 1u);`
  }
}`;
}

export const countPairsShader = walk(false);
export const writePairsShader = walk(true);

// The integer exclusive scan can wrap only when the next offset is smaller.
// Check all consecutive offsets, including the extra total row, before scatter.
export const checkOffsetsShader = /* wgsl */ `
struct Range { count: u32 }
@group(0) @binding(0) var<uniform> range: Range;
@group(0) @binding(1) var<storage, read> offsets: array<u32>;
@group(0) @binding(2) var<storage, read_write> receipt: array<atomic<u32>>;

@compute @workgroup_size(${GPU_RIGID_GROUP_SIZE})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= range.count) { return; }
  if (offsets[i + 1u] < offsets[i]) { atomicStore(&receipt[3], 1u); }
  if (i == 0u) { atomicStore(&receipt[0], offsets[range.count]); }
}`;
