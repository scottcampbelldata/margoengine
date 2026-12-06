// The sky fog pass (packages/sky/src/fog.ts, fogFragment) recomputed in float64 with a running error bound, for
// scripts/modern-sky-fog-tests.js. The test compares the engine's pixels with this reference, never with another GPU
// render, so the tolerance is derived, not picked.
//
// Derivation
// 1. Every f32 operation the fog shader performs is mirrored here on a value v (float64) carrying a bound e on how far
//    the GPU's f32 result can be from v. Each operation adds its own error from the WGSL accuracy table (WGSL
//    15.7.4.1, "Accuracy of Concrete Floating Point Expressions", https://www.w3.org/TR/WGSL/#concrete-float-accuracy):
//      x + y, x - y, x * y, max, min, clamp, abs: correctly rounded (1/2 ULP of the result);
//      x / y: 2.5 ULP for |y| in [2^-126, 2^126];
//      exp(x), exp2(x): 3 + 2 |x| ULP;
//      inverseSqrt(x): 2 ULP; sqrt(x): inherited from 1.0 / inverseSqrt(x);
//      dot(x, y): inherited from the sum of x[i] * y[i]; length(x): inherited from sqrt(dot(x, x));
//      matrix * vector: one dot product per row (WGSL 8.7, matrix arithmetic).
//    ULP(x) is WGSL's (after Muller 2005): the gap between the two f32 values around x. Here it is taken at |v| + e,
//    the largest the result can be, which is never smaller.
// 2. Propagation of the inputs' errors is first order with the worst case inside the input's interval: a sum adds the
//    bounds, a product takes |a| eb + |b| ea + ea eb, a quotient (ea + |q| eb) / (|b| - eb), exp the slope at the top
//    of the interval.
// 3. WGSL 15.7.5 lets an implementation reassociate and fuse operations. Fusion is allowed only when at least as
//    accurate, so the per-operation bounds cover it. Products and quotients have relative bounds whatever the order. A
//    sum is rounded here at the magnitude of the sum of its terms' absolute values, which bounds every partial sum of
//    every order the compiler may pick.
// 4. A branch on a value (k >= 1e-3, x < 1e-4, ray.y < 0, optical <= 0) whose interval straddles the threshold takes
//    both arms and returns an interval covering both.
// 5. The haze colour is the sky model's radiance (skyRadiance), an input to the fog maths. The test measures it on the
//    GPU from the same shader module at this reference's ray, and at the ray moved by its error bound to each side;
//    the largest change is the colour's error (first order in the ray). A recompiled entry point may round the final
//    operations of skyRadiance differently: 4 f32 ULP of the colour is added for that, about 1e-7 relative, below a
//    thousandth of the f16 terms below.
// 6. The fragment's interpolated uv is read on the GPU by a probe that uses the same vertex shader and sampling (WGSL
//    13.3.1.4: the default sampling, center, interpolates at the pixel's centre, so every sample of a pixel has the
//    same uv). It enters as an exact f32 input; depth32float stores the seeded f32 depth exactly.
// 7. Blending into rgba16float. WebGPU leaves blend precision to the platform. Vulkan (28.1, Blending) requires blending
//    to be "performed with a precision and dynamic range no lower than that used to represent destination
//    components", D3D11 likewise for float16 targets, without a rounding mode. So the shader's colour and alpha each
//    reach the blender within 1 f16 ULP, and each of src * a, 1 - a, dst * (1 - a) and their sum is within 1 f16 ULP
//    of its result. The destination (the seeded background) is an exact f16 value; the stored result is f16.
// 8. The float64 arithmetic here (Math.exp is within about 1 float64 ULP) errs by about 1e-16 relative, below 1e-9 of
//    the f32 terms; it is not added.
// The f16 terms dominate: at a colour of 0.3 one f16 ULP is 2.4e-4 and the f32 terms are about 1e-6.

const F32_MIN_NORMAL = 2 ** -126;

/** WGSL's ULP of an f32 value of magnitude up to x. */
export function ulp32(x) {
  const a = Math.abs(x);
  if (a < F32_MIN_NORMAL) return 2 ** -149;
  return 2 ** (Math.floor(Math.log2(a)) - 23);
}
/** The ULP of an f16 value of magnitude up to x (subnormals below 2^-14 step by 2^-24). */
export function ulp16(x) {
  const a = Math.abs(x);
  if (a < 2 ** -14) return 2 ** -24;
  return 2 ** (Math.floor(Math.log2(a)) - 10);
}

