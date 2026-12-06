// A narration cue sheet and the edit timed to it. A voiced script comes back as a cue sheet (`[{ file, seconds }]`,
// one entry per paragraph, e.g. N001.wav to N069.wav); a production keeps the lengths its edit is timed to as plain
// data (a JSON array of seconds) and compiles its edit from them (edit-compiler.mjs). After a re-voicing, `retime`
// reads the new sheet, says which paragraphs changed, and with `--write` stores the new lengths and writes the edit
// files compiled from them, so a render never runs on an edit timed to old lengths.
//   node <production's edit module> [--cues=<cue_sheet.json>] [--write]

/** The narration file of paragraph `i` (0-based): N001.wav, N002.wav, ... */
export const cueFile = (i) => `N${String(i + 1).padStart(3, '0')}.wav`;

/**
 * The voiced lengths in a cue sheet, in paragraph order (the sheet may list them in any order).
 * @param {ReadonlyArray<{ file: string, seconds: number }>} sheet
 * @param {number} count paragraphs the edit has
 * @param {{ file?: (i: number) => string }} [options] each paragraph's file name (default `cueFile`)
 * @returns {number[]}
 * @throws RangeError when the sheet does not hold exactly those paragraphs, each with positive seconds.
 */
export function cueSeconds(sheet, count, { file = cueFile } = {}) {
  const seconds = Array.from({ length: count }, (_, i) => sheet.find((c) => c.file === file(i))?.seconds);
  const missing = seconds.findIndex((s) => !(s > 0));
  if (missing >= 0 || sheet.length !== count)
    throw new RangeError(
      `The cue sheet must hold ${file(0)} to ${file(count - 1)} with their seconds (${file(Math.max(0, missing))} is not)`,
    );
  return seconds;
}

/** Each paragraph whose length changed, one line each: `N056 16.95 -> 9.5 s`. Empty when none did. */
export function cueChanges(from, to, { file = cueFile } = {}) {
  return to.flatMap((s, i) => (s === from[i] ? [] : [`${file(i).replace(/\.\w+$/, '')} ${from[i]} -> ${s} s`]));
}

/** JSON with one space of indent and every array of plain values on one line: short diffs for edit files. */
export const compactJson = (value) =>
  JSON.stringify(value, null, 1).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_, inner) => `[${inner.replace(/\s+/g, ' ')}]`) +
  '\n';

/**
 * The re-timing command. Without `--write` it checks: `--cues=<sheet>` against `cues`, exit code 1 when the edit is
 * timed to other lengths. With `--write` it stores the sheet's lengths in `cuesFile` (when they changed) and writes
 * every file `write(lengths)` returns, compiled from the new lengths.
 * @param {{ argv: string[], cues: number[], cuesFile: URL | string,
 *   write: (cues: number[]) => { files: Array<[URL | string, unknown]>, summary?: string } }} options
 * @returns {Promise<{ changed: string[], written: Array<URL | string> }>}
 */
export async function retime({ argv, cues, cuesFile, write }) {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const cuesPath = argv.find((a) => a.startsWith('--cues='))?.slice(7);
  const sheet = cuesPath ? cueSeconds(JSON.parse(readFileSync(cuesPath, 'utf8')), cues.length) : cues;
  const changed = cueChanges(cues, sheet);
  if (!argv.includes('--write')) {
    console.log(
      changed.length ? `the cut is timed to old lengths:\n${changed.join('\n')}` : 'the cut is timed to this cue sheet',
    );
    process.exitCode = changed.length ? 1 : 0;
    return { changed, written: [] };
  }
  const written = [];
  if (changed.length) {
    writeFileSync(cuesFile, compactJson(sheet));
    written.push(cuesFile);
    console.log(`re-timed:\n${changed.join('\n')}`);
  }
  const { files, summary } = write(sheet);
  for (const [path, value] of files) {
    writeFileSync(path, compactJson(value));
    written.push(path);
  }
  if (summary) console.log(summary);
  return { changed, written };
}
