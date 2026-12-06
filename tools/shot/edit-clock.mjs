/** Source frame bounds, with explicit high-speed spans snapped to exact captured frames. */
export function editFrameRange({ from, to, sourceFps }, fps) {
  const rate = sourceFps === undefined ? fps : sourceFps;
  if (!Number.isInteger(rate) || rate < 1 || rate > 240 || !Number.isFinite(from) || !Number.isFinite(to) || from < 0)
    throw new RangeError('An edit span needs finite source times and a whole source frame rate from 1 to 240');
  const start = Math.round(from * rate),
    end = Math.round(to * rate);
  if (
    end <= start ||
    !Number.isSafeInteger(end) ||
    (sourceFps !== undefined && (Math.abs(from * rate - start) > 1e-6 || Math.abs(to * rate - end) > 1e-6))
  )
    throw new RangeError('An edit span needs at least one frame, with conformed bounds on exact source frames');
  return { start, end };
}

/** Keep ordinary time trims in seconds. Conformed spans put every selected frame on the edit clock. */
export function editSpanSeconds(span, fps) {
  if (span.sourceFps === undefined) return span.to - span.from;
  const { start, end } = editFrameRange(span, fps);
  return (end - start) / fps;
}