/** An exact f32 input (a uniform, literal, uv or stored depth): its own f32 value, no error. */
export const exact = (x) => ({ v: Math.fround(x), e: 0 });
// An exact zero (or one, for products) changes nothing: the correctly rounded result is then exact.
const isExact = (a, value) => a.e === 0 && a.v === value;
const add = (a, b) => {
  if (isExact(a, 0)) return b;
  if (isExact(b, 0)) return a;
  const v = a.v + b.v,
    p = a.e + b.e;
  return { v, e: p + 0.5 * ulp32(Math.abs(a.v) + Math.abs(b.v) + p) };
};
const neg = (a) => ({ v: -a.v, e: a.e });
const sub = (a, b) => add(a, neg(b));
const mul = (a, b) => {
  if (isExact(a, 0) || isExact(b, 0)) return { v: 0, e: 0 };
  if (isExact(a, 1)) return b;
  if (isExact(b, 1)) return a;
  const v = a.v * b.v,
    p = Math.abs(a.v) * b.e + Math.abs(b.v) * a.e + a.e * b.e;
  return { v, e: p + 0.5 * ulp32(Math.abs(v) + p) };
};
const div = (a, b) => {
  const low = Math.abs(b.v) - b.e;
  if (!(low > 0)) throw new RangeError('sky fog reference: divisor interval contains zero');
  if (low < 2 ** -126 || Math.abs(b.v) + b.e > 2 ** 126)
    throw new RangeError('sky fog reference: divisor outside WGSL range');
  const v = a.v / b.v,
    p = (a.e + Math.abs(v) * b.e) / low;
  return { v, e: p + 2.5 * ulp32(Math.abs(v) + p) };
};
const expBase = (a, base) => {
  const f = (x) => base ** x,
    v = f(a.v),
    top = f(a.v + a.e),
    p = Math.max(top - v, v - f(a.v - a.e));
  return { v, e: p + (3 + 2 * (Math.abs(a.v) + a.e)) * ulp32(top) };
};
const exp = (a) => expBase(a, Math.E);
const exp2 = (a) => expBase(a, 2);
const inverseSqrt = (a) => {
  if (!(a.v - a.e > 0)) throw new RangeError('sky fog reference: inverseSqrt of an interval reaching zero');
  const v = 1 / Math.sqrt(a.v),
    p = 1 / Math.sqrt(a.v - a.e) - v;
  return { v, e: p + 2 * ulp32(v + p) };
};
const sqrt = (a) => div(exact(1), inverseSqrt(a));
const sum = (terms) => {
  const v = terms.reduce((s, t) => s + t.v, 0),
    p = terms.reduce((s, t) => s + t.e, 0),
    magnitude = terms.reduce((s, t) => s + Math.abs(t.v), 0) + p;
  return { v, e: p + (terms.length - 1) * 0.5 * ulp32(magnitude) };
};
const dot = (a, b) => sum(a.map((x, i) => mul(x, b[i])));
const length = (a) => sqrt(dot(a, a));
// max and min are exact: the result's interval runs from the larger (smaller) low end to the larger (smaller) high end.
const span = (lo, hi, v) => ({ v, e: Math.max(v - lo, hi - v) });
const max = (a, b) => span(Math.max(a.v - a.e, b.v - b.e), Math.max(a.v + a.e, b.v + b.e), Math.max(a.v, b.v));
const min = (a, b) => span(Math.min(a.v - a.e, b.v - b.e), Math.min(a.v + a.e, b.v + b.e), Math.min(a.v, b.v));
const abs = (a) => ({ v: Math.abs(a.v), e: a.e });
const clamp = (a, lo, hi) => min(max(a, { v: lo, e: 0 }), { v: hi, e: 0 });
/** An interval covering both values (a branch whose condition the error bound cannot settle). */
const union = (a, b) => {
  const lo = Math.min(a.v - a.e, b.v - b.e),
    hi = Math.max(a.v + a.e, b.v + b.e);
  return { v: (lo + hi) / 2, e: (hi - lo) / 2 };
};
const unionVec = (a, b) => a.map((x, i) => union(x, b[i]));
/** 'yes', 'no' or 'both' for value < threshold (or <= when orEqual). */
function less(a, threshold, orEqual = false) {
  if (a.v + a.e < threshold || (orEqual && a.v + a.e <= threshold)) return 'yes';
  if (a.v - a.e > threshold || (!orEqual && a.v - a.e >= threshold)) return 'no';
  return 'both';
}
const branch = (decision, yes, no, merge = union) =>
  decision === 'yes' ? yes() : decision === 'no' ? no() : merge(yes(), no());

