// eyeRegion: the skin sheet, caruncle, conjunctiva, meniscus, lashes and brow hairs about one eye; its blink, mirror and
// scale; the lid fits for eye(); and eyeRegionSkinMaps' relief, which must keep its slope at any resolution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { eyeRegion, eyeRegionFov, eyeRegionSkinMaps, eyeballGeometry } from '../dist/eye-region.js';

const finite = (a) => a.every(Number.isFinite);
const meanZ = (n) => {
  let s = 0;
  for (let i = 2; i < n.length; i += 3) s += n[i];
  return s / (n.length / 3);
};

test('every part is finite, faces out of the face, and the lashes and brows have their counts', () => {
  const r = eyeRegion();
  for (const g of [r.skin, r.caruncle, r.conjunctiva, r.meniscus, r.lashes, r.brows]) {
    assert.ok(finite(g.positions) && finite(g.normals), 'finite');
    assert.equal(g.positions.length, g.normals.length);
    assert.equal(g.uvs.length / 2, g.positions.length / 3);
    assert.ok(Math.max(...g.indices) < g.positions.length / 3);
  }
  assert.ok(meanZ(r.skin.normals) > 0.5, 'the skin faces forward');
  // Lashes and brow hairs are 3-sided tubes of 8 and 5 rings.
  assert.equal(r.lashes.positions.length / 3, (142 + 78) * 8 * 3);
  assert.equal(r.brows.positions.length / 3, 960 * 5 * 3);
  const none = eyeRegion({ lashes: 0, lowerLashes: 0, brows: 0 });
  assert.equal(none.lashes.positions.length, 0);
  assert.equal(none.brows.positions.length, 0);
});

test('a blink closes the lids, the gaze lifts them, and the lid heights follow for eye()', () => {
  const r = eyeRegion(),
    open = r.lidHeight - r.lowerLidHeight;
  // An open fissure about 9 to 10 mm high on a 12 mm ball.
  assert.ok(open > 0.7 && open < 0.95, `open ${open * 12} mm`);
  assert.ok(Math.abs(r.lidHeight - r.lid.height) < 0.03, 'the fit passes through the open margin');
  r.pose({ blink: 1 });
  assert.ok(r.lidHeight - r.lowerLidHeight < 0.02, `closed gap ${(r.lidHeight - r.lowerLidHeight) * 12} mm`);
  r.pose({ gaze: 0.3 });
  assert.ok(r.lidHeight > r.lid.height + 0.05, 'looking up lifts the upper lid');
  assert.throws(() => r.pose({ blink: 1.2 }), RangeError);
  assert.throws(() => r.pose({ lag: 0.5 }), RangeError);
});

test('the right eye mirrors the left and still faces out; radius scales everything', () => {
  const left = eyeRegion(),
    right = eyeRegion({ side: 'right' }),
    big = eyeRegion({ radius: 0.024 });
  for (let i = 0; i < left.skin.positions.length; i += 3) {
    assert.ok(Math.abs(right.skin.positions[i] + left.skin.positions[i]) < 1e-7);
    assert.ok(Math.abs(big.skin.positions[i + 1] - 2 * left.skin.positions[i + 1]) < 1e-7);
  }
  assert.ok(meanZ(right.skin.normals) > 0.5, 'mirrored triangles still face forward');
  assert.ok(Math.abs(right.lid.tilt + left.lid.tilt) < 1e-6, 'the fit mirrors too');
  assert.ok(Math.abs(right.lid.height - left.lid.height) < 1e-6);
});

