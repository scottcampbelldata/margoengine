import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DOMOverlay,
  domOverlaySessionOptions,
  ImageTracking,
  imageTrackingSessionOptions,
  MeshDetection,
  PersistentAnchors,
} from '../dist/ar-extra.js';
const identity = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
function fixture(features) {
  const session = new EventTarget();
  session.enabledFeatures = features;
  const listeners = new Set();
  const host = {
    session,
    referenceSpace: {},
    onFrame(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const frame = {
    session,
    getPose(space) {
      return space.pose === null ? null : { transform: { matrix: space.pose ?? identity() } };
    },
  };
  return {
    session,
    host,
    frame,
    listeners,
    step() {
      for (const fn of [...listeners]) fn({ frame });
    },
  };
}
test('DOM overlay negotiates root without mutating other options and removes select listeners', () => {
  const f = fixture(['dom-overlay']),
    root = new EventTarget();
  root.nodeType = 1;
  const base = { requiredFeatures: ['anchors'], init: { custom: true } },
    options = domOverlaySessionOptions(root, base);
  assert.deepEqual(options.requiredFeatures, ['anchors', 'dom-overlay']);
  assert.equal(options.init.domOverlay.root, root);
  assert.deepEqual(base.init, { custom: true });
  const overlay = DOMOverlay.attach(f.host, root);
  const event = new Event('beforexrselect', { cancelable: true });
  root.dispatchEvent(event);
  assert.ok(event.defaultPrevented);
  overlay.dispose();
  const next = new Event('beforexrselect', { cancelable: true });
  root.dispatchEvent(next);
  assert.equal(next.defaultPrevented, false);
});
test('DOM overlay abort and native session end release handling and leave the root owned by caller', () => {
  for (const abort of [false, true]) {
    const f = fixture(['dom-overlay']),
      root = new EventTarget(),
      controller = new AbortController();
    root.nodeType = 1;
    DOMOverlay.attach(f.host, root, { signal: controller.signal });
    abort ? controller.abort() : f.session.dispatchEvent(new Event('end'));
    const event = new Event('beforexrselect', { cancelable: true });
    root.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
    assert.equal(root.nodeType, 1);
  }
});
test('image tracking explicitly negotiates current and legacy modules with copied physical widths', () => {
  const image = {},
    images = [{ image, widthInMeters: 0.2 }],
    current = imageTrackingSessionOptions(images);
  assert.deepEqual(current.requiredFeatures, ['marker-tracking']);
  assert.equal(current.init.trackedImages[0].image, image);
  images[0].widthInMeters = 0.4;
  assert.equal(current.init.trackedImages[0].widthInMeters, 0.2);
  assert.deepEqual(imageTrackingSessionOptions(images, { legacy: true }).requiredFeatures, ['image-tracking']);
  for (const widthInMeters of [0, -1, Infinity, NaN])
    assert.throws(() => imageTrackingSessionOptions([{ image, widthInMeters }]), RangeError);
});
for (const legacy of [false, true])
  test(`image observations and scores use the ${legacy ? 'legacy' : 'current'} native module`, async () => {
    const f = fixture([legacy ? 'image-tracking' : 'marker-tracking']);
    // Chrome's shipped module names it getTrackedImageScores (KB-XR-IMAGESCORES1); the draft, getImageTrackability.
    f.session[legacy ? 'getTrackedImageScores' : 'getImageTrackability'] = async () => ['trackable'];
    const tracker = ImageTracking.attach(f.host);
    assert.deepEqual(await tracker.trackability(), ['trackable']);
    const matrix = identity(),
      space = { pose: matrix };
    f.frame.getImageTrackingResults = () => [
      { index: 2, imageSpace: space, trackingState: 'emulated', measuredWidthInMeters: 0.21 },
    ];
    f.step();
    matrix[12] = 5;
    assert.equal(tracker.images.get(2).matrix[12], 0);
    space.pose = null;
    f.step();
    assert.equal(tracker.images.get(2).matrix, null);
    f.frame.getImageTrackingResults = () => [];
    f.step();
    assert.equal(tracker.images.size, 0);
    tracker.dispose();
    assert.equal(f.listeners.size, 0);
    await assert.rejects(tracker.trackability(), /disposed/);
  });
test('image score waits abort independently and session end cancels pending scores', async () => {
  const f = fixture(['marker-tracking']);
  f.session.getImageTrackability = () => new Promise(() => {});
  const tracker = ImageTracking.attach(f.host),
    controller = new AbortController(),
    wait = tracker.trackability(controller.signal);
  controller.abort();
  await assert.rejects(wait, { name: 'AbortError' });
  const pending = tracker.trackability();
  f.session.dispatchEvent(new Event('end'));
  await assert.rejects(pending, /disposed/);
});
test('mesh geometry copies only on native changes, while poses update each frame', async () => {
  const f = fixture(['mesh-detection']),
    events = [],
    source = {
      meshSpace: { pose: identity() },
      vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      lastChangedTime: 1,
      semanticLabel: 'wall',
    };
  f.frame.detectedMeshes = new Set([source]);
  const tracker = await MeshDetection.create(f.host, {
    onAdd: (r) => events.push(['add', r]),
    onChange: (r) => events.push(['change', r]),
    onRemove: (r) => events.push(['remove', r]),
  });
  f.step();
  const first = tracker.meshes.get(source);
  source.vertices[0] = 9;
  source.meshSpace.pose[12] = 2;
  f.step();
  const moved = tracker.meshes.get(source);
  assert.equal(moved.vertices, first.vertices);
  assert.equal(moved.vertices[0], 0);
  assert.equal(moved.matrix[12], 2);
  assert.equal(first.matrix[12], 0);
  assert.equal(events.length, 1);
  source.lastChangedTime = 2;
  f.step();
  assert.equal(tracker.meshes.get(source).vertices[0], 9);
  assert.equal(events[1][0], 'change');
  f.frame.detectedMeshes.clear();
  f.step();
  assert.equal(events[2][0], 'remove');
  tracker.dispose();
  assert.equal(f.listeners.size, 0);
});
function anchors() {
  const f = fixture(['anchors']),
    removed = [],
    restored = [],
    handles = [];
  f.session.persistentAnchors = handles;
  f.session.deletePersistentAnchor = async (handle) => {
    removed.push(handle);
    const i = handles.indexOf(handle);
    if (i >= 0) handles.splice(i, 1);
  };
  f.session.restorePersistentAnchor = async (handle) => {
    const anchor = {
      anchorSpace: {},
      delete() {
        restored.push(handle);
      },
    };
    return anchor;
  };
  return { ...f, removed, restored, handles, tracker: PersistentAnchors.attach(f.host) };
}
test('persistent handles survive tracker/session disposal and delete only on explicit request', async () => {
  const f = anchors(),
    anchor = {
      async requestPersistentHandle() {
        f.handles.push('saved');
        return 'saved';
      },
    };
  assert.equal(await f.tracker.save(anchor), 'saved');
  const snapshot = f.tracker.handles;
  f.handles.push('other');
  assert.deepEqual(snapshot, ['saved']);
  const tracked = await f.tracker.restore('saved');
  assert.equal(typeof tracked.delete, 'function');
  await f.tracker.delete('other');
  assert.deepEqual(f.removed, ['other']);
  f.tracker.dispose();
  assert.deepEqual(f.handles, ['saved']);
  await assert.rejects(f.tracker.restore('saved'), /disposed/);
});
test('aborted new saves remove unclaimed handles while existing saved handles remain', async () => {
  for (const existing of [false, true]) {
    const f = anchors(),
      controller = new AbortController();
    if (existing) f.handles.push('handle');
    const anchor = {
      async requestPersistentHandle() {
        if (!existing) f.handles.push('handle');
        controller.abort();
        return 'handle';
      },
    };
    await assert.rejects(f.tracker.save(anchor, controller.signal), { name: 'AbortError' });
    assert.deepEqual(f.removed, existing ? [] : ['handle']);
    f.tracker.dispose();
  }
});
test('concurrent save/restore waiters cannot cancel another caller ownership', async () => {
  const f = anchors(),
    controller = new AbortController();
  let resolveSave,
    calls = 0;
  const anchor = {
    requestPersistentHandle() {
      calls++;
      return new Promise((resolve) => (resolveSave = resolve));
    },
  };
  const abandoned = f.tracker.save(anchor, controller.signal),
    claimed = f.tracker.save(anchor);
  controller.abort();
  resolveSave('shared');
  await assert.rejects(abandoned, { name: 'AbortError' });
  assert.equal(await claimed, 'shared');
  assert.equal(calls, 1);
  assert.deepEqual(f.removed, []);
  let resolveRestore;
  f.session.restorePersistentAnchor = () => new Promise((resolve) => (resolveRestore = resolve));
  const stopped = new AbortController(),
    a = f.tracker.restore('shared', stopped.signal),
    b = f.tracker.restore('shared');
  stopped.abort();
  let deleted = 0;
  const restored = {
    delete() {
      deleted++;
    },
  };
  resolveRestore(restored);
  await assert.rejects(a, { name: 'AbortError' });
  assert.equal(await b, restored);
  assert.equal(deleted, 0);
  f.tracker.dispose();
});
test('aborted restore releases new native tracking without deleting its stored handle', async () => {
  const f = anchors(),
    controller = new AbortController();
  f.session.restorePersistentAnchor = async (handle) => {
    controller.abort();
    return {
      delete() {
        f.restored.push(handle);
      },
    };
  };
  await assert.rejects(f.tracker.restore('saved', controller.signal), { name: 'AbortError' });
  assert.deepEqual(f.restored, ['saved']);
  assert.deepEqual(f.removed, []);
  f.tracker.dispose();
});
test('disposing from a mesh callback stops the current observation batch', async () => {
  const f = fixture(['mesh-detection']),
    make = () => ({
      meshSpace: {},
      vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      lastChangedTime: 0,
    });
  f.frame.detectedMeshes = new Set([make(), make()]);
  let adds = 0,
    tracker;
  tracker = await MeshDetection.create(f.host, {
    onAdd() {
      adds++;
      tracker.dispose();
    },
  });
  f.step();
  assert.equal(adds, 1);
  assert.equal(tracker.meshes.size, 0);
  assert.equal(f.listeners.size, 0);
});

test('marker tracking module: discovered markers, payload, extent, pause and module detection (KB-XR-MARKERS1)', async () => {
  const { MarkerTracking, markerTrackingSessionOptions, trackingModule } = await import('../dist/ar-extra.js');
  assert.deepEqual(markerTrackingSessionOptions({ requiredFeatures: ['hit-test'] }).requiredFeatures, [
    'hit-test',
    'marker-tracking',
  ]);
  assert.equal(markerTrackingSessionOptions().init, undefined, 'the marker module takes no targets');
  const f = fixture(['marker-tracking']);
  f.session.markerTrackingActive = true;
  // As the draft's steps: both methods throw InvalidStateError unless an animation frame is active.
  let inFrame = false;
  const set = (active) => () => {
    if (!inFrame) throw new DOMException('no active animation frame', 'InvalidStateError');
    f.session.markerTrackingActive = active;
  };
  f.session.pauseMarkerTracking = set(false);
  f.session.resumeMarkerTracking = set(true);
  const frame = () => {
    inFrame = true;
    try {
      f.step();
    } finally {
      inFrame = false;
    }
  };
  assert.equal(trackingModule(f.session), 'markers');
  assert.throws(() => ImageTracking.attach(f.host), /MarkerTracking/);
  const seen = [];
  const tracker = MarkerTracking.attach(f.host, { onUpdate: (m) => seen.push(m.length) });
  const matrix = identity(),
    extent = { widthInMeters: 0.1, heightInMeters: 0.1 };
  // The draft keeps one XRMarker object per marker for as long as the session holds it.
  const found = { markerSpace: { pose: matrix }, payloadString: 'https://example.test', extent },
    held = { markerSpace: { pose: null }, payloadString: null, extent: null };
  f.frame.getMarkerTrackingResults = () => [
    { marker: found, trackingState: 'tracked' },
    { marker: held, trackingState: 'emulated' },
  ];
  frame();
  matrix[12] = 3;
  extent.widthInMeters = 9;
  const [a, b] = tracker.markers;
  assert.equal(a.payload, 'https://example.test');
  assert.deepEqual(a.extent, { widthInMeters: 0.1, heightInMeters: 0.1 });
  assert.equal(a.matrix[12], 0, 'poses are copied');
  assert.deepEqual([b.trackingState, b.payload, b.extent, b.matrix], ['emulated', null, null, null]);
  assert.notEqual(a.id, b.id);
  f.frame.getMarkerTrackingResults = () => [
    { marker: held, trackingState: 'tracked' },
    { marker: found, trackingState: 'tracked' },
  ];
  frame();
  assert.deepEqual(
    tracker.markers.map((m) => m.id),
    [b.id, a.id],
    'an id follows its marker object across frames',
  );
  assert.equal(tracker.active, true);
  tracker.pause(); // a button's call, outside any frame
  assert.equal(tracker.active, false);
  assert.equal(f.session.markerTrackingActive, true, 'the session is asked inside the next frame');
  frame();
  assert.equal(f.session.markerTrackingActive, false);
  tracker.resume();
  assert.equal(tracker.active, true);
  frame();
  assert.equal(f.session.markerTrackingActive, true);
  f.frame.getMarkerTrackingResults = () => [];
  frame();
  assert.deepEqual(seen, [2, 2, 2, 2, 0]);
  f.session.dispatchEvent(new Event('end'));
  assert.equal(f.listeners.size, 0);
  assert.equal(tracker.markers.length, 0);
  assert.throws(() => tracker.pause(), /disposed/);
  // The image tracking module is told apart and refused, and a session without pause reports unsupported.
  const images = fixture(['marker-tracking']);
  images.session.getImageTrackability = async () => [];
  assert.equal(trackingModule(images.session), 'images');
  assert.throws(() => MarkerTracking.attach(images.host), /ImageTracking/);
  const bare = fixture(['marker-tracking']);
  assert.equal(trackingModule(bare.session), null);
  assert.throws(() => MarkerTracking.attach(bare.host).pause(), /pauseMarkerTracking/);
  assert.throws(() => MarkerTracking.attach(fixture(['hit-test']).host), /marker-tracking/);
});
