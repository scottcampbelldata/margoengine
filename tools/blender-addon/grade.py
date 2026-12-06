"""Grade a scanned colour map to a measured albedo, counting only the texels the mesh samples.

A photogrammetry atlas leaves gutters between its UV islands, often a third of the image, filled with black. A grade
that scales the map so its whole-image mean meets a measured albedo brightens every covered texel by the empty share
(KB-TREELINE-ROCKGRADE1: the treeline granite came out 1.29 and 1.50 times its target). ``grade_albedo`` takes the
mean over the texels a mesh's triangles cover (``uv_coverage``, texel centres as a GPU samples them at the base level)
and leaves the gutters as they are.

Sources:
- S. Lagarde and C. de Rousiers, "Moving Frostbite to Physically Based Rendering 3.0", SIGGRAPH 2014 course notes:
  albedo maps calibrated to measured values, with the capture light removed from them.
- S. K. Meerdink, S. J. Hook, D. A. Roberts and E. A. Abbott, "The ECOSTRESS spectral library version 1.0", Remote
  Sensing of Environment 230, 111196 (2019), https://doi.org/10.1016/j.rse.2019.05.015: the measured targets.
- A. V. Oppenheim, R. W. Schafer and T. G. Stockham, "Nonlinear filtering of multiplied and convolved signals",
  Proceedings of the IEEE 56(8), 1264-1291 (1968), https://doi.org/10.1109/PROC.1968.6570: dividing out the slow
  (low frequency) part of a product keeps its fine detail; ``flatten`` does that to the capture's uneven light.
- J. Pineda, "A parallel algorithm for polygon rasterization", SIGGRAPH 1988, https://doi.org/10.1145/54852.378457:
  edge functions at sample centres, the coverage rule used here.
- R. Ramamoorthi and P. Hanrahan, "An efficient representation for irradiance environment maps", SIGGRAPH 2001,
  https://doi.org/10.1145/383259.383317, and R. Basri and D. W. Jacobs, "Lambertian reflectance and linear subspaces",
  IEEE TPAMI 25(2), 218-233 (2003), https://doi.org/10.1109/TPAMI.2003.1177153: diffuse light as nine spherical
  harmonics of the normal, which ``remove_baked_light`` fits and divides out.
- IEC 61966-2-1:1999 (sRGB): the transfer function; ITU-R BT.709 luminance weights.

Pixels use Blender's order: RGBA float rows from the bottom (v = 0) up, colour sRGB encoded. Only numpy is needed;
``grade_object`` alone uses bpy.
"""
import numpy as np

LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float64)


def to_linear(srgb):
    srgb = np.asarray(srgb, dtype=np.float64)
    return np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)


def to_srgb(linear):
    linear = np.clip(np.asarray(linear, dtype=np.float64), 0, 1)
    return np.where(linear <= 0.0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - 0.055)


def uv_coverage(triangles, width, height):
    """The texels whose centres lie inside or on the edge of any triangle.

    ``triangles`` is (count, 3, 2) texture coordinates. UVs outside 0..1 repeat, as a sampler with REPEAT wrap reads
    them. Returns a bool array of ``width * height`` in Blender's pixel order. Triangles of zero area cover nothing.
    """
    if width < 1 or height < 1:
        raise ValueError("uv_coverage needs a width and height of at least 1, got %r x %r" % (width, height))
    tri = np.asarray(triangles, dtype=np.float64).reshape(-1, 3, 2) * (width, height)
    if not np.all(np.isfinite(tri)):
        raise ValueError("uv_coverage: texture coordinates must be finite")
    mask = np.zeros((height, width), dtype=bool)
    lo = np.floor(tri.min(axis=1) - 0.5).astype(np.int64)
    hi = np.ceil(tri.max(axis=1) - 0.5).astype(np.int64)
    for t in range(len(tri)):
        (ax, ay), (bx, by), (cx, cy) = tri[t]
        area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if area == 0:
            continue
        xs = np.arange(lo[t, 0], hi[t, 0] + 1)
        ys = np.arange(lo[t, 1], hi[t, 1] + 1)
        px, py = np.meshgrid(xs + 0.5, ys + 0.5)
        sign = 1 if area > 0 else -1
        e0 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * sign
        e1 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * sign
        e2 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * sign
        inside = (e0 >= 0) & (e1 >= 0) & (e2 >= 0)
        if inside.any():
            gy, gx = np.meshgrid(ys % height, xs % width, indexing="ij")
            mask[gy[inside], gx[inside]] = True
    return mask.ravel()


