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
@group(0) @binding(2) var dayMap: texture_2d<f32>;
@group(0) @binding(3) var nightMap: texture_2d<f32>;
@group(0) @binding(4) var specularMap: texture_2d<f32>;
@group(0) @binding(5) var normalMap: texture_2d<f32>;
@group(0) @binding(6) var cloudMap: texture_2d<f32>;
override outputHdr: bool = false;

struct VertexOutput {
    @builtin(position) clip: vec4f,
    @location(0) direction: vec3f,
    @location(1) world: vec3f,
};

@vertex fn vs_main(@location(0) position: vec3f) -> VertexOutput {
    var out: VertexOutput;
    let world = frame.model * vec4f(position * frame.eyeRadius.w, 1.0);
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

// Cloud cover between `local` on the ground and a light along local direction `toward`: where that ray leaves the
// shell at 1.01 radii, so shadows fall offset from their clouds as the light lowers. Ground under a cloud of albedo R
// gets the diffuse transmittance 1 - R of a conservative two-stream layer (C. F. Bohren, "Multiple scattering of light
// and some of its observable consequences", Am. J. Phys. 55(6), 1987), so the shadow is the shell's own opacity.
fn cloudCover(local: vec3f, toward: vec3f, grads: Equirect) -> f32 {
    if (frame.settings.y <= 0.0) {return 0.0;}
    let b = dot(local, toward);
    let t = -b + sqrt(max(b * b + 0.0201, 0.0));
    let shell = equirectUv(normalize(local + toward * t), frame.sunOffset.w);
    let cloud = textureSampleGrad(cloudMap, filtering, shell, grads.dx, grads.dy);
    return clamp(cloud.r * cloud.a * frame.settings.y, 0.0, 1.0);
}

fn encodeColor(linear: vec3f) -> vec3f {
    if (outputHdr) {return linear;}
    return toDisplay(linear);
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
    let local = normalize(input.direction);
    let map = equirect(local, 0.0);
    let uv = map.uv;
    let day = textureSampleGrad(dayMap, filtering, uv, map.dx, map.dy).rgb;
    let night = textureSampleGrad(nightMap, filtering, uv, map.dx, map.dy).rgb;
    let mask = textureSampleGrad(specularMap, filtering, uv, map.dx, map.dy).rg;
    let relief = textureSampleGrad(normalMap, filtering, uv, map.dx, map.dy).rgb * 2.0 - 1.0;
    let rotation = mat3x3f(frame.model[0].xyz, frame.model[1].xyz, frame.model[2].xyz);
    let geometricNormal = normalize(rotation * local);
    var shadingNormal = geometricNormal;
    if (frame.settings.x > 0.0) {
        let horizontal = length(local.xz);
        var tangent = vec3f(1.0, 0.0, 0.0);
        if (horizontal > 0.0001) {tangent = vec3f(-local.z, 0.0, local.x) / horizontal;}
        let bitangent = cross(local, tangent);
        let mapped = tangent * relief.x + bitangent * relief.y + local * relief.z;
        if (dot(mapped, mapped) > 0.000001) {shadingNormal = normalize(rotation * mapped);}
    }
    let light = frame.sunOffset.xyz;
    let view = normalize(frame.eyeRadius.xyz - input.world);
    let geometricLight = dot(geometricNormal, light);
    let diffuse = max(dot(shadingNormal, light), 0.0);
    let nightWeight = 1.0 - smoothstep(-0.15, 0.05, geometricLight);
    let shininess = mix(256.0, 8.0, mask.g);
    let glint = pow(max(dot(reflect(-light, shadingNormal), view), 0.0), shininess) * mask.r * max(geometricLight, 0.0);
    // Sun and moon reach the ground through the cloud above it; city lights shine up through the shell's alpha.
    let inverse = transpose(rotation);
    let sunCloud = cloudCover(local, inverse * light, map);
    let moonCloud = cloudCover(local, inverse * frame.moon.xyz, map);
    let moonlight = frame.moonColor.rgb * frame.moon.w * max(dot(shadingNormal, frame.moon.xyz), 0.0) * (1.0 - moonCloud);
    let color = (day * diffuse + vec3f(glint)) * (1.0 - sunCloud) + day * moonlight + night * frame.settings.z * nightWeight;
    return vec4f(encodeColor(color), 1.0);
}