test('brow hairs ride the skin: a pose moves each hair root as the skin under it moves', () => {
  const r = eyeRegion({ lashes: 0, lowerLashes: 0 }),
    hairs = Float32Array.from(r.brows.positions),
    skin = Float32Array.from(r.skin.positions);
  r.pose({ blink: 1, gaze: 0.2 });
  let worst = 0,
    most = 0;
  // Every hair's first ring (3 vertices of 15), checked against the nearest skin vertex before the pose.
  for (let h = 0; h < hairs.length / 45; h += 7) {
    const o = h * 45;
    let best = Infinity,
      at = 0;
    for (let s = 0; s < skin.length; s += 3) {
      const d = (skin[s] - hairs[o]) ** 2 + (skin[s + 1] - hairs[o + 1]) ** 2 + (skin[s + 2] - hairs[o + 2]) ** 2;
      if (d < best) (best = d), (at = s);
    }
    for (let c = 0; c < 3; c++) {
      const hairMove = r.brows.positions[o + c] - hairs[o + c],
        skinMove = r.skin.positions[at + c] - skin[at + c];
      worst = Math.max(worst, Math.abs(hairMove - skinMove));
      most = Math.max(most, Math.abs(skinMove));
    }
    assert.ok(hairs[o + 1] > 0.003, 'brow hairs sit above the eye');
  }
  assert.ok(most > 1e-4, 'the brow skin moves in this pose');
  assert.ok(worst < Math.max(2e-4, most * 0.35), `hair roots left the skin by ${worst * 1000} mm of ${most * 1000} mm`);
});

test('eyeRegionSkinMaps keeps its relief at any resolution and puts the wet margin smoother than the skin', () => {
  const slope = (n, maps) => {
    const d = maps.normalMap.source.data;
    let s = 0;
    for (let y = Math.floor(n * 0.5); y < Math.floor(n * 0.8); y++)
      for (let x = 0; x < n; x++) s += Math.abs(d[(y * n + x) * 4] - 127.5);
    return s / (n * Math.floor(n * 0.3));
  };
  // From 512 up the relief is band-limited to a 512 texel's footprint, so a finer map draws the same relief: unfiltered,
  // 1024 came out 1.44 times as steep as 512 and the skin read as plaster.
  const a = eyeRegionSkinMaps({ resolution: 256 }),
    b = eyeRegionSkinMaps({ resolution: 512 }),
    c = eyeRegionSkinMaps({ resolution: 1024 }),
    d = eyeRegionSkinMaps({ resolution: 2048 });
  for (const [n, maps] of [
    [1024, c],
    [2048, d],
  ]) {
    const ratio = slope(n, maps) / slope(512, b);
    assert.ok(ratio > 0.85 && ratio < 1.15, `slope ratio ${n} to 512: ${ratio}`);
  }
  const rough = a.roughnessMap.source.data,
    at = (v) => rough[(Math.floor(v * 256) * 256 + 64) * 4];
  assert.ok(at(0.135) < at(0.6), 'the wet margin is smoother than the face');
  assert.throws(() => eyeRegionSkinMaps({ resolution: 300 }), RangeError);
});

test('eyeballGeometry puts the cornea pole at v 0 on +z', () => {
  const g = eyeballGeometry(0.012, 16, 8);
  assert.ok(Math.abs(g.positions[2] - 0.012) < 1e-9);
  assert.equal(g.uvs[1], 0);
  assert.throws(() => eyeballGeometry(0.012, 4, 8), RangeError);
});

test("the skin's second UVs hold the resting face, unchanged by a pose, and match eye()'s sclera layout on the ball", () => {
  const r = eyeRegion(),
    rest = Float32Array.from(r.skin.uvs1);
  assert.equal(rest.length, (r.skin.positions.length / 3) * 2);
  for (let k = 0; k < 30; k++) assert.equal(rest[k * 2], r.skin.positions[k * 3]);
  r.pose({ blink: 1, gaze: 0.3 });
  assert.deepEqual(r.skin.uvs1, rest, 'a pose moves the skin, not where its pores sit');
  assert.ok(!('uvs1' in r.lashes), 'only the skin has them');
  const right = eyeRegion({ side: 'right' });
  assert.ok(Math.abs(right.skin.uvs1[0] + rest[0]) < 1e-9);
  // eyeballGeometry's UVs: u = atan2(y, x) / 2 pi round the axis, v = acos(z) / pi, the layout eye() reads scleraMap in.
  const g = eyeballGeometry(1, 32, 16);
  for (let k = 33 * 2; k < 33 * 15; k += 7) {
    const [x, y, z] = g.positions.subarray(k * 3, k * 3 + 3),
      u = (((Math.atan2(y, x) / (2 * Math.PI)) % 1) + 1) % 1,
      du = Math.abs(u - g.uvs[k * 2]);
    assert.ok(Math.min(du, 1 - du) < 1e-6 && Math.abs(Math.acos(z) / Math.PI - g.uvs[k * 2 + 1]) < 1e-6, `vertex ${k}`);
  }
});

