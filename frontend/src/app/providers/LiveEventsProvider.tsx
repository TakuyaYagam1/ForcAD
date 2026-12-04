import { useEffect, type ReactNode } from "react";
import axios from "axios";
import { DEMO_MODE } from "@/app/demo/mode";
import { getLiveEventsSocket } from "@/shared/lib/socket";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { getClientEvents } from "@/shared/api/generated/endpoints/client/client";
import { PublicEvent } from "@/shared/api/generated/schemas/publicEvent.zod";
import type { FlagStolenEventPayloadOutput } from "@/shared/api/generated/schemas/flagStolenEventPayload.zod";
import { useLiveScoreboardStore } from "@/entities/live-scoreboard/model/store";
import type { PublicEventRecord } from "@/entities/live-scoreboard/model/events";
import {
  useCurrentScoreboardStore,
  type LiveScoreboardFrame,
} from "@/entities/live-scoreboard/model/current";

const eventPageSize = 100;
const maximumCatchUpPages = 10;
const feedRetryIntervalMs = 6_000;

async function getEventPage(signal: AbortSignal, after?: string): Promise<PublicEventRecord[] | null> {
  try {
    const events = await getClientEvents(after ? {
      after
    } : undefined, signal);
    return events.flatMap((event) => {
      const parsed = PublicEvent.safeParse(event);
      return parsed.success ? [parsed.data] : [];
    });
  } catch (error) {
    if (after && axios.isAxiosError(error) && error.response?.status === 400) {
      return null;
    }

    throw error;
  }
}

export function LiveEventsProvider({ children }: {
  children: ReactNode
}) {
  useEffect(() => {
    if (DEMO_MODE) {
      return;
    }

    const socket = getLiveEventsSocket();
    let feedRequest: AbortController | undefined;

    const updateCurrentScoreboard = () => {
      const state = useScoreboardStore.getState();
      useCurrentScoreboardStore.getState().setContext({
        phase: state.phase,
        generation: state.generation,
        resetPending: state.resetPending,
        round: state.round,
        runtimeRound: state.runtimeRound,
        teams: state.teams,
        tasks: state.tasks,
        teamTasks: state.teamTasks,
      });
    };
    updateCurrentScoreboard();

    const syncFeed = async () => {
      feedRequest?.abort();
      if (useScoreboardStore.getState().resetPending) {
        return;
      }

      const request = new AbortController();
      feedRequest = request;
      const { signal } = request;

      try {
        const cursor = useLiveScoreboardStore.getState().events[0]?.id;
        const latest = await getEventPage(signal);
        if (signal.aborted || !latest) {
          return;
        }

        useLiveScoreboardStore.getState().hydrateEvents(latest);
        if (!cursor || latest[0]?.id === cursor) {
          return;
        }

        let after = cursor;
        for (let page = 0; page < maximumCatchUpPages; page += 1) {
          const events = await getEventPage(signal, after);
          if (signal.aborted) {
            return;
          }

          if (events === null) {
            useLiveScoreboardStore.getState().clear();
            const reset = await getEventPage(signal);
            if (!signal.aborted && reset) {
              useLiveScoreboardStore.getState().hydrateEvents(reset);
            }

            return;
          }

          useLiveScoreboardStore.getState().hydrateEvents(events);
          if (events.length < eventPageSize) {
            return;
          }

          const newest = events.at(-1)?.id;
          if (!newest || newest === after) {
            return;
          }

          after = newest;
        }
      } catch {
        if (!signal.aborted) {
          useLiveScoreboardStore.getState().setError("connectionLost");
        }
      } finally {
        if (feedRequest === request) {
          feedRequest = undefined;
          if (!signal.aborted && !socket.connected) {
            useLiveScoreboardStore.getState().setError("connectionLost");
          }
        }
      }
    };

    const onReady = () => {
      useLiveScoreboardStore.getState().setError(null);
      void syncFeed();
    };
    const onError = () => {
      useLiveScoreboardStore.getState().setError("connectionLost");
    };
    const onDisconnect = () => {
      feedRequest?.abort();
      onError();
    };
    const onEvent = ({ data }: FlagStolenEventPayloadOutput) => {
      useLiveScoreboardStore.getState().pushNotification(data);
    };
    const onAnnouncement = (payload: {
      data: PublicEventRecord
    }) => {
      useLiveScoreboardStore.getState().hydrateEvents([payload.data]);
    };

    const onLiveScoreboard = (payload: {
      data: LiveScoreboardFrame
    }) => {
      useCurrentScoreboardStore.getState().receiveFrame(payload.data);
    };

    socket.on("connect", onReady);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onError);
    socket.on("flag_stolen", onEvent);
    socket.on("live_scoreboard", onLiveScoreboard);
    socket.on("admin_message", onAnnouncement);
    if (socket.connected) {
      onReady();
    }

    const feedRetryTimer = window.setInterval(() => {
      if (!feedRequest && (!socket.connected || useLiveScoreboardStore.getState().error)) {
        void syncFeed();
      }
    }, feedRetryIntervalMs);
    const unsubscribeScoreboard = useScoreboardStore.subscribe((state, previous) => {
      updateCurrentScoreboard();
      if (state.generation !== previous.generation || state.resetPending !== previous.resetPending) {
        feedRequest?.abort();
        if (state.resetPending) {
          useLiveScoreboardStore.getState().clear();
        } else {
          void syncFeed();
        }
      }
    });
    return () => {
      window.clearInterval(feedRetryTimer);
      feedRequest?.abort();
      unsubscribeScoreboard();
      socket.off("connect", onReady);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onError);
      socket.off("flag_stolen", onEvent);
      socket.off("live_scoreboard", onLiveScoreboard);
      socket.off("admin_message", onAnnouncement);
    };
  }, []);
  return <>{children}</>;
}
