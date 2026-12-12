export type ScreenScene = "nations" | "spotlight" | "services" | "carousel" | "flags";

const auxiliaryScenes = ["services", "carousel", "flags"] as const;

export function parseScreenId(value: string | undefined): bigint | null {
  return value && /^[1-9][0-9]*$/.test(value) ? BigInt(value) : null;
}

export function sceneForScreen(screen: bigint): ScreenScene {
  return screen === 1n ? "nations" : auxiliaryScenes[Number((screen - 2n) % 3n)];
}

export function teamIndexForTime(screen: bigint, now: number, teamCount: number): number {
  const count = BigInt(teamCount);
  const slot = BigInt(Math.floor(now / 15_000)) + screen - 1n;
  return Number(((slot % count) + count) % count);
}

export function teamIndexForFilm(screen: bigint, slot: number, teamCount: number, serviceCount: number): number {
  // Shift the team once per joint cycle. Otherwise 20 teams and 5 services
  // repeat the same 20 pairs, even though there are 100 possible pairs.
  let divisor = teamCount;
  let remainder = serviceCount;
  while (remainder) {
    [divisor, remainder] = [remainder, divisor % remainder];
  }
  const cycle = teamCount * serviceCount / divisor;
  const offset = Number((screen - 1n) % BigInt(teamCount));
  return (offset + slot + Math.floor(slot / cycle) % divisor) % teamCount;
}

export function spotlightOrder(id: string): number {
  let hash = 2_166_136_261;
  for (const character of id) {
    hash = Math.imul(hash ^ character.charCodeAt(0), 16_777_619);
  }
  return hash >>> 0;
}
