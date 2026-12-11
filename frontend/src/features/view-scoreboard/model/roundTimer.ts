export function roundTimerSeconds(elapsed: number, roundTime: number): number {
  return Math.min(elapsed, roundTime);
}
