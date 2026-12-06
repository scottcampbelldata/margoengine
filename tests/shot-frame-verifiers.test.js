// The shot tool's dry run (cli.mjs --check) refuses a world shot whose page loads no frame verifier, which a render only
// found at its first frame on the render machine (job 90310491, examples/library-check). Needs the gltf and scatter
// packages built, as every shot does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkFrameVerifiers } from '../tools/shot/film-contact-source.mjs';

test('a world shot page must load the scene and scatter frame verifiers; a card needs none', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'frame-verifiers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const page = (name, src) => {
    writeFileSync(join(root, name + '.mjs'), src);
    writeFileSync(join(root, name + '.html'), `<script type="module" src="./${name}.mjs"></script>`);
    return { path: join(root, name + '.html') };
  };
  const bare = page('bare', "import { heightfieldGeometry } from '@margoengine/terrain'; globalThis.x = heightfieldGeometry;");
  assert.throws(() => checkFrameVerifiers(bare), /verify-scene-contacts and verify-scatter-contacts verifier, which no module/);
  const half = page('half', "import { bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics'; globalThis.x = bindGLTFCollisionSurfaces;");
  assert.throws(() => checkFrameVerifiers(half), /verify-scatter-contacts verifier, which no module/);
  const both = page(
    'both',
    "import { bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics'; import '@margoengine/scatter/contact-check'; globalThis.x = bindGLTFCollisionSurfaces;",
  );
  assert.deepEqual(checkFrameVerifiers(both), ['verify-scene-contacts', 'verify-scatter-contacts']);
  assert.deepEqual(checkFrameVerifiers(bare, { graphicsOnly: true }), []);
  // A module that cannot load leaves the answer unknown: refused, never passed.
  const broken = page('broken', "import '@margoengine/no-such-package'; globalThis.x = 1;");
  assert.throws(() => checkFrameVerifiers(broken), /cannot tell whether the page loads the frame verifiers/);
});
