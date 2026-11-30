// Concurrent loads attach in call order, whatever order their downloads finish (KB-FILMS-WAKEREPLAY1): every model is a
// frame-graph pass of order 1 and core keeps equal orders in the order they were added, so attaching on arrival drew the
// models in network order and a replay of a film frame drew coplanar seams differently from its first render.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadGLTF, parseGLTFAsync } from '../dist/pbr.js';
import { materialQuad } from '../../../tests/support/materials-fixture.js';
import { headless, headlessModels } from '../../../tests/support/pbr-snapshot.js';

const withEngine = (run) =>
  headlessModels(async () => {
    const engine = await headless();
    try {
      return await run(engine);
    } finally {
      engine.dispose();
    }
  });

/** A .gltf at `/<name>.gltf` with its buffers at `/<name><i>.bin`, as served files. */
function files(name) {
  const { doc, buffers } = materialQuad();
  const served = {};
  doc.buffers.forEach((def, i) => {
    def.uri = `${name}${i}.bin`;
    served[`/${name}${i}.bin`] = new Uint8Array(buffers[i].buffer, buffers[i].byteOffset, buffers[i].byteLength);
  });
  doc.nodes[0].name = name;
  served[`/${name}.gltf`] = JSON.stringify(doc);
  return served;
}

/** A fetch whose `/<held>.gltf` answers only once `release()` is called; every other file answers at once. */
function server(held, ...names) {
  const all = Object.assign({}, ...names.map(files));
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === `/${held}.gltf`) {
      await gate;
      init?.signal?.throwIfAborted();
      if (all.fail) throw new TypeError('network down');
    }
    return new Response(all[path]);
  };
  return { fetch, release, all };
}

const attached = (engine) => [...engine.plugins.values()].map((model) => model.nodes?.[0]?.name).filter(Boolean);

test('two loads whose downloads finish in reverse order attach in the order they were called', () =>
  withEngine(async (engine) => {
    const { fetch, release } = server('first', 'first', 'second');
    const first = loadGLTF(engine, 'https://example.test/first.gltf', { fetch });
    const second = loadGLTF(engine, 'https://example.test/second.gltf', { fetch });
    let secondDone = false;
    void second.then(() => (secondDone = true));
    // The second file is downloaded and decoded but waits for the first, which is still on its way.
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(secondDone, false, 'the later call attached before the earlier one');
    assert.deepEqual(attached(engine), []);
    release();
    const models = await Promise.all([first, second]);
    assert.deepEqual(attached(engine), ['first', 'second']);
    assert.deepEqual(
      models.map((model) => model.name),
      [...engine.plugins.keys()].filter((name) => name.startsWith('gltf/pbr:')),
    );
  }));

test('a failed earlier load does not hold up the loads after it', () =>
  withEngine(async (engine) => {
    const { fetch, release, all } = server('first', 'first', 'second');
    all.fail = true;
    const first = loadGLTF(engine, 'https://example.test/first.gltf', { fetch });
    const second = loadGLTF(engine, 'https://example.test/second.gltf', { fetch });
    release();
    await assert.rejects(first, /network down/);
    await second;
    assert.deepEqual(attached(engine), ['second']);
  }));

test('a load aborted while it waits for its turn rejects at once and attaches nothing', () =>
  withEngine(async (engine) => {
    const { fetch, release } = server('first', 'first', 'second');
    const first = loadGLTF(engine, 'https://example.test/first.gltf', { fetch });
    const controller = new AbortController();
    const second = loadGLTF(engine, 'https://example.test/second.gltf', { fetch, signal: controller.signal });
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
    controller.abort(new DOMException('stop', 'AbortError'));
    await assert.rejects(second, (error) => error.name === 'AbortError');
    release();
    await first;
    assert.deepEqual(attached(engine), ['first']);
  }));

test('in-memory parses take their turn behind an earlier download', () =>
  withEngine(async (engine) => {
    const { fetch, release } = server('first', 'first');
    const first = loadGLTF(engine, 'https://example.test/first.gltf', { fetch });
    const { doc, buffers } = materialQuad();
    doc.nodes[0].name = 'parsed';
    const parsed = parseGLTFAsync(engine, doc, buffers);
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(attached(engine), []);
    release();
    await Promise.all([first, parsed]);
    assert.deepEqual(attached(engine), ['first', 'parsed']);
  }));
