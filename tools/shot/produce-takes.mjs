// One render lane and one encoder. A successful render leaves its checked frames in place while
// the encoder works and the next take draws. The encoder's failures remain visible to assembly.
export async function produceTakes(takes, { render, encode, report, signal }) {
  let encoding = Promise.resolve();
  try {
    for (const take of takes) {
      signal?.throwIfAborted();
      try {
        await render(take, signal);
      } catch (error) {
        await report({ take, stage: 'render', error });
        continue;
      }
      await encoding;
      encoding = (async () => {
        let result;
        try {
          result = { take, stage: 'encode', output: await encode(take, signal) };
        } catch (error) {
          result = { take, stage: 'encode', error };
        }
        await report(result);
      })();
      // Observe failures immediately and propagate them at the join, even if the next render is active.
      encoding.catch(() => {});
    }
  } finally {
    await encoding;
  }
}