/**
 * The fog uniform's values the pass writes (fog.ts draw), as f32: density, start, exp flag, height, colour, colour
 * flag, scaleHeight, base, the two rayleigh tints, light decay and the aerosol row (fog[20]: asymmetry, D (1 - albedo
 * ambient) with Td = e^(-1.66 tau), Ts albedo zenithSun with Ts = e^(-tau m) and m the Kasten-Young air mass at sine
 * of elevation `sunUp`, and the air's green Rayleigh per density; tau = density H with H the scaleHeight or 1,200 m;
 * all 0 for a fixed colour or airlight 'horizon'). `zenithSun` is the sky's (Sky.zenithSun). Fire spots are
 * not modelled (the test has none).
 */
export function fogUniform(fog, FOG_RAYLEIGH, zenithSun = 0, sunUp = 1) {
  const density = Math.fround(fog.density ?? 0.01),
    air = fog.color ? [0, 0, 0] : (fog.rayleigh ?? FOG_RAYLEIGH),
    per = 1 / Math.max(density, 1e-9);
  if (fog.fireSpots?.length) throw new RangeError('sky fog reference: fire spots are not modelled');
  return {
    density,
    start: Math.fround(fog.start ?? 40),
    exp: fog.falloff === 'exp',
    height: Math.fround(fog.height ?? 0),
    color: (fog.color ?? [0, 0, 0]).map(Math.fround),
    useColor: !!fog.color,
    scaleHeight: Math.fround(fog.scaleHeight ?? 0),
    base: Math.fround(fog.base ?? 0),
    tint: [Math.fround((air[0] - air[1]) * per), Math.fround((air[2] - air[1]) * per)],
    decay: (fog.lightDecay ?? [0, 0, 0]).map(Math.fround),
    haze: hazeRow(fog, FOG_RAYLEIGH, zenithSun, sunUp).map(Math.fround),
  };
}

// Kasten and Young's air mass (Applied Optics 1989) at sine of elevation sunUp, held at the horizon's below it.
function airMass(sunUp) {
  const h = Math.max((Math.asin(Math.min(1, Math.max(-1, sunUp))) * 180) / Math.PI, 0);
  return 1 / (Math.sin((h * Math.PI) / 180) + 0.50572 * (h + 6.07995) ** -1.6364);
}

function hazeRow(fog, FOG_RAYLEIGH, zenithSun, sunUp) {
  if (fog.color || fog.airlight === 'horizon') return [0, 0, 0, 0];
  const density = fog.density ?? 0.01,
    tau = density * (fog.scaleHeight || 1200),
    albedo = fog.albedo ?? 0.9;
  return [
    fog.asymmetry ?? 0.8,
    Math.exp(-1.66 * tau) * (1 - albedo * (fog.ambient ?? 0.45)),
    Math.exp(-tau * airMass(sunUp)) * albedo * zenithSun,
    (fog.rayleigh ?? FOG_RAYLEIGH)[1] / Math.max(density, 1e-9),
  ];
}

/**
 * The geometry half of fogFragment for one sample: the world point, the ray, the optical depth and opacity. `frame` is
 * the sky's frame uniform (Float32Array, WGSL struct Frame in packages/sky/src/atmosphere.ts), `uv` the interpolated
 * uv and `depth` the stored depth. Returns null where the shader discards. `mutate` swaps in a wrong model for the
 * test's guards: 'meanless' drops the height falloff's segment mean.
 */
