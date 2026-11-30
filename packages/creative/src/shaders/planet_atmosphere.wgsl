struct PlanetFrame {
    camera: mat4x4f,
    model: mat4x4f,
    eyeRadius: vec4f,
    sunOffset: vec4f,
    atmosphere: vec4f,
    settings: vec4f,
    moon: vec4f,
    moonColor: vec4f,
};

@group(0) @binding(0) var<uniform> frame: PlanetFrame;
@group(0) @binding(1) var filtering: sampler;
@group(0) @binding(2) var cloudMap: texture_2d<f32>;
override outputHdr: bool = false;

struct VertexOutput {
    @builtin(position) clip: vec4f,
    @location(0) direction: vec3f,
    @location(1) world: vec3f,
};

@vertex fn vs_main(@location(0) position: vec3f) -> VertexOutput {
    var out: VertexOutput;
    let world = frame.model * vec4f(position * frame.eyeRadius.w * 1.01, 1.0);
    out.clip = frame.camera * world;
    out.direction = position;
    out.world = world.xyz;
    return out;
}

// Equirectangular coordinates of a unit direction (north at v = 0) and their screen derivatives. atan2 jumps from 1
// to 0 across the date line, so derivatives of u there are huge and would pick the smallest mip in a one-pixel seam;
// the derivatives come from whichever of u and fract(u + 0.5) is continuous at this pixel (M. Tarini, "Cylindrical
// and Toroidal Parameterizations Without Vertex Seams", Journal of Graphics Tools 16(3), 2012).
struct Equirect { uv: vec2f, dx: vec2f, dy: vec2f };
fn equirectUv(local: vec3f, shift: f32) -> vec2f {
    return vec2f(atan2(local.z, local.x) / 6.283185307 + 0.5 + shift, acos(clamp(local.y, -1.0, 1.0)) / 3.141592654);
}
fn equirect(local: vec3f, shift: f32) -> Equirect {
    let uv = equirectUv(local, shift);
    let u = uv.x - shift;
    let wrapped = fract(u + 0.5);
    let dx = dpdx(uv);
    let dy = dpdy(uv);
    let seam = fwidth(wrapped) < fwidth(u);
    return Equirect(uv, vec2f(select(dx.x, dpdx(wrapped), seam), dx.y), vec2f(select(dy.x, dpdy(wrapped), seam), dy.y));
}

fn encodeColor(linear: vec3f) -> vec3f {
    if (outputHdr) {return linear;}
    return toDisplay(linear);
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
    let local = normalize(input.direction);
    let map = equirect(local, frame.sunOffset.w);
    let cloud = textureSampleGrad(cloudMap, filtering, map.uv, map.dx, map.dy);
    let rotation = mat3x3f(frame.model[0].xyz, frame.model[1].xyz, frame.model[2].xyz);
    let normal = normalize(rotation * local);
    let view = normalize(frame.eyeRadius.xyz - input.world);
    let light = dot(normal, frame.sunOffset.xyz);
    let opacity = clamp(cloud.r * cloud.a * frame.settings.y, 0.0, 1.0);
    // Cloud tops are lit by the sun and, on the night side, by the moon (its colour and level from setMoonlight), so the
    // night hemisphere keeps its weather instead of an unlit black shell.
    let moonlight = frame.moonColor.rgb * frame.moon.w * max(dot(normal, frame.moon.xyz), 0.0);
    let cloudColor = vec3f(max(light, 0.0)) + moonlight;
    let rim = pow(1.0 - clamp(dot(view, normal), 0.0, 1.0), 3.5);
    let sunlight = smoothstep(-0.15, 0.35, light);
    let glow = frame.atmosphere.rgb * frame.atmosphere.a * rim * sunlight;
    return vec4f(encodeColor(cloudColor) * opacity + encodeColor(glow), opacity);
}
