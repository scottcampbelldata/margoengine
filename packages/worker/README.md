# @margoengine/worker

Runs the engine inside a Web Worker on an `OffscreenCanvas`, so a heavy scene never blocks the page's main thread and a busy page never stalls the scene. The helper moves the canvas and keeps the worker told of the page's canvas: its size, position, pixel ratio and visibility, and the input events the worker listens for. Core needs no change and no option: `Engine.create`, `engine.pick`, the frame loop, control packages and the `@margoengine/webgl2-compat/preview` fallback run on the received canvas as they do on the page.

Two entries, one per side. `@margoengine/worker` goes in the page and `@margoengine/worker/canvas` in the worker, so neither side downloads the other's code.

```ts
// page.ts
import { transferCanvas, workerCanvasSupported } from '@margoengine/worker';

const canvas = document.querySelector('canvas')!;
if (!workerCanvasSupported()) throw new Error('Run the scene on the page here');
const worker = new Worker(new URL('./scene-worker.js', import.meta.url), { type: 'module' });
const view = await transferCanvas(canvas, worker, { data: { level: 'plaza' } });

// Later: `view.dispose()` disposes the engine in the worker, then the worker is yours to end.
addEventListener('pagehide', () => {
  view.dispose();
  worker.terminate();
});
```

```ts
// scene-worker.ts
import { box, Engine, PbrMaterial } from '@margoengine/core';
import { OrbitControls } from '@margoengine/controls';
import { receiveCanvas } from '@margoengine/worker/canvas';

const received = await receiveCanvas();
const engine = await Engine.create(received.canvas);
received.attach(engine);
engine.createMesh().setGeometry(box()).setMaterial(new PbrMaterial({ color: '#84d6bd' }));
const controls = new OrbitControls(engine.camera, received.canvas);
engine.onFrame((_, delta) => controls.update(delta));
engine.start();
```

## Page side

`transferCanvas(canvas, worker, options)` resolves with a `WorkerCanvas` once the worker holds the canvas. Either side may start first.

| Option | Default | Meaning |
| --- | --- | --- |
| `data` | `undefined` | Anything structured clone accepts, read in the worker as `received.data`. |
| `transfer` | `[]` | Objects in `data` to transfer instead of copy. |
| `signal` | none | Aborts the wait. A canvas that had not moved yet stays usable. |
| `timeout` | `30000` | Milliseconds to wait for the worker to call `receiveCanvas`. |