test('the baked skin relief is creases only: no plaster of soft pore and grain blobs', () => {
  // Pores and furrows belong to skin({micro}) in real millimetres; baked at map texels they read as plaster, a mean
  // slope of 31 codes on the face. Creases alone stay low.
  const n = 512,
    d = eyeRegionSkinMaps({ resolution: n }).normalMap.source.data;
  let s = 0,
    c = 0;
  for (let y = Math.floor(n * 0.5); y < Math.floor(n * 0.8); y++)
    for (let x = 0; x < n; x++) (s += Math.abs(d[(y * n + x) * 4] - 127.5)), c++;
  assert.ok(s / c < 10, `mean slope ${s / c} codes`);
});

test('poreMap leaves the lids nearly free of pores and gives the cheek most, so pores are not punched evenly everywhere', () => {
  // skin({micro}) drew the same pores at full density over the whole sheet, lids included: they read as identical dark
  // pinholes. Lid skin is the body's thinnest and shows almost none; the cheek carries most.
  const n = 256,
    maps = eyeRegionSkinMaps({ resolution: n }),
    p = maps.poreMap.source.data,
    at = (v, u) => p[(Math.floor(v * n) * n + Math.round(u * n)) * 4] / 255;
  for (const u of [0.25, 0.75]) {
    assert.ok(at(0.28, u) < 0.15, `lid density ${at(0.28, u)}`);
    assert.ok(at(0.75, u) > 0.55, `cheek and brow density ${at(0.75, u)}`);
  }
  assert.equal(at(0.1, 0.5), 0, 'none on the wet margin');
  assert.equal(maps.poreMap.source.width, n);
});

test('lower lashes are 6 to 8 long in the middle, as measured, not short ticks', () => {
  // Thibaut et al. 2010: lower lashes 6 to 8 mm. At 1.4 to 3.5 they drew as evenly spaced black ticks; at up to 7.6,
  // lying down the cheek, as stray hairs. 75 to 80 of them (Na et al. 2006).
  const r = eyeRegion(),
    L = r.lashes.positions,
    per = 8 * 3 * 3,
    lengths = [];
  for (let h = 142; h < 142 + 78; h++) {
    const o = h * per,
      root = [0, 1, 2].map((c) => (L[o + c] + L[o + 3 + c] + L[o + 6 + c]) / 3),
      tip = [0, 1, 2].map((c) => (L[o + per - 9 + c] + L[o + per - 6 + c] + L[o + per - 3 + c]) / 3);
    lengths.push(Math.hypot(root[0] - tip[0], root[1] - tip[1], root[2] - tip[2]) * 1000);
  }
  lengths.sort((a, b) => a - b);
  assert.ok(lengths[39] > 4.8, `median ${lengths[39]} mm`);
  assert.ok(lengths[74] > 6 && lengths[77] < 7.2, `longest ${lengths[74]} to ${lengths[77]} mm`);
});

test('lower lashes stand out from the lid and curve down near the tip, not down the cheek', () => {
  // Pitched down from the root, their tips fell a median 2.98 mm below their roots and the lashes read as stray hairs on
  // the cheek; out first and curving late, a tip falls about 1.8 mm.
  const r = eyeRegion(),
    L = r.lashes.positions,
    per = 8 * 3 * 3,
    drops = [];
  for (let h = 142; h < 142 + 78; h++) {
    const o = h * per,
      rootY = (L[o + 1] + L[o + 4] + L[o + 7]) / 3,
      tipY = (L[o + per - 8] + L[o + per - 5] + L[o + per - 2]) / 3;
    drops.push((rootY - tipY) * 1000);
  }
  drops.sort((a, b) => a - b);
  assert.ok(drops[39] < 2.3, `median drop ${drops[39]} mm`);
  assert.ok(drops[39] > 0.8, 'they still point down');
});

