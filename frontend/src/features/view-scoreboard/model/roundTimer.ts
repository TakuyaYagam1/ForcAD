export function roundTimerSeconds(elapsed: number, roundTime: number): number {
  return Math.min(elapsed, roundTime);
}

export function roundPosition(
  atMs: number,
  startMs: number,
  durationSeconds: number,
  hasCurrentStart: boolean,
  pausedSeconds: number,
): number {
  // Older snapshots supply the previous published round's start.
  const offset = hasCurrentStart ? 0 : durationSeconds;
  const elapsed = atMs - startMs - (offset + pausedSeconds) * 1000;
  return roundTimerSeconds(Math.max(0, elapsed) / 1000, durationSeconds) * 1000;
}
