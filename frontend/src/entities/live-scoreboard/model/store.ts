import { create } from "zustand";
import { devtools } from "zustand/middleware";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import type { FlagNotificationOutput } from "@/shared/api/generated/schemas/flagNotification.zod";
import {
  mergeLiveEvents,
  notificationToLiveEvent,
  publicEventToLiveEvent,
  resolveEventNames,
  type CircleFlagTransfer,
  type CircleFlagTransferPayload,
  type LiveEvent,
  type PublicEventRecord,
} from "./events";

export type { LiveEvent } from "./events";

interface LiveScoreboardState {
  events: LiveEvent[];
  circleTransfers: CircleFlagTransfer[];
  error: "connectionLost" | null;

  hydrateEvents: (feed: PublicEventRecord[], replace?: boolean) => void;
  pushNotification: (payload: FlagNotificationOutput) => void;
  pushCircleTransfer: (payload: CircleFlagTransferPayload) => void;
  setError: (error: "connectionLost" | null) => void;
  clear: () => void;
}

export const useLiveScoreboardStore = create<LiveScoreboardState>()(
  devtools((set) => {
    return {
      events: [],
      circleTransfers: [],
      error: null,

      setError: (error) => {
        return set({
          error
        })
      },
      clear: () => {
        return set({
          events: [],
          circleTransfers: [],
          error: null,
        })
      },

      hydrateEvents: (feed, replace = false) => {
        const incoming = feed
          .map(publicEventToLiveEvent)
          .filter((event): event is LiveEvent => {
            return event !== null
          });
        set((state) => {
          return {
            events: mergeLiveEvents(replace ? [] : state.events, incoming),
            error: null,
          }
        });
      },

      pushNotification: (payload) => {
        const {
          generation: currentGeneration,
          teams,
          tasks,
        } = useScoreboardStore.getState();
        if (payload.generation !== currentGeneration) {
          return;
        }

        const event = resolveEventNames(notificationToLiveEvent(payload), teams, tasks);
        set((state) => {
          return {
            events: mergeLiveEvents(state.events, [event]),
            error: null,
          }
        });
      },

      pushCircleTransfer: (payload) => {
        const now = Date.now();
        const transfer: CircleFlagTransfer = {
          id: `${now}:${payload.attacker_id}:${payload.victim_id}:${payload.task_id ?? ""}`,
          ts: now,
          kind: "circle_flag_transfer",
          attackerId: payload.attacker_id,
          victimId: payload.victim_id,
          ...(payload.task_id ? {
            taskId: payload.task_id
          } : {}),
        };
        return set((state) => ({
          circleTransfers: [...state.circleTransfers.slice(-99), transfer],
        }));
      },
    }
  }),
);

// Resolve names again when the scoreboard arrives after the event stream.
useScoreboardStore.subscribe((state, previous) => {
  if (state.generation !== previous.generation) {
    useLiveScoreboardStore.getState().clear();
    return;
  }

  if (state.teams === previous.teams && state.tasks === previous.tasks) {
    return;
  }

  useLiveScoreboardStore.setState((current) => {
    return {
      events: current.events.map((event) => {
        return resolveEventNames(event, state.teams, state.tasks)
      },
      ),
    }
  });
});
