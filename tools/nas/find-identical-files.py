"""Find byte-identical artifacts on a NAS before copying production files."""
import argparse
from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
import hashlib
import json
import os
from pathlib import Path


def file_hash(path):
    before = os.stat(path, follow_symlinks=False)
    with open(path, "rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    after = os.stat(path, follow_symlinks=False)
    if (after.st_size, after.st_mtime_ns) != (before.st_size, before.st_mtime_ns):
        raise OSError("File changed while hashing: " + os.fspath(path))
    return after.st_size, digest


def read_folder(folder, wanted):
    children = []
    copies = []
    with os.scandir(folder) as entries:
        for entry in entries:
            if entry.is_symlink() or entry.is_junction():
                continue
            if entry.is_dir(follow_symlinks=False):
                children.append(entry.path)
            elif entry.is_file(follow_symlinks=False) and entry.stat(follow_symlinks=False).st_size in wanted:
                size, digest = file_hash(entry.path)
                if digest in wanted.get(size, ()):
                    copies.append((digest, entry.path))
    return children, copies


def find_identical(root, sources, workers=12):
    """Check every regular file under root without following links or omitting inaccessible directories."""
    if not sources or workers < 1 or workers > 32:
        raise ValueError("Provide at least one source and 1 to 32 workers")
    entries = []
    wanted = {}
    for item in sources:
        source = Path(item["source"])
        size, digest = file_hash(source)
        entry = {**item, "size": size, "sha256": digest}
        entry.pop("matched", None)
        entries.append(entry)
        wanted.setdefault(size, set()).add(digest)

    found = {}
    pending = deque([os.fspath(root)])
    running = set()
    with ThreadPoolExecutor(max_workers=workers) as executor:
        while pending or running:
            while pending and len(running) < workers:
                running.add(executor.submit(read_folder, pending.popleft(), wanted))
            complete, running = wait(running, return_when=FIRST_COMPLETED)
            for future in complete:
                children, copies = future.result()
                pending.extend(children)
                for digest, path in copies:
                    if digest not in found or path < found[digest]:
                        found[digest] = path

    for entry in entries:
        match = found.get(entry["sha256"])
        if match:
            entry["matched"] = match
    return entries


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("plan", type=Path, help="JSON array of records containing a source path")
    parser.add_argument("--workers", type=int, default=12)
    args = parser.parse_args()
    sources = json.loads(args.plan.read_text(encoding="utf-8"))
    results = find_identical(args.root, sources, workers=args.workers)
    args.plan.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    print(f"Checked {len(results)} artifacts against {args.root}.")


if __name__ == "__main__":
    main()