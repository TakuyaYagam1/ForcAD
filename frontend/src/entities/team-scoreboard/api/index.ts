import { getClientTeamHistory } from "@/shared/api/generated/endpoints";
import { infiniteQueryOptions, skipToken } from "@tanstack/react-query";

export type { TeamTaskState, TeamTaskStateRaw } from "../model/normalizeHistory";

export const TEAM_HISTORY_PAGE_SIZE = 50;

export function teamHistoryQueryOptions(
  teamId: string | null,
  publishedRound: number,
  generation: number,
) {
  const queryKey = ["team-history", teamId, publishedRound, generation] as const;
  return infiniteQueryOptions({
    queryKey,
    initialPageParam: publishedRound,
    enabled: Boolean(teamId && publishedRound > 0),
    queryFn: teamId === null
      ? skipToken
      : ({ pageParam, signal }) => {
        return getClientTeamHistory(teamId, {
          through_round: pageParam,
        }, signal)
      },
    getNextPageParam: (page, _pages, through) => {
      const oldest = page.at(-1)?.round;
      const rounds = new Set(page.map((entry) => {
        return entry.round;
      }));
      if (rounds.size < TEAM_HISTORY_PAGE_SIZE || oldest === undefined || oldest <= 1 || oldest > through) {
        return undefined;
      }

      return oldest - 1;
    },
    staleTime: 10_000,
  });
}

export function roundHistoryQueryOptions(
  teamId: string | undefined,
  taskId: string | undefined,
  throughRound: number,
  generation: number,
) {
  return infiniteQueryOptions({
    queryKey: ["round-history", teamId, taskId, generation, throughRound],
    initialPageParam: throughRound,
    enabled: Boolean(teamId && throughRound > 0),
    queryFn: teamId
      ? ({ pageParam, signal }) => {
        return getClientTeamHistory(teamId, {
          task_id: taskId,
          through_round: pageParam,
        }, signal)
      }
      : skipToken,
    getNextPageParam: (page, _pages, through) => {
      const oldest = page.at(-1)?.round;
      const rounds = new Set(page.map((entry) => {
        return entry.round;
      }));
      if (rounds.size < TEAM_HISTORY_PAGE_SIZE || oldest === undefined || oldest <= 1 || oldest > through) {
        return undefined
      }

      return oldest - 1
    },
    // Completed snapshots are immutable within a game generation.
    staleTime: Infinity,
  });
}
