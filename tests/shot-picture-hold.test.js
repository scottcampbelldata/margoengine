import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkFilmContactSource, recordFilmSources } from '../tools/shot/film-contact-source.mjs';
import { verifiedDelivery } from '../tools/shot/verify-delivery.mjs';
import { checkPictureHold, PICTURE_HOLD, REJECTED_PICTURE_SOURCES } from '../tools/shot/picture-hold.mjs';

test('a rejected picture hold blocks preflight, capture and delivery', async (t) => {
  const project = mkdtempSync(join(tmpdir(), 'margo-picture-hold-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const revision = join(project, 'revision');
  mkdirSync(revision);
  const page = join(revision, 'shot.html');
  writeFileSync(page, '<script type="module">const shot = 1;</script>');
  assert.doesNotThrow(() => checkFilmContactSource(page));
  const hold = join(project, PICTURE_HOLD);
  writeFileSync(hold, JSON.stringify({ version: 1, reason: 'Look rejected by the director' }));
  const refused = /Picture render blocked: Look rejected by the director/;
  assert.throws(() => checkPictureHold(page), refused);
  assert.throws(() => checkFilmContactSource(page), refused);
  assert.throws(() => recordFilmSources([page]), refused);
  // A prior capture or receipt is unnecessary to establish the hold.
  await assert.rejects(verifiedDelivery(join(revision, 'cached.mp4')), refused);
  writeFileSync(hold, '{"version":1}');
  assert.throws(() => recordFilmSources([page]), /Invalid picture hold/);
  rmSync(hold);
  assert.doesNotThrow(() => recordFilmSources([page]));
  const renamed = join(revision, 'a-new-name.html');
  const html = '<script type="module">const shot = 1;</script>';
  writeFileSync(renamed, html);
  writeFileSync(
    join(project, REJECTED_PICTURE_SOURCES),
    JSON.stringify({
      version: 1,
      sha256: [createHash('sha256').update(html).digest('hex')],
    }),
  );
  assert.throws(() => recordFilmSources([renamed]), /Rejected picture source/);
  writeFileSync(renamed, '<script type="module">const shot = 2;</script>');
  assert.doesNotThrow(() => recordFilmSources([renamed]));
});

test('a different scene cannot bring back a rejected model under a different name', (t) => {
  const project = mkdtempSync(join(tmpdir(), 'margo-rejected-model-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const page = join(project, 'new-look.html');
  const model = join(project, 'renamed-console.gltf');
  writeFileSync(
    page,
    `<script type="module">
    import {createStage} from '@margoengine/stage';
    import {loadGLTF} from '@margoengine/gltf/pbr';
    const stage=await createStage('#canvas');
    const consoleModel=await loadGLTF(stage.engine,'./renamed-console.gltf');
  </script>`,
  );
  const rejected = '{"asset":{"version":"2.0"},"extras":{"design":"rejected console"}}';
  writeFileSync(model, rejected);
  assert.doesNotThrow(() => recordFilmSources([page]));
  writeFileSync(
    join(project, REJECTED_PICTURE_SOURCES),
    JSON.stringify({
      version: 1,
      sha256: [createHash('sha256').update(rejected).digest('hex')],
    }),
  );
  assert.throws(() => recordFilmSources([page]), /Rejected picture source.*renamed-console/);
  writeFileSync(model, '{"asset":{"version":"2.0"},"extras":{"design":"new console"}}');
  assert.doesNotThrow(() => recordFilmSources([page]));
});
