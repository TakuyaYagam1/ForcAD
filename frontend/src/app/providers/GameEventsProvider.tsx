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
  };
}

export function GameEventsProvider({ children }: {
  children: ReactNode
}) {
  const queryClient = useQueryClient();
  const scoreboard = useScoreboardInit();
  const appliedSnapshot = useRef<object | null>(null);
  const latestUpdate = useRef<GameStatePayload | null>(null);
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
    }
  }, [runtime.data, runtime.dataUpdatedAt, runtime.isError]);

  useEffect(() => {
    const snapshot = scoreboard.data;
    const current = useScoreboardStore.getState();
    if (!snapshot || snapshot === appliedSnapshot.current || snapshot.runtime.generation < current.generation) {
      return;
    }

    if (queryClient.getQueryData(["scoreboardInit"]) !== snapshot) {
      return;
    }

    appliedSnapshot.current = snapshot;
    // HTTP scoreboards may come from another replica's short-lived cache.
    // The separate status query owns runtime reconciliation after reconnect.
    current.handleInitScoreboardMessage(initialSnapshotPayload(snapshot));
    if (latestUpdate.current && snapshot.runtime.generation === current.generation) {
      current.handleUpdateScoreboardMessage(latestUpdate.current);
    }

    useCurrentScoreboardStore.getState().noteSnapshotGeneration(snapshot.runtime.generation);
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
      if (data.runtime && data.runtime.generation < useScoreboardStore.getState().generation) {
        return;
      }

      latestUpdate.current = null;
      appliedSnapshot.current = data;
      setQuerySnapshot(queryClient, ["scoreboardInit"], data);
      if (data.runtime) {
        setQuerySnapshot(queryClient, ["game-runtime"], data.runtime);
      }

      useScoreboardStore.getState().handleInitScoreboardMessage(data);
      if (data.runtime) {
        useCurrentScoreboardStore.getState().noteSnapshotGeneration(data.runtime.generation);
      }

      refreshGameQueries(queryClient);
    };
    const onUpdate = ({ data }: {
      data: GameStatePayload
    }) => {
      latestUpdate.current = data;
      useScoreboardStore.getState().handleUpdateScoreboardMessage(data);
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
