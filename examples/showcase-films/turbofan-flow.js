import { Lines } from '@margoengine/lines';
import { FlowPath } from '@margoengine/lines/flow';
import { mix, ramp } from './film.js';
import { turbofanSlowdown } from './turbofan-physics.js';

function flowAt(stations, z) {
  const last = stations.length - 1;
  if (z >= stations[0].z) return stations[0];
  for (let i = 1; i <= last; i++) {
    const upstream = stations[i - 1];
    const downstream = stations[i];
    if (z >= downstream.z) {
      const t = (upstream.z - z) / (upstream.z - downstream.z);
      return {
        axialVelocity: mix(upstream.axialVelocity, downstream.axialVelocity, t),
        swirlVelocity: mix(upstream.swirlVelocity, downstream.swirlVelocity, t),
      };
    }
  }
  return stations[last];
}

// Draw a representative mean-line streamline inside the original cutaway annulus. A FlowPath uses
// one travel speed, so the dashes traverse its arc length in the computed axial transit time.
function airTrace(stations, radius, angle, zFrom, zTo, centerY) {
  const span = zFrom - zTo;
  const locations = Array.from({ length: 97 }, (_, i) => mix(zFrom, zTo, i / 96));
  for (const { z } of stations) {
    if (z < zFrom && z > zTo) locations.push(z);
  }
  const axial = [...new Set(locations)].sort((a, b) => b - a);
  const positions = [radius(0) * Math.cos(angle), centerY + radius(0) * Math.sin(angle), axial[0]];
  let seconds = 0;
  let length = 0;
  const startAngle = angle;
  for (let i = 1; i < axial.length; i++) {
    const previous = axial[i - 1];
    const current = axial[i];
    const z = (previous + current) / 2;
    const r = radius((zFrom - z) / span);
    const { axialVelocity, swirlVelocity } = flowAt(stations, z);
    const dt = (previous - current) / axialVelocity;
    // Downstream is local −Z, while positive solver swirl is right-handed about downstream.
    angle -= (swirlVelocity / r) * dt;
    seconds += dt;
    const nextRadius = radius((zFrom - current) / span);
    const x = nextRadius * Math.cos(angle);
    const y = centerY + nextRadius * Math.sin(angle);
    const k = positions.length;
    length += Math.hypot(x - positions[k - 3], y - positions[k - 2], current - previous);
    positions.push(x, y, current);
  }
  return { positions, speed: length / seconds, transitSeconds: seconds, turn: angle - startAngle };
}

export function turbofanFlow(engine, centerY, stations) {
  const lines = Lines.attach(engine);
  const streams = [];
  const path = (geometry, { color, width, dash, gap, phase = 0, from, to, strength = 0.85 }, route) => {
    const { positions, speed, transitSeconds, turn } = geometry;
    const flow = new FlowPath(lines, {
      positions,
      color,
      width,
      dashSize: dash,
      gapSize: gap,
      speed,
      phase,
      opacity: strength,
    });
    flow.seek(0, 0);
    streams.push({ flow, from, to, route, speed, transitSeconds, turn });
  };
  const trace = (route, radius, angle, zFrom, zTo) => airTrace(stations[route], radius, angle, zFrom, zTo, centerY);
  for (const [i, angle] of [0.68, 0.93, 1.19, 1.43].entries()) {
    path(
      trace('bypass', (t) => 0.56 - 0.057 * ramp(t, 0.27, 0.65) + 0.074 * ramp(t, 0.78, 1), angle, 1.7, -1.13),
      {
        color: '#16aeff',
        width: 7.2 - i * 0.36,
        dash: 0.21,
        gap: 0.27,
        phase: i * 0.107,
        from: 15.15,
        to: 29.7,
        strength: 0.94,
      },
      'bypass',
    );
  }
  for (const [i, angle] of [0.63, 0.98, 1.32].entries()) {
    path(
      trace('compressor', (t) => 0.242 - 0.034 * ramp(t, 0.15, 0.84), angle, 1.58, 0.17),
      {
        color: '#17edb3',
        width: 6.1,
        dash: 0.102,
        gap: 0.16,
        phase: i * 0.072,
        from: 15.6,
        to: 47.6,
        strength: 0.96,
      },
      'compressor',
    );
  }
  // Illustrative supply branches converge toward the cutaway's combustor inlet.
  for (const [i, angle] of [0.46, 0.75, 1.04].entries()) {
    const positions = [];
    for (let j = 0; j <= 48; j++) {
      const t = j / 48;
      const r = mix(0.407, 0.227, ramp(t, 0.26, 1));
      const azimuth = angle - 0.23 * (1 - t);
      positions.push(r * Math.cos(azimuth), centerY + r * Math.sin(azimuth), mix(0.29, -0.14, t));
    }
    path(
      { positions, speed: 0.215 },
      {
        color: '#ffca29',
        width: 7,
        dash: 0.063,
        gap: 0.092,
        phase: i * 0.041,
        from: 40.05,
        to: 47.6,
      },
    );
  }
  for (const [i, angle] of [1.06, 1.32, 1.56].entries()) {
    path(
      trace('exhaust', (t) => 0.222 - 0.049 * ramp(t, 0.54, 0.9) + 0.039 * ramp(t, 0.85, 1), angle, -0.16, -1.65),
      {
        color: '#ff692d',
        width: 6.4,
        dash: 0.132,
        gap: 0.18,
        phase: i * 0.088,
        from: 43.6,
        to: 56.7,
        strength: 0.96,
      },
      'exhaust',
    );
  }
  return {
    count: streams.length,
    apply(time) {
      for (const { flow, from, to, route } of streams) {
        const fade = ramp(time, from, from + 0.52) * (1 - ramp(time, to - 0.38, to));
        flow.seek(route ? time / turbofanSlowdown : time, fade);
      }
    },
    inspect: () =>
      streams
        .filter(({ route }) => route)
        .map(({ route, speed, transitSeconds, turn }) => ({
          route,
          speed,
          transitSeconds,
          turn,
        })),
    dispose() {
      for (const { flow } of streams) flow.dispose();
    },
  };
}