It rejects with a `MargoError` whose `code` is `unsupported` (the browser cannot move a canvas), `state` (the canvas has a context or already moved), `failed` (the worker's script failed) or `timeout`.

`view.dispose()`, or `using`, stops forwarding, aborts `received.signal` and disposes an engine that used `received`. A canvas cannot come back from a worker, and the worker keeps running until you call `worker.terminate()`. `workerCanvasSupported()` says whether the browser can do this at all.

Your own `worker.postMessage` traffic is left alone: the link runs on a `MessageChannel` of its own after a short handshake whose messages carry the key `margo-worker-canvas`. Errors in the worker reach `worker.addEventListener('error', ...)`; the engine's default `onError` reports them there.

## Worker side

`receiveCanvas({signal, timeout})` resolves with a `ReceivedCanvas`:

| Member | Meaning |
| --- | --- |
| `canvas` | The `OffscreenCanvas`, with `clientWidth`, `clientHeight`, `getBoundingClientRect`, `style` and the pointer capture methods of the page's canvas. Typed as an element, so it passes to `Engine.create` and to controls. |
| `data` | The page's `data` option. |
| `hidden` | True while the page is hidden. |
| `signal` | Aborts when the page disposes its end. |

`received.attach(engine)` makes the first frame after a background tab step 0, as on the page, and lets the page dispose the engine.

The page posts a size only when it differs from what the worker holds, so an unchanged resize costs no message; the frame loop runs in the worker and the page does no work per frame.

Because `clientWidth` follows the page and the page's `devicePixelRatio` and `margoLow` are copied to the worker, the engine picks the same drawing-buffer size as on the page, and `engine.pick` takes CSS pixels. With `exactSize` the worker owns `canvas.width` and `canvas.height`.

Input events arrive on `received.canvas`, as plain events with the values of the real ones (`clientX`, `pointerId`, `deltaY`, `key`, ...). The page only forwards a type once something in the worker listens for it. Pointer, mouse, wheel, click, context menu and focus events come from the canvas; key events come from the document, since an unfocused canvas gets none, and they land on `received.canvas`, which is where controls listen when an element has no document. A `style` written in the worker (`touchAction`, `cursor`) is set on the page's canvas.

## What differs from the page

- `event.preventDefault()` in a worker comes too late to change anything. The page stops the default of `wheel` and `contextmenu` for you once the worker listens for them, and of nothing else, so keys keep their browser meaning.
- The page captures the pointer on every `pointerdown` the worker listens for, so a drag goes on outside the canvas. `setPointerCapture` in the worker only records it.
- `document` and the rest of the DOM stay on the page. Pointer lock works from the worker; see below.

## Pointer lock from the worker

The received canvas has `requestPointerLock(options)`, `exitPointerLock()` and `pointerLockElement`, and fires
`pointerlockchange` and `pointerlockerror`, so `PointerLockControls` from `@margoengine/controls` works on it as it
does on a page canvas: the worker asks, and the page takes the lock on the real canvas.

```ts
// lock-page.ts
import { transferCanvas } from '@margoengine/worker';

const canvas = document.createElement('canvas');
document.body.append(canvas);
const worker = new Worker(new URL('./lock-worker.js', import.meta.url), { type: 'module' });
using view = await transferCanvas(canvas, worker); // nothing else to do on the page for pointer lock
```

```ts
// lock-worker.ts
import { receiveCanvas } from '@margoengine/worker/canvas';
import { Engine } from 'margoengine/core';
import { PointerLockControls } from 'margoengine/controls';

const view = await receiveCanvas();
const engine = await Engine.create(view.canvas, { backend: 'webgpu' });
view.attach(engine);
const controls = new PointerLockControls(engine.camera, view.canvas);
view.canvas.addEventListener('click', () => controls.lock()); // a forwarded click asks the page for the lock
view.canvas.addEventListener('pointerlockchange', () => console.log('locked:', view.pointerLocked));
view.canvas.addEventListener('keydown', async (event) => {
  if ((event as KeyboardEvent).code !== 'KeyL') return;
  try {
    await view.requestPointerLock({ unadjustedMovement: true, timeout: 5000 }); // raw mouse, where offered
  } catch (error) {
    console.log('no lock:', (error as { code?: string }).code); // failed, timeout or unsupported
  }
});
engine.start();
```

- **Activation.** Browsers lock only shortly after a real user gesture on the page (transient activation). Ask from
  a forwarded `click`, `pointerdown` or `keydown` listener, so the request reaches the page while that gesture still
  counts; a request without one is refused with `pointerlockerror`, and the promise rejects with code `failed`. A
  browser without pointer lock rejects with `unsupported`.
- **State.** `view.pointerLocked` (and `pointerLockElement`) follows the page's native lock events, so it turns false
  when the user presses Escape. `exitPointerLock()` releases this canvas's lock only.
- **Raw input.** `unadjustedMovement: true` asks for mouse movement without OS acceleration where the browser offers
  it; a browser that refuses it rejects, and nothing retries without it.
- **Deadlines and cancellation.** `timeout` (default 10,000 ms) and `signal` bound the wait for an answer from the
  page (code `timeout`, or the signal's reason); they do not withdraw a permission prompt the browser is showing.
  The same request on the page side is `workerCanvas.requestPointerLock(options)`, from `transferCanvas`.
- **Disposal.** When either end is disposed, waiting requests reject and the worker sends no more lock messages.

Tested in `tests/pointer-lock.test.js` and the worker browser check (`npm run test:gpu`).
- `mount` from `@margoengine/stage` builds its canvas in a page. In a worker create the engine and pass it to `new Stage(engine)`.
- Input reaches the worker one message later, and a worker stuck in a long task reads it when the task ends.

## One scene, worker or page (`@margoengine/worker/auto`)

`runScene(canvas, moduleURL, options)` runs a scene module in a worker when the browser can draw there, and on the
page when it cannot, with the same code either way. The module exports `createScene(context)`; there is no page
script and worker script to keep in step.

```ts
// spin-scene.ts
import { Engine } from 'margoengine/core';
import type { SceneContext } from 'margoengine/worker/auto';

export async function createScene({ canvas, data, signal, mode, attach }: SceneContext) {
  const engine = await Engine.create(canvas, { backend: 'webgpu' });
  attach(engine); // sizes, visibility and disposal follow the page's canvas
  console.log(`running on the ${mode}`, (data as { level: string }).level);
  engine.start();
  return { dispose: () => engine.dispose() }; // called once; signal is aborted first
}
```

```ts
// page.ts
import { runScene } from 'margoengine/worker/auto';

const canvas = document.createElement('canvas');
document.body.append(canvas);
await using scene = await runScene(canvas, new URL('./spin-scene.js', import.meta.url), {
  data: { level: 'plaza' },
  signal: AbortSignal.timeout(60_000), // stops startup, and the scene, when it aborts
});
console.log(scene.mode, scene.fallbackReason); // 'worker' undefined, or 'page' and the reason the worker was refused
```

- **`SceneContext`** is the same on both threads: `canvas` (the page's canvas, or in a worker the forwarded
  `OffscreenCanvas` with the size, events and visibility of the page's), `data`, `signal` (aborted when the scene
  stops), `mode` (`'worker'` or `'page'`) and `attach(engine)`, which ties an engine to the canvas's lifetime so it
  is disposed with the scene. `createScene` returns a `SceneInstance`, `{ dispose() }`, synchronous or async.
- **`mode`.** `'auto'` (default) probes a worker first and uses the page if it cannot draw; `'worker'` refuses
  instead of falling back; `'page'` never starts a worker. `backend` (`'auto'`, `'webgpu'` or `'webgl2'`) is what the
  worker probe asks for: it needs `OffscreenCanvas`, that renderer and `requestAnimationFrame` in the worker. The
  probe runs before the canvas is transferred, so a refused worker leaves the page's canvas usable for the page
  path, and `fallbackReason` keeps the refusal.
- **Module URL.** Pass a `URL` the browser can import from both the page and the worker, normally
  `new URL('./scene.js', import.meta.url)`, which bundlers emit as its own chunk.
- **The generic worker.** The worker script ships inside this package (`dist/workers/scene.js`, started with
  `new Worker(new URL(..., import.meta.url), { type: 'module' })`, so bundlers copy it) and loads only when a worker
  is tried. A page whose Content-Security-Policy does not allow that URL as a worker can host a copy itself and pass
  `worker: () => new Worker('/static/scene-worker.js', { type: 'module' })`; the scene owns that worker and
  terminates it.
- **Data.** `data` is structured-cloned into a worker and passed as is on the page. `transfer` moves its buffers
  into the worker instead of copying them (on the page path they stay yours, untouched).
- **Deadlines and cancellation.** `timeout` (milliseconds, default 30,000) bounds the startup, and each worker call
  during cleanup; past it the start rejects with code `timeout`. `signal` cancels a startup that is still running
  (everything made so far is cleaned up, even a scene that finishes starting after you left) and, once running,
  disposes the scene; a cleanup failure then is sent to the canvas as an `error` event.
- **Disposal.** `await using`, or `await scene.dispose()`, aborts the scene's `signal`, runs its `dispose` once,
  disposes attached engines and ends the worker even when cleanup throws. `disposed` tells whether that started.
- **Errors.** A module without `createScene` is refused with code `state`; an error thrown while the scene runs is
  reported, never retried.

## Typed calls to a worker (`@margoengine/worker/rpc`)

For work that is not a scene (decoding, a navmesh build, a solver), `/rpc` turns a worker's functions into typed
promises. `exposeRpc(handlers, endpoint)` serves named functions on a worker, a `MessagePort` or the worker's own
global scope (the default); `RpcClient<T>` calls them by name with the argument and result types of `T`; `RpcPool<T>`
spreads calls over a fixed number of workers. It needs no build step and no second package.

```ts
import { exposeRpc, RpcClient, rpcTransfer, type RpcHandlers } from '@margoengine/worker/rpc';

interface Maths {
  sum(values: Float64Array): number;
  scaled(values: Float64Array, by: number): Float64Array;
}
// Here both ends share one page through a MessageChannel; in an app, `exposeRpc(handlers)` runs in the worker
// and `new RpcClient<Maths>(worker)` on the page.
const { port1, port2 } = new MessageChannel();
const handlers: RpcHandlers<Maths> = {
  sum: (values, { progress }) => {
    progress('started');
    return values.reduce((a, b) => a + b, 0);
  },
  scaled: (values, by) => {
    for (let i = 0; i < values.length; i++) values[i] *= by;
    return rpcTransfer(values, [values.buffer]); // move the buffer back instead of copying it
  },
};
using server = exposeRpc(handlers, port1);
using client = new RpcClient<Maths>(port2);

console.log(await client.call('sum', [new Float64Array([1, 2, 3])], { onProgress: console.log })); // started, then 6
const input = new Float64Array([1, 2]);
const out = await client.call('scaled', [input, 10], { transfer: [input.buffer] });
console.log([...out], input.length); // [10, 20] 0: the input buffer moved to the worker and back
port1.close();
port2.close();
```

- **Handlers.** Only the handlers object's own function properties can be called; any other name rejects with
  MargoError code `state`. Each handler gets the call's arguments and then a context: `signal`, aborted when the
  caller cancels or the server is disposed, and `progress(value, transfer?)`, which sends a message the caller's
  `onProgress` receives in order before the result. A handler may return a value, a promise, or
  `rpcTransfer(value, transferables)` to move buffers back instead of copying them. A thrown error reaches the caller
  as an `Error` with the same `name`, `message`, `code` and `stack`; a result that cannot be cloned rejects that call
  only.
- **Ownership.** `RpcClient` and `exposeRpc` never take the endpoint: disposing either removes its listeners and
  leaves the worker or port to you. Many clients can share one endpoint; their call ids never collide. `RpcPool`
  makes its workers with the factory you give it and terminates them on `dispose()`. Input buffers move only with
  `transfer` in the call's options, and only when the call is sent: a pooled call cancelled while it waits keeps its
  buffers on your side.
- **Cancellation.** `signal` in the call's options rejects with the signal's reason and tells the handler, whose
  `signal` aborts. Cancellation is cooperative: a handler must look at its `signal` (or yield) to stop early. An
  exception thrown by `onProgress` rejects the call and cancels it.
- **Deadlines.** `timeout` (milliseconds, default 30,000) is a hard limit per call. A client whose call misses it is
  closed, every pending call rejects with code `timeout`, and you make a new client: a worker that does not answer in
  time is treated as stuck. A worker `error` or `messageerror` closes the client the same way, with code `failed`.
- **Pool.** `new RpcPool<T>(index => new Worker(url, { type: 'module' }), { size, maxQueue })`: `size` workers
  (default 2), first in first out, at most `maxQueue` waiting calls (default 1024; running calls do not count). A call
  past that rejects at once with code `state`, so a producer can wait before adding more. A queued call's `timeout` counts
  its time in the queue; one that waits too long rejects with `timeout`. A pooled worker that times out or fails
  disposes the pool. `size` and `queued` report the pool. A cancelled running call keeps its worker busy until the
  handler returns.
- **Disposal.** `client.dispose()` rejects pending calls with code `state` and asks their handlers to stop; the
  server's `dispose()` aborts its running handlers and answers them with code `state`; `pool.dispose()` rejects queued
  and running calls and ends its workers. All three are idempotent and work with `using`.

## Browser support

The worker needs `HTMLCanvasElement.transferControlToOffscreen`, and in the worker `OffscreenCanvas`, `requestAnimationFrame` and WebGPU or WebGL2. `@margoengine/worker/auto` checks all of them and draws on the page when one is missing, so keep your scene behind `runScene` (or a page path behind `workerCanvasSupported()`) and it runs everywhere.

| Browser (Windows 11, RTX A6000) | Canvas transfer, worker OffscreenCanvas, worker rAF | Worker WebGL2 | Worker WebGPU | What `runScene` did |
| --- | --- | --- | --- | --- |
| Chromium (bundled Playwright build) | yes | yes | yes | worker, WebGPU and WebGL2 (`npm run test:gpu`) |
| Playwright Firefox 157, default profile (2026-11-29) | yes | yes | no adapter | worker on WebGL2: buffer transferred, centre pixel [213, 26, 1, 255], disposed |
| Playwright WebKit 27.2 for Windows (2026-11-29) | no | no | no | page fallback (`fallbackReason.code` `'unsupported'`): buffer kept, same centre pixel, disposed |
| Safari on macOS or iOS | not run | not run | not run | not run |

- **How to run it.** `node packages/worker/tests/browser-matrix.mjs --browser=firefox` (or `webkit`, `chromium`) draws the shared WebGL2 scene through `runScene`, asserts the path it picked from the capabilities it found, the pixel and the disposal, and writes `test-results/worker-matrix-<browser>.json`. `--browser` names the engine exactly: an unknown name throws `TypeError('Unsupported browser')` before anything launches, and the receipt's `hardware.browserName` and `browserVersion` come from the launched browser, never from the user agent. `npm run test:browser:matrix` in this package runs it on Chromium.
- **Firefox WebGPU.** Playwright's Firefox build gives no WebGPU adapter in a worker or on the page with its default profile, so the full `browser-check.mjs --browser=firefox` suite stops at its required worker WebGPU step; its assertions are not loosened for it. Worker WebGL2 is proved on Firefox; worker WebGPU on Firefox is not.
- **WebKit is not Safari.** Playwright's WebKit for Windows is a separate build: its Safari user agent and `Apple GPU` renderer string do not make it Safari, and the receipt records `nativeSafari: false`. It proves the page fallback only. Native Safari on Apple hardware has not been run, so no Safari claim is made (`docs/limits.md`).
