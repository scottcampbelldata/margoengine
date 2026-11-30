# Bakes a gypsum rock material onto the Fauld library's four gypsum blocks (crater_gypsum_1..4.gltf), on their own UVs:
# a white-grey alabaster (mean linear albedo about 0.7: blast-thrown Mercia gypsum, duller than the clean mineral's
# measured 0.95) with thin red-brown marl partings and fine grain, its roughness 0.85 to 0.95 and a bump of the same
# noise; written as crater_gypsum_N_textured.gltf beside each, with its base colour, normal and roughness maps.
#   Blender --background --python examples/assets/blender-library/fauld/bake_gypsum.py -- <library>/margo-library/fauld/crater
import sys, os, bpy

folder = sys.argv[sys.argv.index('--') + 1]
SIZE = 1024

for n in (1, 2, 3, 4):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 16
    scene.cycles.device = 'CPU'
    bpy.ops.import_scene.gltf(filepath=os.path.join(folder, f'crater_gypsum_{n}.gltf'))
    obj = next(o for o in scene.objects if o.type == 'MESH')
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.shade_smooth()

    # The procedural gypsum, in object space so each block's grain follows its own shape.
    mat = bpy.data.materials.new(f'Gypsum{n}')
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    bsdf = nodes['Principled BSDF']
    coord = nodes.new('ShaderNodeTexCoord')
    grain = nodes.new('ShaderNodeTexNoise'); grain.inputs['Scale'].default_value = 40.0; grain.inputs['Detail'].default_value = 8.0
    mottle = nodes.new('ShaderNodeTexNoise'); mottle.inputs['Scale'].default_value = 3.0; mottle.inputs['Detail'].default_value = 4.0
    bands = nodes.new('ShaderNodeTexWave'); bands.inputs['Scale'].default_value = 1.2; bands.inputs['Distortion'].default_value = 14.0
    bands.inputs['Detail'].default_value = 3.0
    for t in (grain, mottle, bands):
        links.new(coord.outputs['Object'], t.inputs['Vector'])
    # Partings: the wave's narrow crests, red-brown marl.
    part = nodes.new('ShaderNodeValToRGB')
    part.color_ramp.elements[0].position = 0.955; part.color_ramp.elements[0].color = (0, 0, 0, 1)
    part.color_ramp.elements[1].position = 0.985; part.color_ramp.elements[1].color = (1, 1, 1, 1)
    links.new(bands.outputs['Fac'], part.inputs['Fac'])
    tone = nodes.new('ShaderNodeValToRGB')
    tone.color_ramp.elements[0].position = 0.3; tone.color_ramp.elements[0].color = (0.6, 0.59, 0.56, 1)
    tone.color_ramp.elements[1].position = 0.75; tone.color_ramp.elements[1].color = (0.8, 0.79, 0.76, 1)
    links.new(mottle.outputs['Fac'], tone.inputs['Fac'])
    fine = nodes.new('ShaderNodeMixRGB'); fine.blend_type = 'MULTIPLY'; fine.inputs['Fac'].default_value = 0.15
    links.new(tone.outputs['Color'], fine.inputs['Color1']); links.new(grain.outputs['Color'], fine.inputs['Color2'])
    marl = nodes.new('ShaderNodeMixRGB'); marl.inputs['Color2'].default_value = (0.27, 0.15, 0.1, 1)
    patch = nodes.new('ShaderNodeMath'); patch.operation = 'MULTIPLY'
    links.new(part.outputs['Color'], patch.inputs[0]); links.new(mottle.outputs['Fac'], patch.inputs[1])
    links.new(patch.outputs['Value'], marl.inputs['Fac']); links.new(fine.outputs['Color'], marl.inputs['Color1'])
    links.new(marl.outputs['Color'], bsdf.inputs['Base Color'])
    rough = nodes.new('ShaderNodeMapRange'); rough.inputs['To Min'].default_value = 0.85; rough.inputs['To Max'].default_value = 0.95
    links.new(grain.outputs['Fac'], rough.inputs['Value']); links.new(rough.outputs['Result'], bsdf.inputs['Roughness'])
    bump = nodes.new('ShaderNodeBump'); bump.inputs['Strength'].default_value = 0.6; bump.inputs['Distance'].default_value = 0.02
    height = nodes.new('ShaderNodeMath'); height.operation = 'ADD'
    links.new(grain.outputs['Fac'], height.inputs[0]); links.new(mottle.outputs['Fac'], height.inputs[1])
    links.new(height.outputs['Value'], bump.inputs['Height']); links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    obj.data.materials.clear(); obj.data.materials.append(mat)

    def bake(kind, name, colorspace):
        img = bpy.data.images.new(name, SIZE, SIZE)
        img.colorspace_settings.name = colorspace
        node = nodes.new('ShaderNodeTexImage'); node.image = img
        nodes.active = node
        if kind == 'DIFFUSE':
            bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, margin=8)
        else:
            bpy.ops.object.bake(type=kind, margin=8)
        img.filepath_raw = os.path.join(folder, f'{name}.png'); img.file_format = 'PNG'; img.save()
        nodes.remove(node)
        return img

    albedo = bake('DIFFUSE', f'crater_gypsum_{n}_basecolor', 'sRGB')
    normal = bake('NORMAL', f'crater_gypsum_{n}_normal', 'Non-Color')
    roughness = bake('ROUGHNESS', f'crater_gypsum_{n}_roughness', 'Non-Color')

    # The baked material: maps only, for glTF.
    baked = bpy.data.materials.new('Gypsum')
    baked.use_nodes = True
    bn, bl = baked.node_tree.nodes, baked.node_tree.links
    out = bn['Principled BSDF']
    a = bn.new('ShaderNodeTexImage'); a.image = albedo; bl.new(a.outputs['Color'], out.inputs['Base Color'])
    r = bn.new('ShaderNodeTexImage'); r.image = roughness; bl.new(r.outputs['Color'], out.inputs['Roughness'])
    nm = bn.new('ShaderNodeNormalMap'); t = bn.new('ShaderNodeTexImage'); t.image = normal
    bl.new(t.outputs['Color'], nm.inputs['Color']); bl.new(nm.outputs['Normal'], out.inputs['Normal'])
    obj.data.materials.clear(); obj.data.materials.append(baked)
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(folder, f'crater_gypsum_{n}_textured.gltf'),
        export_format='GLTF_SEPARATE', use_selection=True, export_image_format='AUTO')
    print('baked', n)
