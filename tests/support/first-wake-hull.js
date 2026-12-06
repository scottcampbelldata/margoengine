// The survey hull's clearance from First Wake's quay (KB-LOADS-FIRSTWAKEQUAY), shared by the scripted departure's and the
// physics voyage's tests.
// The quay's wet face and coping by height above the water (quay-plain.glb placed at y 1.97, z -10.55, its mesh read
// per 0.25 m of height): the wall at -10.55 below water, a coping at -9.93 to 1.5 m, then stepping back to the top.
const face = (y) => (y < 0 ? -10.55 : y < 1.5 ? -9.93 : y < 1.75 ? -10.06 : -10.37);

// The survey hull's extreme points toward the quay, in ship-local metres [x (to the quay side), z (forward)], per
// height band [low, high): measured from survey-hull.glb scaled as main.js places it, for headings 55 to 90 degrees.
const hull = [
  [
    -99,
    0,
    [
      [6.55, -33.643],
      [6.611, -33.523],
      [6.656, -33.217],
      [7.194, -28.607],
      [7.199, -28.549],
      [7.428, -24.529],
      [7.566, -21.966],
      [7.673, -18.279],
      [7.681, -17.517],
      [7.685, -16.728],
      [7.735, -2.034],
    ],
  ],
  [
    0,
    1.5,
    [
      [6.928, -34.038],
      [6.985, -33.92],
      [7.1, -33.674],
      [7.117, -33.636],
      [7.137, -33.358],
      [7.319, -29.189],
      [7.352, -28.323],
      [7.56, -22.221],
      [7.564, -22.08],
      [7.742, -2.678],
      [7.748, -1.75],
    ],
  ],
  [
    1.5,
    1.75,
    [
      [6.947, -34.078],
      [7.093, -33.717],
      [7.116, -33.54],
      [7.617, -16.873],
      [7.749, -2.383],
      [7.75, -1.854],
    ],
  ],
  [
    1.75,
    2.25,
    [
      [6.906, -34.239],
      [7.002, -33.929],
      [7.006, -33.859],
      [7.186, -30.804],
      [7.483, -22.506],
      [7.576, -19.134],
      [7.592, -18.435],
      [7.604, -17.82],
      [7.624, -16.426],
      [7.665, -1.353],
    ],
  ],
];

/** The hull's least clearance from the quay, m, with its waterline centre at `position` and heading `heading`, rad. */
export function clearance(position, heading) {
  const sin = Math.sin(heading),
    cos = Math.cos(heading);
  let least = Infinity;
  // The band's most protruding quay height is its lowest, except below water, where the face is flat.
  for (const [low, _high, points] of hull)
    for (const [x, z] of points)
      least = Math.min(least, position[2] - sin * x + cos * z - face(low < 0 ? -1 : Math.max(low, 0)));
  return least;
}
