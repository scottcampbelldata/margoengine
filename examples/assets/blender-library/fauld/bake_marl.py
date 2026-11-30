# Bakes Fauld's spoil as broken marl: twelve angular lumps of Mercia Mudstone, each a block cut by seven to eleven
# fracture planes at random (mudstone breaks blocky and tabular, along its bedding and across it: British Geological
# Survey, Lexicon of Named Rock Units, "Mercia Mudstone Group", MMG: "red-brown mudstone ... blocky", with grey-green
# reduction spots and beds), its faces pitted and crumbled at a few centimetres, baked onto a lighter mesh of about two
# thousand triangles with base colour, normal and roughness maps, a metre across at scale 1, seated at 0. The base colour
# is light and nearly neutral (a mean of about 0.8) with faint bedding bands and paler reduction spots, so the scene's
# tint, the ground's own colour where each lump was thrown from, gives the colour; roughness 0.8 to 0.95, freshly broken
# mudstone (a model choice: no measured roughness of broken Mercia mudstone was found). Written as marl_N.gltf with its
# maps into the folder given.
#   Blender --background --python examples/assets/blender-library/fauld/bake_marl.py -- <library>/margo-library/fauld/marl
import sys, os, math, random, bpy, bmesh
from mathutils import Vector

folder = sys.argv[sys.argv.index('--') + 1]
os.makedirs(folder, exist_ok=True)
SIZE = 1024
COUNT = 12