test('lower lashes are finer than the upper and each is aimed its own way, not an even comb', () => {
  // Alike in curl and splay, and as thick as the upper row, they hung as a comb of black strokes: neighbours' directions
  // differed by 0.14 radians at the median and their roots were 0.69 of the upper lashes'.
  const r = eyeRegion(),
    L = r.lashes.positions,
    per = 8 * 3 * 3,
    root = (h) => {
      const o = h * per,
        c = [0, 1].map((k) => (L[o + k] + L[o + 3 + k] + L[o + 6 + k]) / 3);
      return Math.hypot(L[o] - c[0], L[o + 1] - c[1]);
    },
    aim = (h) => {
      const o = h * per,
        m = o + 4 * 9;
      return Math.atan2(L[m + 1] - L[o + 1], L[m] - L[o]);
    },
    mean = (from, to) => {
      let s = 0;
      for (let h = from; h < to; h++) s += root(h);
      return s / (to - from);
    },
    turns = [];
  for (let h = 143; h < 220; h++) turns.push(Math.abs(aim(h) - aim(h - 1)));
  turns.sort((a, b) => a - b);
  assert.ok(turns[turns.length >> 1] > 0.22, `median turn between neighbours ${turns[turns.length >> 1]}`);
  const ratio = mean(142, 220) / mean(0, 142);
  assert.ok(ratio < 0.6, `lower roots ${ratio} of the upper`);
});

// The page built its own follow matrix with the gaze turned the wrong way, so the ball looked down while the lids were
// posed for up (a startled stare) and the other way round: the region now gives the turn that matches its pose.
test('region.turn points the ball where the lids were posed for', () => {
  const region = eyeRegion({ side: 'left' }),
    look = (m) => [m[8], m[9], m[10]];
  assert.deepEqual(
    [...region.turn].map((v) => v + 0),
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  );
  const rest = region.lidHeight;
  region.pose({ gaze: 0.3 });
  assert.ok(region.lidHeight > rest, 'the upper lid rises for gaze up');
  assert.ok(look(region.turn)[1] > 0.29 && look(region.turn)[1] < 0.3, `gaze up looks up: ${look(region.turn)}`);
  region.pose({ yaw: 0.3 });
  assert.ok(look(region.turn)[0] > 0.29, 'yaw looks toward +x');
  region.pose({ yaw: 0.4, gaze: -0.25 });
  const m = region.turn,
    col = (c) => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]],
    dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  // A rotation: orthonormal columns, right handed.
  for (const [i, j] of [
    [0, 1],
    [1, 2],
    [0, 2],
  ])
    assert.ok(Math.abs(dot(col(i), col(j))) < 1e-6);
  for (const c of [0, 1, 2]) assert.ok(Math.abs(dot(col(c), col(c)) - 1) < 1e-6);
  const [x, y, z] = [col(0), col(1), col(2)];
  assert.ok(Math.abs(x[1] * y[2] - x[2] * y[1] - z[0]) < 1e-6);
  assert.ok(look(m)[1] < 0 && look(m)[0] > 0);
});