export function fogGeometry(frame, fog, uv, depth, { mutate } = {}) {
  if (!(depth > 0)) throw new RangeError('sky fog reference: bare samples are checked against the background');
  const m = Array.from(frame.subarray(0, 16), exact),
    eye = [exact(frame[16]), exact(frame[17]), exact(frame[18])];
  const u = exact(uv[0]),
    w = exact(uv[1]);
  // i.uv*vec2f(2,-2)+vec2f(-1,1)
  const ndc = [add(mul(u, exact(2)), exact(-1)), add(mul(w, exact(-2)), exact(1)), exact(depth), exact(1)];
  const p = [0, 1, 2, 3].map((row) =>
    dot(
      [0, 1, 2, 3].map((col) => m[col * 4 + row]),
      ndc,
    ),
  );
  const world = [div(p[0], p[3]), div(p[1], p[3]), div(p[2], p[3])],
    offset = world.map((x, i) => sub(x, eye[i]));
  const distance = length(offset),
    fogDistance = max(exact(0), sub(distance, exact(fog.start)));
  let optical = mul(
    mul(fogDistance, exact(fog.density)),
    add(exact(1), mul(max(neg(world[1]), exact(0)), exact(fog.height))),
  );
  if (less(optical, 0, true) !== 'yes' && fog.scaleHeight > 0) {
    const H = exact(fog.scaleHeight);
    const startY = add(eye[1], mul(offset[1], div(exact(fog.start), distance)));
    const k = div(mul(abs(offset[1]), div(fogDistance, distance)), H);
    const mean =
      mutate === 'meanless'
        ? exact(1)
        : branch(
            less(k, 1e-3),
            () => sub(exact(1), mul(exact(0.5), k)),
            () => div(sub(exact(1), exp(neg(k))), k),
          );
    const boosted = mul(optical, mul(exp(div(sub(exact(fog.base), min(startY, world[1])), H)), mean));
    // optical>0.0 gates the block: where optical may be zero, both are possible (the product is then near zero anyway).
    optical = branch(
      less(optical, 0, true),
      () => optical,
      () => boosted,
    );
  }
  const discard = less(optical, 0, true);
  if (discard === 'yes') return null;
  if (discard === 'both') throw new RangeError('sky fog reference: the fixture puts a sample on the fog start');
  const x = fog.exp ? optical : mul(optical, optical),
    opacity = sub(exact(1), exp(neg(x)));
  const ray = offset.map((c) => div(c, max(distance, exact(0.0001))));
  return { world, offset, distance, optical, x, opacity, ray };
}

/**
 * The colour half: `sky` is skyRadiance's value (f32 from the GPU probe) with its error bound per channel, `exposure`
 * the frame's settings.y. Returns the shader's output colour per channel.
 */
export function fogColour(frame, fog, geometry, sky) {
  if (!(frame[27] > 0.5))
    throw new RangeError('sky fog reference: only the linear HDR target (no toDisplay) is modelled');
  const { x, ray } = geometry;
  let color;
  if (fog.useColor) color = fog.color.map(exact);
  else {
    color = sky.map(({ v, e }) => ({ v, e }));
    // if(fog[20].y+fog[20].z>0.0){color=hazeOwn(color,ray,x);}: the uniform's floats are exact, so the branch is exact.
    if (fog.haze[1] + fog.haze[2] > 0) color = hazeOwn(frame, fog.haze, color, ray, x);
    if (frame[35] > 0 && frame[36] > 0) throw new RangeError('sky fog reference: cloud cover is not modelled');
    if (fog.tint[0] !== 0 || fog.tint[1] !== 0) {
      const thin = exp(div(neg(max(exact(frame[17]), exact(0))), exact(8000)));
      const k = [fog.tint[0], 0, fog.tint[1]].map((t) =>
        clamp(add(exact(1), mul(exact(t), thin)), Math.fround(0.05), Math.fround(20)),
      );
      const factor = (kk) =>
        branch(
          less(x, 1e-4),
          () => kk,
          () => div(sub(exact(1), exp(neg(mul(x, kk)))), sub(exact(1), exp(neg(x)))),
        );
      color = color.map((c, i) => mul(c, factor(k[i])));
    }
    const scale = exp2(exact(frame[25]));
    color = color.map((c) => mul(c, scale));
  }
  // if(ray.y<0.0){color*=fogBelowLight(-ray.y,x);}
  const below = () => {
    const down = neg(ray[1]);
    return color.map((c, i) => {
      const cc = mul(exact(fog.decay[i]), down),
        one = exact(1);
      const light = branch(
        less(x, 1e-3),
        () => sub(one, mul(mul(exact(0.5), cc), x)),
        () => div(sub(one, exp(neg(mul(x, add(one, cc))))), mul(add(one, cc), sub(one, exp(neg(x))))),
      );
      return mul(c, light);
    });
  };
  color = branch(less(ray[1], 0), below, () => color, unionVec);
  return color;
}

/**
 * The aerosol's own light (fog.ts hazeOwn): own = c (1 - h.y) + h.z sunlight phase(nu), phase Cornette-Shanks at g with
 * q = max(1 + g g - 2 g nu, 0.01), w = 1 - 0.5 x under 1e-3 else x e^-x / (1 - e^-x), and
 * c - (1 - clamp(h.w e^(-max(eye.y, 0) / 8000), 0, 1)) w max(c - own, 0), operation by operation in the shader's order.
 */
