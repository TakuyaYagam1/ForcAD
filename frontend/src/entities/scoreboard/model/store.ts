import { create } from "zustand";
import { devtools } from "zustand/middleware";
import type { TeamTask } from "@/entities/team-task/model/types";
import type { GameRuntimeStatus as ApiGameRuntimeStatus } from "@/shared/api/generated/schemas/gameRuntimeStatus.zod";
import type { GameState } from "@/shared/api/generated/schemas/client/gameState.zod";
import type { ParticipantTask } from "@/shared/api/generated/schemas/client/participantTask.zod";
import type { ParticipantTeam } from "@/shared/api/generated/schemas/client/participantTeam.zod";
import type { ScoreboardTeamTask } from "@/shared/api/generated/schemas/client/scoreboardTeamTask.zod";
import { finiteNumber } from "@/shared/lib/numbers";
import type { GamePhase } from "@/shared/lib/gameStatus";
import { compareUuid } from "@/shared/lib/uuid";
import {
  acceptsPublishedSnapshot,
  getActiveTeamTasks,
  mapRawTeamTask,
  recalculateTeamScores,
} from "./transforms";

export type RawTeamTask = ScoreboardTeamTask;

export type GameStatePayload = GameState;

export type GameRuntimeStatus = Omit<ApiGameRuntimeStatus, "phase"> & {
  phase: GamePhase;
};

export type ScoreboardTeam = ParticipantTeam & {
  score?: number;
  token?: string;
  taskStats?: unknown;
};
type ScoreboardError = "connectionLost" | "stateUnavailable" | null;

export interface InitScoreboardPayload {
  state: GameStatePayload | null;
  teams: ScoreboardTeam[];
  tasks: ParticipantTask[];
  config: {
    round_time: number;
    rounds: number | null;
    public_scoreboard_freeze_rounds: number;
  };
  runtime?: GameRuntimeStatus;
  snapshotGeneration?: number;
}
interface ScoreboardState {
  round: number;
  publishedGeneration: number | null;
  roundLimit: number | null;
  roundStart: number | null;
  snapshotEpoch: number;
  roundTime: number | null;
  roundProgress: number | null;
  teams: ScoreboardTeam[] | null;
  npcTeams: ScoreboardTeam[];
  tasks: ParticipantTask[] | null;
  teamTasks: TeamTask[] | null;
  error: ScoreboardError;
  connected: boolean;
  phase: GameRuntimeStatus["phase"];
  roundWaiting: boolean;
  resultsPending: boolean;
  practice: boolean;
  canStart: boolean;
  canStartPractice: boolean;
  resetPending: boolean;
  generation: number;
  scheduledStart: string | null;
  pausedAt: number | null;
  pausedSeconds: number;
  runtimeRound: number | null;
  currentRoundStart: number | null;
  publicScoreboardFreezeRounds: number;
  publicBoardFrozen: boolean;
  publicBoardManualUnfreeze: boolean;
  setError(error: ScoreboardError): void;
  setConnected(connected: boolean): void;
  setRoundTime(roundTime: number | null): void;
  setRuntime(runtime: GameRuntimeStatus): void;
  invalidateRuntime(): void;
  handleInitScoreboardMessage(payload: InitScoreboardPayload): boolean;
  handleUpdateScoreboardMessage(payload: GameStatePayload): boolean;
}

