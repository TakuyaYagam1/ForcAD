import type { VizStatusKey } from "./serviceVizRenderer.ts";

// Demo task names are also used by existing fixtures. Never infer a live service
// from its position: tasks can be reordered while a team profile is open.
const demoServices = new Map([
  ["vault", "id"], ["market", "rescue"], ["notes", "skills"],
  ["cloud", "storm"], ["mail", "health"],
]);

export function serviceClipKey(name: string, status: VizStatusKey, demo = false) {
  const normalized = name.trim().toLowerCase();
  const service = /^(?:zenit[ _.-]*)?(id|rescue|skills|storm|health)$/.exec(normalized)?.[1]
    ?? (demo ? demoServices.get(normalized) : undefined);
  if (!service || status === "UNKNOWN" || status === "CHECK_FAILED") {
    return null;
  }

  // The two partial failures share footage, never their displayed API status.
  const degraded = service === "rescue" ? "corrupt" : "mumble";
  const variant = status === "UP" ? "ok" : status === "DOWN" ? "down" : degraded;
  return `${service}_${variant}`;
}
