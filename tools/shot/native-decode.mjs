// A worker thread of the native page's image decoding (tools/shot/native-dom.mjs createImageBitmap): a browser decodes
// images off the page's thread, and so does the native host, with Margo's own decoders (@margoengine/decoders/image).
import { parentPort } from 'node:worker_threads';
import { decodeImage } from '@margoengine/decoders/image';

parentPort.on('message', async ({ id, bytes }) => {
  try {
    const { width, height, data } = await decodeImage(bytes);
    parentPort.postMessage({ id, width, height, data }, [data.buffer]);
  } catch (error) {
    parentPort.postMessage({ id, error: error?.message ?? String(error) });
  }
});
