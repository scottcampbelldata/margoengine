import { Audio, AudioListener } from '@margoengine/audio';
import { EngineKernel } from '@margoengine/core';
import { Line, Lines } from '@margoengine/lines';
import { FluidSoundSolver } from '@margoengine/physics/fluid-sound';
import { PhysicsWorld } from '@margoengine/physics/world';
import { Font, Text, TextRenderer } from '@margoengine/text';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 768;
const height = 432;
const frameRate = 60;
const sampleRate = 48000;
const releaseTime = 0.025;
const soundSpeed = 1482;
const density = 998.2;
const pressure = 101325;
const gasExponent = 1.4;
const source = [0, -0.15, 0];
const hydrophone = [0.45, -0.15, 0];
const cell = [-8, 2, 5];
const velocity = 0.008;
const gain = 0.125; // A fixed playback calibration of 8 Pa per full-scale sample.
const radii = [0.0005, 0.001, null];
const rows = [0.22, -0.065, -0.35];
const colors = ['#58e7cf', '#f5bf75', '#91a8bd'];
const x0 = -0.25;
const x1 = 0.98;
const firstTraceSample = Math.round(releaseTime * sampleRate) - 24;
const traceLength = 240;

function take(radius, index) {
  const solver = new FluidSoundSolver('tank-hydrophone-' + index);
  const world = new PhysicsWorld({ rate: { num: frameRate, den: 1 }, seed: 72931 });
  world.add(
    solver,
    {
      events:
        radius === null
          ? []
          : [
              {
                time: releaseTime,
                position: source,
                medium: { radius, soundSpeed, density, pressure, gasExponent },
                excitation: { velocity },
              },
            ],
      listener: hydrophone,
      sampleRate,
    },
    cell,
  );
  world.advance(0);
  return { world, solver, initial: world.takeSnapshot().bytes, checkpoint: null };
}

function bytesOf(view) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

async function playPressure(block) {
  const { samples, firstSample, sampleRate } = block;
  const context = new OfflineAudioContext(1, firstSample + samples.length, sampleRate);
  const listener = new AudioListener({ context, autoResume: false });
  const audio = new Audio(listener, { volume: gain });
  const sourceBuffer = context.createBuffer(1, samples.length, sampleRate);
  sourceBuffer.copyToChannel(samples, 0);
  try {
    audio.setBuffer(sourceBuffer).play(firstSample / sampleRate);
    return (await context.startRendering()).getChannelData(0);
  } finally {
    audio.dispose();
    listener.dispose();
  }
}

function positions(samples, row) {
  const output = new Float32Array(traceLength * 3);
  for (let i = 0; i < traceLength; i++) {
    output[i * 3] = x0 + ((x1 - x0) * i) / (traceLength - 1);
    output[i * 3 + 1] = row + 0.75 * (samples[firstTraceSample + i] ?? 0);
    output[i * 3 + 2] = 0.008;
  }
  return output;
}

export async function mountFluidSoundFilm() {
  const takes = radii.map(take);
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: [0, 0, 3.1], target: [0, 0, 0], fov: 29, near: 0.1, far: 10 },
  });
  engine.scene.background = '#142631';
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.pushErrorScope('validation');
  const lines = Lines.attach(engine);
  const text = TextRenderer.attach(engine);
  const title = new Font({ family: 'Arial, sans-serif', weight: 600 });
  const regular = new Font({ family: 'Arial, sans-serif', weight: 400 });
  const label = (value, x, y, size, font, color) =>
    text.add(
      new Text({
        text: value,
        position: [x, y, 0.025],
        color,
        font,
        fontSize: size,
        billboard: true,
        onTop: true,
      }),
    );
  label('An air bubble rings underwater', -1.025, 0.605, 0.11, title, '#f4f2ea');
  label('Hydrophone pressure · 5 ms window · fixed gain', -1.02, 0.454, 0.054, regular, '#b9d0db');
  const names = ['0.50 mm radius', '1.00 mm radius', 'No release'];
  const traces = rows.map((row, i) => {
    label(names[i], -1.02, row - 0.012, 0.065, title, colors[i]);
    lines.add(
      new Line({
        positions: [x0, row, 0, x1, row, 0],
        color: '#46606d',
        width: 1,
      }),
    );
    for (let tick = 0; tick <= 5; tick++) {
      const x = x0 + ((x1 - x0) * tick) / 5;
      lines.add(
        new Line({
          positions: [x, row - 0.09, 0, x, row + 0.09, 0],
          color: '#2a404e',
          width: 1,
        }),
      );
    }
    const trace = new Line({ positions: positions([], row), color: colors[i], width: 3 });
    lines.add(trace);
    return trace;
  });
  label('Time →', 0.78, -0.56, 0.049, regular, '#b9d0db');
  Tonemap.attach(engine, { curve: 'neutral', dither: false });
  const target = gpu.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const output = gpu.createBuffer({
    size: width * height * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const view = { camera: engine.camera, viewport: [0, 0, 1, 1], target: { color: target } };
  const encoded = document.createElement('canvas');
  encoded.width = width;
  encoded.height = height;
  const pixels = encoded.getContext('2d');
  const draw = () => engine.render({ delta: 0, views: [view] });
  await waitForPipelines(draw);
  return {
    settings: {
      frameRate,
      sampleRate,
      releaseTime,
      soundSpeed,
      density,
      pressure,
      gasExponent,
      source,
      hydrophone,
      cell,
      gain,
      radii,
    },
    checkpoint() {
      for (const take of takes) take.checkpoint = take.world.takeSnapshot().bytes;
    },
    restore() {
      for (const take of takes) take.world.restoreSnapshot(take.checkpoint);
    },
    rewind() {
      for (const take of takes) take.world.restoreSnapshot(take.initial);
    },
    async sample(frame) {
      const states = [];
      for (const [i, { world, solver }] of takes.entries()) {
        world.advance(frame);
        const accepted = solver.copySince(0);
        const playback = await playPressure(accepted);
        traces[i].setPositions(positions(playback, rows[i]));
        const port = world.fields.port(solver.pcmField.name);
        const snapshot = world.takeSnapshot();
        states.push({
          world: bytesOf(snapshot.bytes),
          hash: snapshot.hash,
          pressure: bytesOf(accepted.samples),
          playback: bytesOf(playback),
          firstSample: accepted.firstSample,
          sampleRate: accepted.sampleRate,
          cell: [...port.cell],
          latestSample: solver.block().firstSample,
        });
      }
      draw();
      draw();
      const encoder = gpu.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: target }, { buffer: output, bytesPerRow: width * 4 }, [width, height]);
      gpu.queue.submit([encoder.finish()]);
      await output.mapAsync(GPUMapMode.READ);
      const color = new Uint8ClampedArray(output.getMappedRange()).slice();
      output.unmap();
      pixels.putImageData(new ImageData(color, width, height), 0, 0);
      return { states, image: encoded.toDataURL('image/png').split(',')[1] };
    },
    async dispose() {
      text.dispose();
      for (const line of traces) line.dispose();
      target.destroy();
      output.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { validation, errors };
    },
  };
}