def _box(values, weights, width, height, radius):
    """Weighted mean of ``values`` over a (2 radius + 1) square around each texel, clamped at the image edges."""
    def window_sum(a):
        s = np.zeros((height + 1, width + 1), dtype=np.float64)
        s[1:, 1:] = a.reshape(height, width).cumsum(0).cumsum(1)
        y0 = np.clip(np.arange(height) - radius, 0, height)
        y1 = np.clip(np.arange(height) + radius + 1, 0, height)
        x0 = np.clip(np.arange(width) - radius, 0, width)
        x1 = np.clip(np.arange(width) + radius + 1, 0, width)
        return (s[y1][:, x1] - s[y0][:, x1] - s[y1][:, x0] + s[y0][:, x0]).ravel()

    w = window_sum(weights)
    return np.where(w > 0, window_sum(values * weights) / np.maximum(w, 1e-30), 0.0)


def grade_albedo(pixels, width, height, target, mask, desaturate=0.0, flatten=0.0, radius=None):
    """A graded copy of ``pixels`` whose covered texels average ``target`` (linear RGB) per channel.

    ``mask`` marks the covered texels (``uv_coverage``); the mean is theirs alone and the other texels are returned
    unchanged. ``desaturate`` (0..1) blends each covered texel toward its own luminance first. ``flatten`` (0..1)
    then divides out that share of the slow luminance changes, the local mean luminance over covered texels within
    ``radius`` texels (default 1/32 of the shorter side), so uneven capture light and blotches even out while grain,
    cracks and lichen keep their contrast. The scale is solved again after clipping at 1, so the covered mean meets
    the target unless a channel saturates.
    """
    px = np.array(pixels, dtype=np.float32).reshape(-1, 4)
    n = width * height
    if px.shape[0] != n:
        raise ValueError("grade_albedo: %d pixels for a %d x %d image" % (px.shape[0], width, height))
    mask = np.asarray(mask, dtype=bool).ravel()
    if mask.shape[0] != n:
        raise ValueError("grade_albedo: the mask has %d texels for a %d x %d image" % (mask.shape[0], width, height))
    if not mask.any():
        raise ValueError("grade_albedo: the mesh covers no texel of this image")
    target = np.asarray(target, dtype=np.float64)
    if target.shape != (3,) or not np.all((target > 0) & (target <= 1)):
        raise ValueError("grade_albedo: target must be three linear values above 0 and at most 1, got %r" % (target,))
    for name, value in (("desaturate", desaturate), ("flatten", flatten)):
        if not 0 <= value <= 1:
            raise ValueError("grade_albedo: %s must be 0 to 1, got %r" % (name, value))
    lin = to_linear(px[mask, :3])
    lum = lin @ LUMA
    lin = lin * (1 - desaturate) + lum[:, None] * desaturate
    if flatten > 0:
        r = int(radius if radius is not None else max(1, min(width, height) // 32))
        full = np.zeros(n)
        full[mask] = lin @ LUMA
        local = _box(full, mask.astype(np.float64), width, height, r)[mask]
        mean = (lin @ LUMA).mean()
        ratio = np.where(local > 0, mean / np.maximum(local, 1e-12), 1.0)
        lin = lin * (ratio ** flatten)[:, None]
    mean = lin.mean(axis=0)
    if np.any(mean <= 0):
        raise ValueError("grade_albedo: a colour channel is black over every covered texel")
    scale = target / mean
    for _ in range(16):
        got = np.clip(lin * scale, 0, 1).mean(axis=0)
        if np.all(np.abs(got - target) <= 1e-7):
            break
        scale *= target / np.maximum(got, 1e-12)
    out = px.copy()
    out[mask, :3] = to_srgb(lin * scale)
    return out


def sh9(normals):
    """The nine real spherical harmonics of order 0 to 2 at unit ``normals`` (count, 3), without their constants (the
    least-squares fit absorbs them): 1, y, z, x, xy, yz, 3z^2 - 1, xz, x^2 - y^2."""
    n = np.asarray(normals, dtype=np.float64)
    x, y, z = n[:, 0], n[:, 1], n[:, 2]
    return np.stack([np.ones_like(x), y, z, x, x * y, y * z, 3 * z * z - 1, x * z, x * x - y * y], axis=1)


def remove_baked_light(pixels, normals, mask, floor=0.25):
    """Divides the lighting a generator or capture baked into a colour map back out of it.

    Diffuse light on a surface is, to within a few percent, a function of its normal alone made of the spherical
    harmonics up to order 2 (Ramamoorthi and Hanrahan 2001; Basri and Jacobs 2003), while a material's own albedo does
    not follow the normal. So the covered texels' linear luminance is fitted by least squares to those nine functions of
    each texel's normal, and each covered texel is divided by the fit over its mean: the shading the normal explains is
    removed and the mean brightness and the texture's own detail are kept. The fit is held at ``floor`` times its mean
    at least, so a texel the bake left black is not blown up. ``pixels`` is RGBA float in Blender's order (colour sRGB
    encoded), ``normals`` the unit normal at each texel (a Cycles normal bake, decoded), ``mask`` the covered texels
    (``uv_coverage``). Returns (new pixels, strength, explained): strength the fitted light's brightest over its darkest
    covered texel (1 when there was none to remove), explained the share of the covered luminance's variance the fit
    accounts for (R^2, 0 to 1; 1 for an evenly lit map). Light that does not follow the normal (one part lighting
    another, emission, cast shadow) stays in the map and shows as a low ``explained``, so a caller can say so instead
    of reporting the light removed (KB-ADDON-DELIGHT1). Gutters are left as they are.
    """
    px = np.array(pixels, dtype=np.float32).reshape(-1, 4)
    mask = np.asarray(mask, dtype=bool).ravel()
    n = np.asarray(normals, dtype=np.float64).reshape(-1, 3)
    if len(n) != len(px) or len(mask) != len(px):
        raise ValueError("remove_baked_light: pixels, normals and mask must have one entry per texel")
    if mask.sum() < 9:
        raise ValueError("remove_baked_light: fewer than 9 covered texels, nothing to fit")
    lin = to_linear(px[mask, :3])
    basis = sh9(n[mask])
    coef, *_ = np.linalg.lstsq(basis, lin @ LUMA, rcond=None)
    light = basis @ coef
    lum = lin @ LUMA
    total = ((lum - lum.mean()) ** 2).sum()
    explained = 1.0 if total <= 1e-12 * max(len(lum), 1) else float(max(0.0, 1 - ((lum - light) ** 2).sum() / total))
    mean = light.mean()
    if not mean > 0:
        raise ValueError("remove_baked_light: the covered texels are black")
    shade = np.maximum(light / mean, floor)
    px[mask, :3] = to_srgb(lin / shade[:, None])
    return px, float(shade.max() / shade.min()), explained


def covered_mean(pixels, mask):
    """Linear RGB mean of the covered texels of sRGB ``pixels``."""
    px = np.asarray(pixels, dtype=np.float64).reshape(-1, 4)
    return to_linear(px[np.asarray(mask, dtype=bool).ravel(), :3]).mean(axis=0)


def grade_object(obj, target, desaturate=0.0, flatten=0.0, suffix="graded"):
    """Grade every base colour image of ``obj``'s materials over the texels this object's triangles cover.

    Each image gets a graded copy named ``<image>_<suffix>``, unique to this object (an atlas shared by several scans
    is graded per object, on its own islands), and the material node reads the copy. Uses the UV map Blender renders
    with. Returns {image name: covered texel count}.
    """
    import bpy

    mesh = obj.data
    uv = next((layer for layer in mesh.uv_layers if layer.active_render), None)
    if uv is None:
        raise ValueError("grade_object: %s has no UV map" % obj.name)
    mesh.calc_loop_triangles()
    count = len(mesh.loop_triangles)
    loops = np.empty(count * 3, dtype=np.int64)
    mesh.loop_triangles.foreach_get("loops", loops)
    materials = np.empty(count, dtype=np.int64)
    mesh.loop_triangles.foreach_get("material_index", materials)
    uvs = np.empty(len(mesh.loops) * 2, dtype=np.float64)
    uv.data.foreach_get("uv", uvs)
    tri_uv = uvs.reshape(-1, 2)[loops].reshape(count, 3, 2)
    done = {}
    for slot_index, slot in enumerate(obj.material_slots):
        mat = slot.material
        if not mat or not mat.use_nodes:
            continue
        for node in mat.node_tree.nodes:
            if node.type != "TEX_IMAGE" or not node.image:
                continue
            if not any(l.from_node == node and l.to_socket.name == "Base Color" for l in mat.node_tree.links):
                continue
            src = node.image
            w, h = src.size
            mask = uv_coverage(tri_uv[materials == slot_index], w, h)
            px = np.empty(w * h * 4, dtype=np.float32)
            src.pixels.foreach_get(px)
            graded = grade_albedo(px, w, h, target, mask, desaturate, flatten)
            out = bpy.data.images.new("%s_%s" % (src.name.rsplit(".", 1)[0], suffix), w, h, alpha=False)
            out.pixels.foreach_set(graded.ravel())
            out.file_format = "JPEG"
            node.image = out
            done[out.name] = int(mask.sum())
    return done