// Beside photographs the lower lid's margin read as a thick pink shelf: the skin's first rings were pulled back up to
// the margin's line and pushed 1 mm forward by the tarsus, so a flat ledge faced up under the eye (its steepest piece
// 0.99 of straight up), and the wet margin's tint ran past the lash line onto the lid.
test('the lower lid falls away from its lash line, with no ledge, and the wet tint stops at the lash line', () => {
  const r = eyeRegion(),
    P = r.skin.positions,
    U = 144,
    column = 108;
  let up = 0;
  for (let row = 8; row < 16; row++) {
    const a = (row * (U + 1) + column) * 3,
      b = ((row + 1) * (U + 1) + column) * 3,
      dy = P[b + 1] - P[a + 1],
      dz = P[b + 2] - P[a + 2];
    up = Math.max(up, dz / Math.hypot(dy, dz));
  }
  assert.ok(up < 0.5, `the lower lid's skin faces ${up.toFixed(2)} of straight up`);
  const n = 256,
    d = eyeRegionSkinMaps({ resolution: n }).map.source.data,
    greenToRed = (v, u) => {
      const o = (Math.floor(v * n) * n + Math.floor(u * n)) * 4;
      return d[o + 1] / d[o];
    };
  for (const u of [0.25, 0.75])
    assert.ok(
      greenToRed(0.215, u) > 0.985 * greenToRed(0.27, u),
      `lid skin past the lash line ${greenToRed(0.215, u)} against ${greenToRed(0.27, u)}`,
    );
});

// The upper fringe read as wisps: each lash thinned evenly from its root and was about half as wide by its middle.
test('a lash keeps most of its width along its shaft and tapers near the tip', () => {
  const L = eyeRegion().lashes.positions,
    per = 8 * 3 * 3,
    width = (h, g) => {
      const o = h * per + g * 9;
      return Math.hypot(L[o] - L[o + 3], L[o + 1] - L[o + 4]);
    },
    ratios = [];
  for (let h = 0; h < 142; h++) ratios.push(width(h, 4) / width(h, 1));
  ratios.sort((a, b) => a - b);
  assert.ok(ratios[71] > 0.7, `middle ${ratios[71]} of the width near the root`);
  for (let h = 0; h < 142; h++) assert.ok(width(h, 7) < 0.15 * width(h, 1), `a fine tip: ${width(h, 7) / width(h, 1)}`);
});

// A 16:9 window at 25 degrees saw past the skin sheet's edge: a black corner, top right. eyeRegionFov narrows the view
// for a wide window; each corner ray of the frame must land on the sheet.
test('eyeRegionFov keeps every corner of a wide frame on the skin sheet', () => {
  const { positions: P, indices: I } = eyeRegion().skin,
    eye = [0.001, 0.0018, 0.084],
    target = [0, 0.0018, 0.008],
    sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    norm = (a) => a.map((v) => v / Math.hypot(...a)),
    forward = norm(sub(target, eye)),
    right = norm(cross(forward, [0, 1, 0])),
    up = cross(right, forward),
    vertex = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]],
    hits = (dir) => {
      for (let t = 0; t < I.length; t += 3) {
        const a = vertex(I[t]),
          e1 = sub(vertex(I[t + 1]), a),
          e2 = sub(vertex(I[t + 2]), a),
          p = cross(dir, e2),
          det = dot(e1, p);
        if (Math.abs(det) < 1e-18) continue;
        const s = sub(eye, a),
          u = dot(s, p) / det,
          q = cross(s, e1),
          v = dot(dir, q) / det;
        if (u >= 0 && v >= 0 && u + v <= 1 && dot(e2, q) / det > 0) return true;
      }
      return false;
    };
  for (const aspect of [4 / 3, 16 / 9, 21 / 9]) {
    const fov = eyeRegionFov(aspect),
      h = Math.tan((fov * Math.PI) / 360),
      w = h * aspect;
    assert.ok(fov <= 25);
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ]) {
      const dir = norm([0, 1, 2].map((k) => forward[k] + right[k] * sx * w + up[k] * sy * h));
      assert.ok(
        hits(dir),
        `aspect ${aspect.toFixed(2)}: corner ${sx}, ${sy} misses the skin at ${fov.toFixed(1)} degrees`,
      );
    }
  }
  assert.equal(eyeRegionFov(1), 25, 'a square window keeps the field it asked for');
  assert.throws(() => eyeRegionFov(0), RangeError);
  assert.throws(() => eyeRegionFov(1, { fov: 180 }), RangeError);
});
