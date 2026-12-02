// A WebGPU binding whose requestAdapter finds nothing (a machine with no adapter), for tests/shot-native-page.test.js.
export const create = () => ({ requestAdapter: async () => null });
export const globals = {};