for n in range(1, COUNT + 1):
    random.seed(19441127 + n)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 8
    scene.cycles.device = 'CPU'

    # The block: a sphere cut by fracture planes, flattened along its bedding (tabular pieces) by a random share.
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4, radius=0.6)
    high = bpy.context.active_object
    high.name = 'high'
    bm = bmesh.new()
    bm.from_mesh(high.data)
    for _ in range(random.randint(7, 11)):
        z = random.uniform(-1, 1)
        a = random.uniform(0, 2 * math.pi)
        r = math.sqrt(1 - z * z)
        normal = Vector((r * math.cos(a), r * math.sin(a), z))
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=normal * random.uniform(0.22, 0.42), plane_no=normal,
                               clear_outer=True)
        edges = [e for e in bm.edges if e.is_boundary]
        if edges:
            bmesh.ops.holes_fill(bm, edges=edges)
    bm.to_mesh(high.data)
    bm.free()
    high.scale = (1.0, 0.75 + 0.25 * random.random(), 0.45 + 0.35 * random.random())
    bpy.ops.object.transform_apply(scale=True)
    # Even detail for the crumbled faces, then pits and crumbs a few centimetres deep.
    rm = high.modifiers.new('remesh', 'REMESH')
    rm.mode = 'VOXEL'
    rm.voxel_size = 0.012
    bpy.ops.object.modifier_apply(modifier='remesh')
    for name, scale, strength, kind in (('pits', 6.0, 0.018, 'VORONOI'), ('crumbs', 16.0, 0.012, 'CLOUDS')):
        tex = bpy.data.textures.new(f'{name}{n}', kind)
        tex.noise_scale = 1.0 / scale
        mod = high.modifiers.new(name, 'DISPLACE')
        mod.texture = tex
        mod.strength = strength
        mod.texture_coords = 'OBJECT'
        bpy.ops.object.modifier_apply(modifier=name)
    # A metre across at scale 1, seated on the ground.
    xs = [v.co.x for v in high.data.vertices]
    ys = [v.co.y for v in high.data.vertices]
    span = max(max(xs) - min(xs), max(ys) - min(ys))
    cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    lowest = min(v.co.z for v in high.data.vertices)
    for v in high.data.vertices:
        v.co.x = (v.co.x - cx) / span
        v.co.y = (v.co.y - cy) / span
        v.co.z = (v.co.z - lowest) / span

    # The light mesh: a copy decimated to about two thousand triangles, unwrapped.
    bpy.ops.object.duplicate()
    low = bpy.context.active_object
    low.name = f'marl_{n}'
    dec = low.modifiers.new('dec', 'DECIMATE')
    dec.ratio = min(1.0, 2000 / len(low.data.polygons))
    bpy.ops.object.modifier_apply(modifier='dec')
    bpy.ops.object.shade_auto_smooth(angle=math.radians(40))
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(island_margin=0.02)
    bpy.ops.object.mode_set(mode='OBJECT')

    # The marl on the high mesh: near-neutral light ground, faint bedding bands along z, paler reduction spots, darker
    # pits; fresh-broken roughness.
    mat = bpy.data.materials.new(f'Marl{n}')
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    bsdf = nodes['Principled BSDF']
    coord = nodes.new('ShaderNodeTexCoord')
    beds = nodes.new('ShaderNodeTexWave'); beds.wave_type = 'BANDS'; beds.bands_direction = 'Z'
    beds.inputs['Scale'].default_value = 3.0 + 3.0 * random.random(); beds.inputs['Distortion'].default_value = 3.0
    spots = nodes.new('ShaderNodeTexVoronoi'); spots.inputs['Scale'].default_value = 9.0
    grain = nodes.new('ShaderNodeTexNoise'); grain.inputs['Scale'].default_value = 70.0; grain.inputs['Detail'].default_value = 6.0
    for t in (beds, spots, grain):
        links.new(coord.outputs['Object'], t.inputs['Vector'])
    tone = nodes.new('ShaderNodeValToRGB')
    tone.color_ramp.elements[0].color = (0.72, 0.7, 0.68, 1)
    tone.color_ramp.elements[1].color = (0.86, 0.85, 0.83, 1)
    links.new(beds.outputs['Fac'], tone.inputs['Fac'])
    spot = nodes.new('ShaderNodeValToRGB')
    spot.color_ramp.elements[0].position = 0.0; spot.color_ramp.elements[0].color = (1, 1, 1, 1)
    spot.color_ramp.elements[1].position = 0.08; spot.color_ramp.elements[1].color = (0, 0, 0, 1)
    links.new(spots.outputs['Distance'], spot.inputs['Fac'])
    pale = nodes.new('ShaderNodeMixRGB'); pale.inputs['Color2'].default_value = (0.92, 0.95, 0.9, 1)
    links.new(spot.outputs['Color'], pale.inputs['Fac']); links.new(tone.outputs['Color'], pale.inputs['Color1'])
    fine = nodes.new('ShaderNodeMixRGB'); fine.blend_type = 'MULTIPLY'; fine.inputs['Fac'].default_value = 0.12
    links.new(pale.outputs['Color'], fine.inputs['Color1']); links.new(grain.outputs['Color'], fine.inputs['Color2'])
    links.new(fine.outputs['Color'], bsdf.inputs['Base Color'])
    rough = nodes.new('ShaderNodeMapRange'); rough.inputs['To Min'].default_value = 0.8; rough.inputs['To Max'].default_value = 0.95
    links.new(grain.outputs['Fac'], rough.inputs['Value']); links.new(rough.outputs['Result'], bsdf.inputs['Roughness'])
    high.data.materials.append(mat)

    # Bake the high block onto the light one's UVs.
    bake_mat = bpy.data.materials.new('Bake')
    bake_mat.use_nodes = True
    low.data.materials.clear(); low.data.materials.append(bake_mat)
    bn = bake_mat.node_tree.nodes
    scene.render.bake.use_selected_to_active = True
    scene.render.bake.cage_extrusion = 0.03
    scene.render.bake.margin = 8

    def bake(kind, name, colorspace):
        img = bpy.data.images.new(name, SIZE, SIZE)
        img.colorspace_settings.name = colorspace
        node = bn.new('ShaderNodeTexImage'); node.image = img
        bn.active = node
        bpy.ops.object.select_all(action='DESELECT')
        high.select_set(True); low.select_set(True)
        bpy.context.view_layer.objects.active = low
        if kind == 'DIFFUSE':
            bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'})
        else:
            bpy.ops.object.bake(type=kind)
        img.filepath_raw = os.path.join(folder, f'{name}.png'); img.file_format = 'PNG'; img.save()
        bn.remove(node)
        return img

    albedo = bake('DIFFUSE', f'marl_{n}_basecolor', 'sRGB')
    normal = bake('NORMAL', f'marl_{n}_normal', 'Non-Color')
    roughness = bake('ROUGHNESS', f'marl_{n}_roughness', 'Non-Color')

    final = bpy.data.materials.new('Marl')
    final.use_nodes = True
    fn, fl = final.node_tree.nodes, final.node_tree.links
    out = fn['Principled BSDF']
    a = fn.new('ShaderNodeTexImage'); a.image = albedo; fl.new(a.outputs['Color'], out.inputs['Base Color'])
    r = fn.new('ShaderNodeTexImage'); r.image = roughness; fl.new(r.outputs['Color'], out.inputs['Roughness'])
    nm = fn.new('ShaderNodeNormalMap'); t = fn.new('ShaderNodeTexImage'); t.image = normal
    fl.new(t.outputs['Color'], nm.inputs['Color']); fl.new(nm.outputs['Normal'], out.inputs['Normal'])
    low.data.materials.clear(); low.data.materials.append(final)
    bpy.ops.object.select_all(action='DESELECT')
    low.select_set(True)
    bpy.context.view_layer.objects.active = low
    bpy.ops.export_scene.gltf(filepath=os.path.join(folder, f'marl_{n}.gltf'), export_format='GLTF_SEPARATE',
                              use_selection=True, export_image_format='AUTO')
    px = list(albedo.pixels)
    mean = sum(px[i] for i in range(len(px)) if i % 4 != 3) / (len(px) * 3 / 4)
    print('baked marl', n, len(low.data.polygons), 'faces, base colour mean', round(mean, 3))
