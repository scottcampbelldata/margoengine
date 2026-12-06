"""Create the installable add-on without dependencies or generated Python caches."""
from pathlib import Path
import tomllib
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parent
manifest = tomllib.loads((root / "blender_manifest.toml").read_text(encoding="utf-8"))


def package(destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(destination, "w", ZIP_DEFLATED) as archive:
        for name in ("blender_manifest.toml", "__init__.py", "exporter.py", "animation.py", "objects.py", "lightmaps.py", "nodes.py", "bake.py", "cleanup.py", "curves.py", "grade.py", "gltfmat.py", "library.py", "library_ui.py", "live.py", "lod.py", "meshdata.py", "scalar_maps.py", "writer.py"):
            archive.write(root / name, manifest["id"] + "/" + name)
        for name in ("LICENSE", "NOTICE"):
            archive.write(root.parents[1] / name, manifest["id"] + "/" + name)


if __name__ == "__main__":
    destination = root.parents[1] / "dist" / f"margo-blender-addon-v{manifest['version']}.zip"
    package(destination)
    print(destination)
