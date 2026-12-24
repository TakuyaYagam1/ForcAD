import { z } from "zod";
import { RealtimeEvent } from "./generated/schemas/realtimeEvent.zod.ts";

const CircleFlagTransferEvent = z.object({
  type: z.literal("circle_flag_transfer"),
  payload: z.object({
    data: z.object({
      attacker_id: z.uuid(),
      victim_id: z.uuid(),
      task_id: z.uuid().optional(),
    }).strict(),
  }),
  timestamp: z.string(),
}).strict();

export type RealtimeEventMessage = RealtimeEvent;

export function parseRealtimeEvent(value: unknown): RealtimeEventMessage | null {
  if (typeof value !== "string") {
    return null;
  }

  let decoded: unknown;

  try {
    decoded = JSON.parse(value);
  } catch {
    return null;
  }

  if (
    typeof decoded === "object"
    && decoded !== null
    && "type" in decoded
    && decoded.type === "circle_flag_transfer"
  ) {
    const circleTransfer = CircleFlagTransferEvent.safeParse(decoded);
    return circleTransfer.success ? circleTransfer.data : null;
  }

  const result = RealtimeEvent.safeParse(decoded);
  return result.success ? result.data : null;
}