export const useScoreboardStore = create<ScoreboardState>()(
  devtools((set, get) => {
    return {
      round: 0,
      publishedGeneration: null,
      roundLimit: null,
      roundStart: null,
      snapshotEpoch: 0,
      roundTime: null,
      roundProgress: null,
      teams: null,
      npcTeams: [],
      tasks: null,
      teamTasks: null,
      error: null,
      connected: false,
      phase: "unknown",
      roundWaiting: false,
      resultsPending: false,
      practice: false,
      canStart: false,
      canStartPractice: false,
      resetPending: false,
      generation: 0,
      scheduledStart: null,
      pausedAt: null,
      pausedSeconds: 0,
      runtimeRound: null,
      currentRoundStart: null,
      publicScoreboardFreezeRounds: 0,
      publicBoardFrozen: false,
      publicBoardManualUnfreeze: false,
      setError: (error) => {
        return set({
          error
        })
      },
      setConnected: (connected) => {
        return set({
          connected
        })
      },
      setRoundTime: (roundTime) => {
        return set({
          roundTime
        })
      },
      invalidateRuntime: () => {
        return set({
          phase: "unknown",
          roundWaiting: false,
          resultsPending: false,
          canStart: false,
          canStartPractice: false,
          pausedAt: null,
          pausedSeconds: 0,
          runtimeRound: null,
          currentRoundStart: null,
          publicBoardFrozen: false,
          publicBoardManualUnfreeze: false,
        })
      },
      setRuntime: (runtime) => {
        if (runtime.generation < get().generation) {
          return;
        }

        return set({
          phase: runtime.phase,
          roundWaiting: runtime.round_waiting === true,
          resultsPending: runtime.results_pending === true,
          practice: runtime.practice === true,
          canStart: runtime.can_start === true,
          canStartPractice: runtime.can_start_practice === true,
          resetPending: runtime.reset_pending === true,
          generation: runtime.generation ?? 0,
          scheduledStart: runtime.scheduled_start ?? null,
          pausedAt: runtime.paused_at,
          pausedSeconds: finiteNumber(runtime.paused_seconds),
          runtimeRound:
          runtime.round == null ? null : finiteNumber(runtime.round),
          currentRoundStart: runtime.round_start
            ? finiteNumber(runtime.round_start)
            : null,
          publicBoardFrozen: runtime.public_board_frozen === true,
          publicBoardManualUnfreeze: runtime.public_board_manual_unfreeze === true,
          ...(runtime.round_time && runtime.round_time > 0
            ? {
              roundTime: runtime.round_time
            }
            : {}),
        })
      },
      handleInitScoreboardMessage: (payload) => {
        const { state, teams, tasks, config, runtime } = payload;
        const current = get();
        const snapshotGeneration =
          payload.snapshotGeneration ?? runtime?.generation ?? current.generation;
        if (!acceptsPublishedSnapshot({
          generation: current.generation,
          publishedGeneration: current.publishedGeneration,
          round: current.round,
        }, {
          generation: snapshotGeneration,
          round: state?.round ?? null,
        })) {
          return false;
        }

        const activeTeams = teams.filter((team) => {
          return team.active !== false
        });
        const playerTeams = activeTeams.filter((team) => {
          return team.kind !== "npc"
        });
        const activeTasks = [...tasks].sort((a, b) => {
          return compareUuid(a.id, b.id)
        });
        const teamTasks = getActiveTeamTasks(
          state?.team_tasks ?? [],
          playerTeams,
          activeTasks,
        );
        set((current) => {
          return {
            teams: recalculateTeamScores(playerTeams, teamTasks),
            npcTeams: activeTeams.filter((team) => {
              return team.kind === "npc"
            }),
            tasks: activeTasks,
            teamTasks,
            round: finiteNumber(state?.round),
            publishedGeneration: snapshotGeneration,
            generation: Math.max(current.generation, snapshotGeneration),
            roundLimit: config.rounds,
            publicScoreboardFreezeRounds: config.public_scoreboard_freeze_rounds,
            roundStart: state?.round_start ?? null,
            snapshotEpoch: current.snapshotEpoch + 1,
            error: state === null ? "stateUnavailable" : null,
            ...(current.runtimeRound === null && !runtime && config.round_time > 0
              ? {
                roundTime: config.round_time
              }
              : {}),
          };
        });
        if (runtime) {
          get().setRuntime(runtime);
        }

        return true;
      },
      handleUpdateScoreboardMessage: (payload) => {
        const current = get();
        if (current.publicBoardFrozen) {
          return false;
        }

        const round = finiteNumber(payload.round);
        if (
          current.publishedGeneration !== null &&
          current.publishedGeneration !== current.generation
        ) {
          return false;
        }

        if (
          current.publishedGeneration === current.generation &&
          round < current.round
        ) {
          return false;
        }

        const { teams, tasks } = current;
        const teamTasks = teams && tasks
          ? getActiveTeamTasks(payload.team_tasks ?? [], teams, tasks)
          : (payload.team_tasks ?? []).map(mapRawTeamTask);
        set({
          round,
          publishedGeneration: current.publishedGeneration ?? current.generation,
          roundStart: payload.round_start ?? null,
          teamTasks,
          ...(teams ? {
            teams: recalculateTeamScores(teams, teamTasks)
          } : {}),
          error: null,
        });
        return true;
      },
    }
  }),
);
