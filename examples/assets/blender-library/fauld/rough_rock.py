# Poly Haven's rock_07 scan is a smooth stone (its roughness channel 0.23 to 0.35, mean 0.30), so the Fauld blast's
# thrown mudstone drew glossy and wet. This writes rock_07_mudstone.gltf beside it: the same mesh and maps, its ARM map's
# roughness (green) remapped to freshly broken mudstone, 0.85 at the scan's mean, keeping the scan's own variation (a
# model choice: no measured roughness of broken Mercia mudstone was found; @margoengine/materials' rough stones are 0.8
# to 1). A glTF roughness factor only scales the map down, so the map itself has to change.
#   Blender --background --python examples/assets/blender-library/fauld/rough_rock.py -- <library>/big-burn-1910/rocks/rock_07
import sys, os, json, bpy

folder = sys.argv[sys.argv.index('--') + 1]
src = os.path.join(folder, 'textures', 'rock_07_arm_2k.jpg')
img = bpy.data.images.load(src)
img.colorspace_settings.name = 'Non-Color'
px = list(img.pixels)
for i in range(1, len(px), 4):
    px[i] = min(1.0, max(0.0, 0.85 + (px[i] - 0.30)))
out = bpy.data.images.new('rock_07_arm_mudstone', img.size[0], img.size[1])
out.colorspace_settings.name = 'Non-Color'
out.pixels = px
out.filepath_raw = os.path.join(folder, 'textures', 'rock_07_arm_mudstone_2k.png')
out.file_format = 'PNG'
out.save()
with open(os.path.join(folder, 'rock_07_2k.gltf')) as f:
    gltf = json.load(f)
for image in gltf['images']:
    if image['uri'].endswith('rock_07_arm_2k.jpg'):
        image['uri'] = 'textures/rock_07_arm_mudstone_2k.png'
        image['mimeType'] = 'image/png'
with open(os.path.join(folder, 'rock_07_mudstone.gltf'), 'w') as f:
    json.dump(gltf, f)
print('wrote rock_07_mudstone.gltf')
