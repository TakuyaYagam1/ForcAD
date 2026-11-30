import { useQuery } from "@tanstack/react-query";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import {
  getClientFirstBlood,
  getGetClientFirstBloodQueryKey,
} from "@/shared/api/generated/endpoints/client/client";
import { publicEventToLiveEvent, type FlagLiveEvent, type PublicEventRecord } from "./model/events";

const FIRST_BLOOD_REFRESH_INTERVAL_MS = 5_000;

function flagEvents(events: PublicEventRecord[]) {
  return events.map(publicEventToLiveEvent).filter((event): event is FlagLiveEvent => {
    return event !== null && event.kind === "flag_stolen";
  });
}

export function useFirstBlood(disabled = false) {
  const generation = useScoreboardStore((state) => {
    return state.generation;
  });
  const phase = useScoreboardStore((state) => {
    return state.phase;
  });
  const resetPending = useScoreboardStore((state) => {
    return state.resetPending;
  });
  const enabled = !disabled && !resetPending && phase !== "unknown";
  const { data } = useQuery({
    queryKey: [...getGetClientFirstBloodQueryKey(), generation, phase === "finished"] as const,
    queryFn: ({ signal }) => {
      return getClientFirstBlood(signal);
    },
    enabled,
    select: flagEvents,
    staleTime: FIRST_BLOOD_REFRESH_INTERVAL_MS,
    refetchInterval: enabled && phase === "running" ? FIRST_BLOOD_REFRESH_INTERVAL_MS : false,
  });
  return enabled ? data : undefined;
}
