// src/entities/scoreboard/api/useScoreboardInit.ts
import { useQuery } from "@tanstack/react-query";
import { fetchScoreboardInit } from "./index";
import { acceptsPublishedSnapshot } from "../model/transforms";
import { useScoreboardStore } from "../model/store";
import type { Scoreboard } from "@/shared/api/generated/schemas/client/scoreboard.zod";

class StaleScoreboardSnapshotError extends Error {
  constructor() {
    super("Ignoring a stale scoreboard snapshot.");
    this.name = "StaleScoreboardSnapshotError";
  }
}

const disconnectedRefreshIntervalMs = 6_000;

export function useScoreboardInit() {
  const connected = useScoreboardStore((state) => state.connected);
  return useQuery({
    queryKey: ["scoreboardInit"],
    queryFn: async ({ signal, client }) => {
      const snapshot = await fetchScoreboardInit(signal);
      const store = useScoreboardStore.getState();
      // Runtime query data can lead its Zustand consumer effect by one render.
      const runtime = client.getQueryData<{
        generation: number;
      }>(["game-runtime"]);
      const current = {
        generation: Math.max(store.generation, runtime?.generation ?? store.generation),
        publishedGeneration: store.publishedGeneration,
        round: store.round,
      };
      if (acceptsPublishedSnapshot(current, {
        generation: snapshot.runtime.generation,
        round: snapshot.state?.round ?? null,
      })) {
        return snapshot;
      }

      const cached = client.getQueryData<Scoreboard>(["scoreboardInit"]);
      if (cached) {
        const cachedGeneration =
          cached.runtime?.generation ?? store.publishedGeneration ?? current.generation;
        if (acceptsPublishedSnapshot(current, {
          generation: cachedGeneration,
          round: cached.state?.round ?? null,
        })) {
          return cached;
        }
      }

      throw new StaleScoreboardSnapshotError();
    },
    retry: (failureCount, error) => {
      return !(error instanceof StaleScoreboardSnapshotError) && failureCount < 3;
    },
    refetchInterval: connected ? false : disconnectedRefreshIntervalMs,
    staleTime: Infinity,
  });
}
