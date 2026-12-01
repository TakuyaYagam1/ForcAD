import { create } from "zustand";
import { devtools } from "zustand/middleware";
import type {
  GameRuntimeStatus,
  InitScoreboardPayload,
  ScoreboardTeam,
} from "../../scoreboard/model/store.ts";
import { recalculateTeamScores } from "../../scoreboard/model/transforms.ts";
import type { TeamTask } from "../../team-task/model/types.ts";
import type { RealtimeEventMessage } from "../../../shared/api/realtime.ts";
import { getSlaPercent } from "../../../shared/lib/sla.ts";

export type LiveScoreboardFrame = Extract<
  RealtimeEventMessage,
  {
    type: "live_scoreboard"
  }
>["payload"]["data"];

type LiveScoreboardCell = LiveScoreboardFrame["team_tasks"][number];
type FrameVersion = Pick<LiveScoreboardFrame, "generation" | "round" | "revision">;

export interface CurrentScoreboardContext {
  phase: GameRuntimeStatus["phase"];
  generation: number;
  resetPending: boolean;
  round: number;
  runtimeRound: number | null;
  teams: ScoreboardTeam[] | null;
  tasks: InitScoreboardPayload["tasks"] | null;
  teamTasks: TeamTask[] | null;
}

interface CurrentScoreboardState {
  context: CurrentScoreboardContext | null;
  frame: LiveScoreboardFrame | null;
  pending: LiveScoreboardFrame | null;
  lastVersion: FrameVersion | null;
  snapshotGeneration: number | null;
  setContext(context: CurrentScoreboardContext): void;
  receiveFrame(frame: LiveScoreboardFrame): void;
  noteSnapshotGeneration(generation: number): void;
  reconcile(incoming?: LiveScoreboardFrame): void;
  reset(): void;
}

export const useCurrentScoreboardStore = create<CurrentScoreboardState>()(
  devtools((set, get) => {
    return {
      context: null,
      frame: null,
      pending: null,
      lastVersion: null,
      snapshotGeneration: null,

      setContext: (context) => {
        const previous = get().context;
        if (
          previous &&
          previous.phase === context.phase &&
          previous.generation === context.generation &&
          previous.resetPending === context.resetPending &&
          previous.round === context.round &&
          previous.runtimeRound === context.runtimeRound &&
          previous.teams === context.teams &&
          previous.tasks === context.tasks &&
          previous.teamTasks === context.teamTasks
        ) {
          return;
        }

        set({
          context
        });
        get().reconcile();
      },

      receiveFrame: (frame) => {
        if (!isValidFrame(frame)) {
          return;
        }

        const current = get();
        const comparison = current.lastVersion
          ? compareVersions(frame, current.lastVersion)
          : 1;
        if (comparison < 0) {
          return;
        }

        if (comparison === 0) {
          current.reconcile();
          return;
        }

        current.reconcile(frame);
      },

      noteSnapshotGeneration: (generation) => {
        set({
          snapshotGeneration: isNonnegativeSafeInteger(generation) ? generation : null,
        });
        get().reconcile();
      },

      reconcile: (incoming) => {
        const current = get();
        const scoreboard = current.context;
        let frame = current.frame;
        let pending = incoming ?? current.pending;
        const lastVersion = incoming
          ? {
            generation: incoming.generation,
            round: incoming.round,
            revision: incoming.revision,
          }
          : current.lastVersion;

        if (!scoreboard) {
          set({
            frame: null,
            pending,
            lastVersion,
          });
          return;
        }

        if (scoreboard.resetPending) {
          current.reset();
          return;
        }

        if (scoreboard.phase === "waiting") {
          set({
            frame: null,
            pending: null,
            lastVersion,
          });
          return;
        }

        if (!isNonnegativeSafeInteger(scoreboard.generation)) {
          set({
            frame: null,
            pending,
            lastVersion,
          });
          return;
        }

        if (frame && frame.generation !== scoreboard.generation) {
          frame = null;
        }

        if (pending && pending.generation < scoreboard.generation) {
          pending = null;
        }

        if (pending && pending.generation > scoreboard.generation) {
          frame = null;
          set({
            frame,
            pending,
            lastVersion,
          });
          return;
        }

        if (
          current.snapshotGeneration !== scoreboard.generation ||
          scoreboard.teams === null ||
          scoreboard.tasks === null ||
          scoreboard.teamTasks === null
        ) {
          set({
            frame,
            pending,
            lastVersion,
          });
          return;
        }

        if (scoreboard.phase === "unknown") {
          set({
            frame,
            pending,
            lastVersion,
          });
          return;
        }

        const completeMatrix = (candidate: LiveScoreboardFrame) => {
          return hasCompleteMatrix(candidate, scoreboard.teams!, scoreboard.tasks!);
        };
        if (
          frame &&
          (frame.round <= scoreboard.round || !completeMatrix(frame))
        ) {
          frame = null;
        }

        if (pending) {
          if (
            pending.round <= scoreboard.round ||
            !completeMatrix(pending)
          ) {
            pending = null;
          } else if (
            scoreboard.phase === "running" ||
            scoreboard.phase === "paused" ||
            scoreboard.phase === "finished"
          ) {
            const runtimeRound = scoreboard.runtimeRound;
            if (
              runtimeRound !== null &&
              Number.isSafeInteger(runtimeRound) &&
              runtimeRound > 0 &&
              pending.round <= runtimeRound
            ) {
              frame = pending;
              pending = null;
            }
          }
        }

        set({
          frame,
          pending,
          lastVersion,
        });
      },

      reset: () => {
        const current = get();
        if (
          !current.context &&
          !current.frame &&
          !current.pending &&
          !current.lastVersion &&
          current.snapshotGeneration === null
        ) {
          return;
        }

        set({
          context: null,
          frame: null,
          pending: null,
          lastVersion: null,
          snapshotGeneration: null,
        });
      },
    }
  }),
);

