// The settings of the four short showcase films, shared by showcase-final-four.html (the shot files' page, which
// picks one with ?film=) and each film's own page.
export const finalFour = {
  'the-village-that-builds-itself': async () => ({
    title: 'The Village That Builds Itself',
    build: (await import('./the-village-that-builds-itself.js')).buildVillage,
    far: 110,
    look: {
      direction: [-0.64, 0.54, 0.48, 2.5],
      radiance: [1, 0.87, 0.73, 0.38],
      environment: 0.82,
      exposure: 0.24,
      shadows: { distance: 50 },
    },
  }),
  'lantern-courier': async () => ({
    title: 'Lantern Courier',
    build: (await import('./lantern-courier.js')).buildCourier,
    night: true,
    far: 30,
    look: { bloom: 0 },
  }),
  'the-voxel-night-shop': async () => ({
    title: 'The Voxel Night Shop',
    build: (await import('./the-voxel-night-shop.js')).buildNightShop,
    night: true,
    far: 35,
    look: { exposure: 0.25, bloom: 0.1 },
  }),
  'the-paper-aviary': async () => ({
    title: 'The Paper Aviary',
    build: (await import('./the-paper-aviary.js')).buildAviary,
    far: 40,
    look: {
      direction: [-0.53, 0.75, 0.38, 2.15],
      radiance: [1, 0.89, 0.77, 0.41],
      ambient: [1, 0.94, 0.88],
      environment: 0.65,
      exposure: 0.18,
      shadows: { distance: 23, resolution: 2048 },
    },
  }),
};