function hazeOwn(frame, h, color, ray, x) {
  const g = exact(h[0]),
    sun = [exact(frame[20]), exact(frame[21]), exact(frame[22])],
    sunlight = [exact(frame[60]), exact(frame[61]), exact(frame[62])],
    one = exact(1),
    nu = dot(ray, sun),
    gg = mul(g, g),
    q = max(sub(add(one, gg), mul(mul(exact(2), g), nu)), exact(0.01)),
    phase = div(
      mul(mul(exact(0.1193662), sub(one, gg)), add(one, mul(nu, nu))),
      mul(mul(add(exact(2), gg), q), sqrt(q)),
    ),
    keep = sub(one, exact(h[1])),
    w = branch(
      less(x, 1e-3),
      () => sub(one, mul(exact(0.5), x)),
      () => div(mul(x, exp(neg(x))), sub(one, exp(neg(x)))),
    ),
    air = clamp(mul(exact(h[3]), exp(div(neg(max(exact(frame[17]), exact(0))), exact(8000)))), 0, 1),
    share = mul(sub(one, air), w);
  return color.map((c, i) => {
    const own = add(mul(c, keep), mul(mul(exact(h[2]), sunlight[i]), phase));
    return sub(c, mul(share, max(sub(c, own), exact(0))));
  });
}

/** src-alpha / one-minus-src-alpha blending of one channel onto an exact f16 destination, at f16 precision (step 7). */
export function blend16(color, opacity, destination) {
  const c = { v: color.v, e: color.e + ulp16(Math.abs(color.v) + color.e) },
    a = { v: opacity.v, e: opacity.e + ulp16(Math.abs(opacity.v) + opacity.e) };
  const t1v = c.v * a.v,
    t1p = Math.abs(c.v) * a.e + Math.abs(a.v) * c.e + c.e * a.e,
    t1e = t1p + ulp16(Math.abs(t1v) + t1p);
  const omv = 1 - a.v,
    ome = a.e + ulp16(Math.abs(omv) + a.e);
  const t2v = destination * omv,
    t2p = Math.abs(destination) * ome,
    t2e = t2p + ulp16(Math.abs(t2v) + t2p);
  const v = t1v + t2v,
    p = t1e + t2e;
  return { v, e: p + ulp16(Math.abs(v) + p) };
}

/** Rays for the sky probe: the reference ray and the ray moved by its error bound in azimuth and, unclamped, in elevation. */
export function probeRays(geometry) {
  const r = geometry.ray.map((c) => c.v),
    e = geometry.ray.map((c) => c.e + 0.5 * ulp32(Math.abs(c.v) + c.e)),
    horizontal = Math.hypot(r[0], r[2]);
  const rays = [r];
  // Rotation in the horizontal plane by the bound's angle (the x and z errors as an angle at this radius).
  const angle = (e[0] + e[2]) / Math.max(horizontal, 1e-9);
  for (const s of [1, -1]) {
    const c = Math.cos(s * angle),
      n = Math.sin(s * angle);
    rays.push([r[0] * c - r[2] * n, r[1], r[0] * n + r[2] * c]);
  }
  // Below 1e-4 the shader clamps ray.y, so the elevation's error moves nothing while the whole interval is under it.
  if (Math.abs(r[1]) + e[1] < 1e-4) rays.push(r, r);
  else rays.push([r[0], r[1] + e[1], r[2]], [r[0], r[1] - e[1], r[2]]);
  return rays;
}

/** skyRadiance's value and bound per channel from the probe's five colours (step 5). */
export function probeSky(colours) {
  const [centre, ...moved] = colours;
  return [0, 1, 2].map((i) => {
    const shift = moved.reduce((m, c) => Math.max(m, Math.abs(c[i] - centre[i])), 0);
    // Azimuth and elevation errors add: the larger shift of each pair, summed.
    const azimuth = Math.max(Math.abs(moved[0][i] - centre[i]), Math.abs(moved[1][i] - centre[i])),
      elevation = Math.max(Math.abs(moved[2][i] - centre[i]), Math.abs(moved[3][i] - centre[i]));
    return {
      v: centre[i],
      e: Math.max(shift, azimuth + elevation) + 4 * ulp32(centre[i]),
    };
  });
}
