let state = 7;
const random = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
export function sparks(width, height) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sky = 8 + Math.round((y / height) * 40);
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      data[p] = sky >> 1;
      data[p + 1] = sky;
      data[p + 2] = Math.min(255, sky * 2);
      data[p + 3] = 255;
    }
  }
  for (let k = 0; k < 6000; k++) {
    const p = (Math.floor(random() * height) * width + Math.floor(random() * width)) * 4;
    data[p] = data[p + 1] = data[p + 2] = 255;
  }
  return data;
}