export function selectVisibleLiveScoreboardFrame(
  state: Pick<
    CurrentScoreboardState,
    "context" | "frame" | "pending" | "snapshotGeneration"
  >,
): LiveScoreboardFrame | null {
  const { context, frame, pending, snapshotGeneration } = state;
  if (
    !context ||
    !frame ||
    context.resetPending ||
    context.phase === "waiting" ||
    context.phase === "unknown" ||
    !isNonnegativeSafeInteger(context.generation) ||
    snapshotGeneration !== context.generation ||
    frame.generation !== context.generation ||
    !isNonnegativeSafeInteger(context.round) ||
    frame.round <= context.round ||
    (pending !== null && pending.generation > context.generation) ||
    context.teams === null ||
    context.tasks === null ||
    context.teamTasks === null ||
    !hasCompleteMatrix(frame, context.teams, context.tasks)
  ) {
    return null;
  }

  if (context.phase === "finished") {
    return frame;
  }

  if (
    (context.phase === "running" || context.phase === "paused") &&
    context.runtimeRound !== null &&
    Number.isSafeInteger(context.runtimeRound) &&
    context.runtimeRound > 0 &&
    frame.round <= context.runtimeRound
  ) {
    return frame;
  }

  return null;
}

export function applyLiveScoreboardFrame(
  teams: ScoreboardTeam[],
  teamTasks: TeamTask[],
  frame: LiveScoreboardFrame | null,
): {
  teams: ScoreboardTeam[];
  teamTasks: TeamTask[];
} {
  if (!frame) {
    return {
      teams,
      teamTasks,
    };
  }

  const currentCells = new Map(teamTasks.map((cell) => {
    return [cellKey(cell.teamId, cell.taskId), cell]
  }));
  const liveTeamTasks = frame.team_tasks.map((cell) => {
    const key = cellKey(cell.team_id, cell.task_id);
    const previous = currentCells.get(key);
    const next = mapLiveCell(cell, previous);
    return previous && sameCell(previous, next) ? previous : next
  });
  const rankedTeams = recalculateTeamScores(teams, liveTeamTasks);
  const teamsById = new Map(teams.map((team) => {
    return [team.id, team]
  }));
  const stableTeams = rankedTeams.map((team) => {
    const previous = teamsById.get(team.id);
    return previous && previous.score === team.score ? previous : team
  });

  return {
    teams: stableTeams,
    teamTasks: liveTeamTasks,
  };
}


function isValidFrame(frame: LiveScoreboardFrame): boolean {
  if (
    !isNonnegativeSafeInteger(frame.generation) ||
    !Number.isSafeInteger(frame.round) || frame.round < 1 ||
    !Number.isSafeInteger(frame.revision) || frame.revision < 1 ||
    !Array.isArray(frame.team_tasks)
  ) {
    return false;
  }

  return frame.team_tasks.every((cell) => {
    return typeof cell.team_id === "string" &&
      typeof cell.task_id === "string" &&
      Number.isFinite(cell.score) &&
      Number.isSafeInteger(cell.checks) && cell.checks >= 0 &&
      Number.isSafeInteger(cell.checks_passed) && cell.checks_passed >= 0 &&
      Number.isSafeInteger(cell.stolen) && cell.stolen >= 0 &&
      Number.isSafeInteger(cell.lost) && cell.lost >= 0 &&
      Number.isSafeInteger(cell.status)
  });
}

function hasCompleteMatrix(
  frame: LiveScoreboardFrame,
  teams: ScoreboardTeam[],
  tasks: InitScoreboardPayload["tasks"],
): boolean {
  const teamIds = new Set(teams.map((team) => {
    return team.id
  }));
  const taskIds = new Set(tasks.map((task) => {
    return task.id
  }));
  if (teamIds.size !== teams.length || taskIds.size !== tasks.length) {
    return false;
  }

  const expectedCount = teamIds.size * taskIds.size;
  if (frame.team_tasks.length !== expectedCount) {
    return false;
  }

  const seen = new Set<string>();
  for (const cell of frame.team_tasks) {
    if (!teamIds.has(cell.team_id) || !taskIds.has(cell.task_id)) {
      return false;
    }

    const key = cellKey(cell.team_id, cell.task_id);
    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
  }
  return seen.size === expectedCount;
}

function mapLiveCell(cell: LiveScoreboardCell, previous?: TeamTask): TeamTask {
  const checksPassed = Math.min(cell.checks, cell.checks_passed);
  return {
    teamId: cell.team_id,
    taskId: cell.task_id,
    status: cell.status,
    score: cell.score,
    checks: cell.checks,
    checksPassed,
    sla: getSlaPercent(cell.checks, checksPassed) ?? 0,
    stolen: cell.stolen,
    lost: cell.lost,
    message: previous?.message ?? "",
  };
}

function sameCell(first: TeamTask, second: TeamTask): boolean {
  return first.status === second.status &&
    first.score === second.score &&
    first.checks === second.checks &&
    first.checksPassed === second.checksPassed &&
    first.sla === second.sla &&
    first.stolen === second.stolen &&
    first.lost === second.lost;
}

function cellKey(teamId: string, taskId: string): string {
  return `${teamId}\u0000${taskId}`;
}


function compareVersions(first: FrameVersion, second: FrameVersion): number {
  if (first.generation !== second.generation) {
    return first.generation < second.generation ? -1 : 1
  }

  if (first.round !== second.round) {
    return first.round < second.round ? -1 : 1
  }

  if (first.revision !== second.revision) {
    return first.revision < second.revision ? -1 : 1
  }

  return 0;
}

function isNonnegativeSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
