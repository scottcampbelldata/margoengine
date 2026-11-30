# Bakes Fauld's spoil clods: five irregular clods of wet marl and clay, each a high-detail displaced lump (crumbled
# edges, pitted faces) baked onto a lighter mesh of about two thousand triangles, with base colour, normal and roughness
# maps, a metre across at scale 1. The base colour is light and nearly neutral (a mean of about 0.9 with darker pits and
# crumbs), so the scene's tint, the ground's own colour where each clod was thrown from, reads true; roughness 0.55 to
# 0.75, wet clay (a model choice). Written as clod_N.gltf with its maps into the folder given.
#   Blender --background --python examples/assets/blender-library/fauld/bake_clods.py -- <library>/margo-library/fauld/clods
import sys, os, math, random, bpy

folder = sys.argv[sys.argv.index('--') + 1]
os.makedirs(folder, exist_ok=True)
SIZE = 1024

for n in range(1, 6):
    random.seed(1944 + n)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 8
    scene.cycles.device = 'CPU'

    # The high-detail clod: a squashed sphere broken by a large lumpy noise and a fine crumb noise.
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=6, radius=0.5)
    high = bpy.context.active_object
    high.name = 'high'
    high.scale = (1.0 + 0.3 * random.random(), 0.7 + 0.25 * random.random(), 0.45 + 0.2 * random.random())
    bpy.ops.object.transform_apply(scale=True)
    for name, scale, strength, kind in (('lumps', 1.2, 0.22, 'VORONOI'), ('crumbs', 9.0, 0.035, 'CLOUDS')):
        tex = bpy.data.textures.new(f'{name}{n}', kind)
        tex.noise_scale = 1.0 / scale
        if kind == 'VORONOI':
            tex.distance_metric = 'DISTANCE'
        mod = high.modifiers.new(name, 'DISPLACE')
        mod.texture = tex
        mod.strength = strength
        mod.texture_coords = 'OBJECT'
        bpy.ops.object.modifier_apply(modifier=name)
    # Seat it on the ground: its lowest point at 0.
    lowest = min(v.co.z for v in high.data.vertices)
    for v in high.data.vertices:
        v.co.z -= lowest

    # The light mesh: a copy decimated to about two thousand triangles, unwrapped.
    bpy.ops.object.duplicate()
    low = bpy.context.active_object
    low.name = f'clod_{n}'
    dec = low.modifiers.new('dec', 'DECIMATE')
    dec.ratio = 2000 / len(low.data.polygons)
    bpy.ops.object.modifier_apply(modifier='dec')
    bpy.ops.object.shade_smooth()
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(island_margin=0.02)
    bpy.ops.object.mode_set(mode='OBJECT')

    # The clod's material on the high mesh: pits and crumbs darker, the rest near white; wet roughness.
    mat = bpy.data.materials.new(f'Clod{n}')
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    bsdf = nodes['Principled BSDF']
    coord = nodes.new('ShaderNodeTexCoord')
    pits = nodes.new('ShaderNodeTexVoronoi'); pits.inputs['Scale'].default_value = 14.0
    grain = nodes.new('ShaderNodeTexNoise'); grain.inputs['Scale'].default_value = 60.0; grain.inputs['Detail'].default_value = 6.0
    for t in (pits, grain):
        links.new(coord.outputs['Object'], t.inputs['Vector'])
    ramp = nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.0; ramp.color_ramp.elements[0].color = (0.62, 0.6, 0.58, 1)
    ramp.color_ramp.elements[1].position = 0.25; ramp.color_ramp.elements[1].color = (0.93, 0.92, 0.9, 1)
    links.new(pits.outputs['Distance'], ramp.inputs['Fac'])
    speck = nodes.new('ShaderNodeMixRGB'); speck.blend_type = 'MULTIPLY'; speck.inputs['Fac'].default_value = 0.12
    links.new(ramp.outputs['Color'], speck.inputs['Color1']); links.new(grain.outputs['Color'], speck.inputs['Color2'])
    links.new(speck.outputs['Color'], bsdf.inputs['Base Color'])
    rough = nodes.new('ShaderNodeMapRange'); rough.inputs['To Min'].default_value = 0.55; rough.inputs['To Max'].default_value = 0.75
    links.new(grain.outputs['Fac'], rough.inputs['Value']); links.new(rough.outputs['Result'], bsdf.inputs['Roughness'])
    high.data.materials.append(mat)

    # Bake the high clod onto the light one's UVs.
    bake_mat = bpy.data.materials.new('Bake')
    bake_mat.use_nodes = True
    low.data.materials.clear(); low.data.materials.append(bake_mat)
    bn = bake_mat.node_tree.nodes
    scene.render.bake.use_selected_to_active = True
    scene.render.bake.cage_extrusion = 0.08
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

    albedo = bake('DIFFUSE', f'clod_{n}_basecolor', 'sRGB')
    normal = bake('NORMAL', f'clod_{n}_normal', 'Non-Color')
    roughness = bake('ROUGHNESS', f'clod_{n}_roughness', 'Non-Color')

    final = bpy.data.materials.new('Clod')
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
    bpy.ops.export_scene.gltf(filepath=os.path.join(folder, f'clod_{n}.gltf'), export_format='GLTF_SEPARATE',
                              use_selection=True, export_image_format='AUTO')
    print('baked clod', n, len(low.data.polygons), 'faces')
