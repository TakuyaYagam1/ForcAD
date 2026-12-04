import { useEffect, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGameEventsSocket } from "@/shared/lib/socket";
import {
  useScoreboardStore,
  type InitScoreboardPayload,
  type GameStatePayload,
} from "@/entities/scoreboard/model/store";
import { useCurrentScoreboardStore } from "@/entities/live-scoreboard/model/current";
import { useScoreboardInit } from "@/entities/scoreboard/api/useScoreboardInit";
import type { Scoreboard } from "@/shared/api/generated/schemas/client/scoreboard.zod";
import { getClientStatus } from "@/shared/api/generated/endpoints";
import { refreshGameQueries, setQuerySnapshot } from "@/shared/lib/queryClient";

function initialSnapshotPayload(scoreboard: Scoreboard): InitScoreboardPayload {
  return {
    state: scoreboard.state,
    teams: scoreboard.teams,
    tasks: scoreboard.tasks,
    config: {
      round_time: scoreboard.runtime.round_time,
      rounds: scoreboard.config.rounds,
    },
    snapshotGeneration: scoreboard.runtime.generation,
  };
}

interface AppliedSnapshot {
  data: object;
  generation: number;
}

interface LatestUpdate {
  data: GameStatePayload;
  generation: number;
}

export function GameEventsProvider({ children }: {
  children: ReactNode
}) {
  const queryClient = useQueryClient();
  const scoreboard = useScoreboardInit();
  const appliedSnapshot = useRef<AppliedSnapshot | null>(null);
  const latestUpdate = useRef<LatestUpdate | null>(null);
  const scoreboardBaselineInFlight = useRef(false);
  const runtime = useQuery({
    queryKey: ["game-runtime"],
    queryFn: ({ signal }) => {
      return getClientStatus(signal)
    },
    refetchInterval: 5000,
    retry: 2,
  });
  useEffect(() => {
    if (runtime.isError && !runtime.data) {
      useScoreboardStore.getState().invalidateRuntime();
    } else if (runtime.data) {
      useScoreboardStore.getState().setRuntime(runtime.data);
      const current = useScoreboardStore.getState();
      if (current.publishedGeneration !== current.generation) {
        const cached = queryClient.getQueryData<{
          runtime?: {
            generation: number;
          };
          snapshotGeneration?: number;
        } | null>(["scoreboardInit"]);
        const cachedGeneration = cached
          ? cached.snapshotGeneration ??
            cached.runtime?.generation ??
            current.publishedGeneration
          : null;
        const hasCurrentBaseline =
          cachedGeneration !== null && cachedGeneration >= current.generation;
        if (cached && !hasCurrentBaseline) {
          queryClient.setQueryData(["scoreboardInit"], null);
        }

        if (!hasCurrentBaseline && !scoreboardBaselineInFlight.current) {
          scoreboardBaselineInFlight.current = true;
          const releaseBaseline = () => {
            scoreboardBaselineInFlight.current = false;
          };
          void queryClient.refetchQueries({
            queryKey: ["scoreboardInit"],
            exact: true,
          }).then(releaseBaseline, releaseBaseline);
        }
      }
    }
  }, [queryClient, runtime.data, runtime.dataUpdatedAt, runtime.isError]);

  useEffect(() => {
    const snapshot = scoreboard.data;
    const current = useScoreboardStore.getState();
    if (!snapshot || snapshot === appliedSnapshot.current?.data) {
      return;
    }

    if (queryClient.getQueryData(["scoreboardInit"]) !== snapshot) {
      return;
    }

    const snapshotGeneration = snapshot.runtime.generation;
    if (!current.handleInitScoreboardMessage(initialSnapshotPayload(snapshot))) {
      const previous = appliedSnapshot.current;
      const latest = useScoreboardStore.getState();
      if (
        previous &&
        previous.generation === latest.generation &&
        previous.generation === latest.publishedGeneration
      ) {
        setQuerySnapshot(queryClient, ["scoreboardInit"], previous.data);
      } else {
        queryClient.setQueryData(["scoreboardInit"], null);
      }

      return;
    }

    appliedSnapshot.current = {
      data: snapshot,
      generation: snapshotGeneration,
    };
    const update = latestUpdate.current;
    if (
      update &&
      update.generation === snapshotGeneration &&
      snapshotGeneration === useScoreboardStore.getState().generation
    ) {
      current.handleUpdateScoreboardMessage(update.data);
    }

    useCurrentScoreboardStore.getState().noteSnapshotGeneration(snapshotGeneration);
    if (!useScoreboardStore.getState().connected) {
      useScoreboardStore.getState().setError("connectionLost");
    }
  }, [queryClient, scoreboard.data]);

  useEffect(() => {
    const socket = getGameEventsSocket();
    const onConnect = () => {
      latestUpdate.current = null;
      useScoreboardStore.getState().setConnected(true);
      useScoreboardStore.getState().setError(null);
      void queryClient.refetchQueries({
        queryKey: ["scoreboardInit"],
        exact: true
      });
      void queryClient.refetchQueries({
        queryKey: ["game-runtime"],
        exact: true
      });
      refreshGameQueries(queryClient);
    };
    const onDisconnect = () => {
      useScoreboardStore.getState().setConnected(false);
      useScoreboardStore.getState().setError("connectionLost");
    };
    const onInit = ({ data }: {
      data: InitScoreboardPayload
    }) => {
      const current = useScoreboardStore.getState();
      const snapshotGeneration =
        data.snapshotGeneration ?? data.runtime?.generation ?? current.generation;
      if (!current.handleInitScoreboardMessage(data)) {
        return;
      }

      latestUpdate.current = null;
      appliedSnapshot.current = {
        data,
        generation: snapshotGeneration,
      };
      setQuerySnapshot(queryClient, ["scoreboardInit"], data);
      if (data.runtime) {
        setQuerySnapshot(queryClient, ["game-runtime"], data.runtime);
        useCurrentScoreboardStore.getState().noteSnapshotGeneration(snapshotGeneration);
      }

      refreshGameQueries(queryClient);
    };
    const onUpdate = ({ data }: {
      data: GameStatePayload
    }) => {
      const current = useScoreboardStore.getState();
      if (!current.handleUpdateScoreboardMessage(data)) {
        return;
      }

      latestUpdate.current = {
        data,
        generation: useScoreboardStore.getState().generation,
      };
      refreshGameQueries(queryClient);
    };
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onDisconnect);
    socket.on("init_scoreboard", onInit);
    socket.on("update_scoreboard", onUpdate);
    if (socket.connected) {
      onConnect();
    }

    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onDisconnect);
      socket.off("init_scoreboard", onInit);
      socket.off("update_scoreboard", onUpdate);
    };
  }, [queryClient]);
  return <>{children}</>;
}
