import type { PublicEventOutput } from "../../../shared/api/generated/schemas/publicEvent.zod.ts";
import type { FlagNotificationOutput } from "../../../shared/api/generated/schemas/flagNotification.zod.ts";

export interface FlagLiveEvent {
  id: string;
  ts: number;
  kind: "flag_stolen";
  attackerId: string;
  victimId: string;
  taskId: string;
  attackerName: string;
  victimName: string;
  taskName: string;
  delta?: number;
  flagRound: number;
  captureRound?: number;
}

export interface AnnouncementLiveEvent {
  id: string;
  ts: number;
  kind: "admin_message";
  title: string;
  markdown: string;
  author?: string;
}

export interface CircleFlagTransfer {
  id: string;
  ts: number;
  kind: "circle_flag_transfer";
  attackerId: string;
  victimId: string;
  taskId?: string;
}

export interface CircleFlagTransferPayload {
  attacker_id: string;
  victim_id: string;
  task_id?: string;
}

export type LiveEvent = FlagLiveEvent | AnnouncementLiveEvent;

export type PublicEventRecord = PublicEventOutput;

export function publicEventToLiveEvent(event: PublicEventRecord): LiveEvent | null {
  const ts = Date.parse(event.created_at);
  if (!event.id || !Number.isFinite(ts)) {
    return null;
  }

  if (event.kind === "admin_message") {
    return {
      id: event.id,
      ts,
      kind: "admin_message",
      title: event.title ?? "",
      markdown: event.markdown ?? "",
      author: event.author,
    };
  }

  if (
    event.kind !== "flag_stolen" ||
    event.flag_round === undefined ||
    !event.attacker_id ||
    !event.victim_id ||
    !event.task_id
  ) {
    return null;
  }

  return {
    id: event.id,
    ts,
    kind: "flag_stolen",
    attackerId: event.attacker_id,
    victimId: event.victim_id,
    taskId: event.task_id,
    attackerName: event.attacker_name ?? `#${event.attacker_id}`,
    victimName: event.victim_name ?? `#${event.victim_id}`,
    taskName: event.task_name ?? `task ${event.task_id}`,
    flagRound: event.flag_round,
    captureRound: event.capture_round,
    delta: event.attacker_delta,
  };
}

export function notificationToLiveEvent(
  payload: FlagNotificationOutput,
): FlagLiveEvent {
  const ts = Date.parse(payload.created_at);
  return {
    id: payload.event_id,
    ts,
    kind: "flag_stolen",
    attackerId: payload.attacker_id,
    victimId: payload.victim_id,
    taskId: payload.task_id,
    flagRound: payload.flag_round,
    captureRound: payload.capture_round,
    attackerName: `#${payload.attacker_id}`,
    victimName: `#${payload.victim_id}`,
    taskName: `task ${payload.task_id}`,
    delta: payload.attacker_delta,
  };
}

export function circleTransferFromFlagEvent(event: FlagLiveEvent): CircleFlagTransfer {
  return {
    id: event.id,
    ts: event.ts,
    kind: "circle_flag_transfer",
    attackerId: event.attackerId,
    victimId: event.victimId,
    taskId: event.taskId,
  };
}

export function resolveEventNames(
  event: LiveEvent,
  teams: readonly {
    id: string;
    name: string
  }[] | null,
  tasks: readonly {
    id: string;
    name: string
  }[] | null,
): LiveEvent {
  if (event.kind === "admin_message") {
    return event;
  }

  return {
    ...event,
    attackerName:
      teams?.find((team) => {
        return team.id === event.attackerId
      })?.name ??
      event.attackerName,
    victimName:
      teams?.find((team) => {
        return team.id === event.victimId
      })?.name ??
      event.victimName,
    taskName:
      tasks?.find((task) => {
        return task.id === event.taskId
      })?.name ??
      event.taskName,
  };
}

export function mergeLiveEvents(current: LiveEvent[], incoming: LiveEvent[]): LiveEvent[] {
  const byID = new Map(current.map((event) => {
    return [event.id, event]
  }));
  for (const event of incoming) {
    const previous = byID.get(event.id);
    if (previous?.kind === "flag_stolen" && event.kind === "flag_stolen") {
      const merged = {
        ...previous,
        ...event
      };
      if (event.captureRound === undefined && previous.captureRound !== undefined) {
        merged.captureRound = previous.captureRound;
      }

      if (event.delta === undefined && previous.delta !== undefined) {
        merged.delta = previous.delta;
      }

      byID.set(event.id, merged);
      continue;
    }

    byID.set(event.id, event);
  }
  return [...byID.values()]
    .sort((a, b) => {
      return b.ts - a.ts || b.id.localeCompare(a.id)
    })
    .slice(0, 100);
}
