import { STATUS_META_BY_CODE } from "@/shared/config/statuses";
import { getCombinedSlaPercent } from "@/shared/lib/sla";
import { SERVER_URL } from "@/shared/config/urls";
import type { CircleFlagTransfer, FlagLiveEvent } from "@/entities/live-scoreboard/model/events";
import type { ScoreboardTeam } from "@/entities/scoreboard/model/store";
import type { TeamTask } from "@/entities/team-task/model/types";
import type { ParticipantTask } from "@/shared/api/generated/schemas/client/participantTask.zod";
import { FIRST_BLOOD_SECONDS, type FirstBloodAnnouncement } from "./firstBloodQueue";

const CHECKER_FAILED_LABEL = "CHECK FAILED";

const FLIGHT_SECONDS = 1.15;
const SERVICE_SHAPES = ["circle", "capsule", "quarter", "arch", "turn"];
const NEVER = -1e9;

export interface ScreenFrameSource {
  brandName: string;
  brandLogo: string;
  teams: readonly ScoreboardTeam[];
  tasks: readonly ParticipantTask[];
  cells: readonly TeamTask[];
  events: readonly CircleFlagTransfer[];
  firstBlood: readonly FlagLiveEvent[] | undefined;
  countryMode: boolean;
  round: number;
  roundLimit: number | null;
  roundStart: number | null;
  roundTime: number | null;
  pausedAt: number | null;
  pausedSeconds: number;
  ticking: boolean;
}

export interface ScoreMotion {
  score: number;
  prev: number;
  rank: number;
  fromRank: number;
  lastD: number;
  last: number;
  rankChanged: number;
  streak: number;
  streakStart: number;
  streakN: number;
}

function displayedRank(score: ScoreMotion, at: number) {
  const progress = Math.max(0, Math.min(1, (at - score.rankChanged) / 0.8));
  const eased = 1 - (1 - progress) ** 3;
  return score.fromRank + (score.rank - score.fromRank) * eased;
}

export function updateScreenScores(
  previous: ReadonlyMap<string, ScoreMotion>,
  teams: readonly ScoreboardTeam[],
  at: number,
) {
  const next = new Map<string, ScoreMotion>();
  for (const [rank, team] of teams.entries()) {
    const score = team.score ?? 0;
    const old = previous.get(team.id);
    if (!old) {
      next.set(team.id, {
        score,
        prev: score,
        rank,
        fromRank: rank,
        last: NEVER,
        lastD: 0,
        rankChanged: NEVER,
        streak: 0,
        streakStart: NEVER,
        streakN: 0,
      });
      continue;
    }

    const delta = Math.round((score - old.score) * 100) / 100;
    const sameStreak = at - old.last < 0.65 && Math.sign(delta) === Math.sign(old.lastD);
    next.set(team.id, {
      ...old,
      rank,
      ...(old.rank !== rank ? {
        fromRank: displayedRank(old, at),
        rankChanged: at,
      } : {}),
      ...(delta ? {
        score,
        prev: old.score,
        last: at,
        lastD: delta,
        streak: delta + (sameStreak ? old.streak : 0),
        streakStart: sameStreak ? old.streakStart : at,
        streakN: sameStreak ? old.streakN + 1 : 1,
      } : {
        score
      }),
    });
  }
  return next;
}

export function prepareScreenFrame(
  source: ScreenFrameSource,
  scoresById: ReadonlyMap<string, ScoreMotion>,
  announcements: readonly FirstBloodAnnouncement[],
) {
  // Keep the flag positions stable when live scores change the ranking.
  const roster = [...source.teams].sort((a, b) => a.id.localeCompare(b.id));
  const teamIndices = new Map(roster.map((team, index) => [team.id, index]));
  const serviceIndices = new Map(source.tasks.map((task, index) => [task.id, index]));
  const cells = new Map(source.cells.map((cell) => [`${cell.teamId}:${cell.taskId}`, cell]));
  const teams = roster.map((team) => ({
    name: team.name.toUpperCase(),
    tag: team.name.trim().slice(0, 2).toUpperCase(),
    cc: team.logo_path?.trim()
      ? new URL(team.logo_path.trim(), `${SERVER_URL}/`).href
      : "",
  }));
  const stats = roster.map((team) => {
    const serviceCells = source.cells.filter((cell) => cell.teamId === team.id);
    return {
      sla: getCombinedSlaPercent(serviceCells.filter((cell) => cell.checks > 0)),
      stolen: serviceCells.reduce((count, cell) => count + cell.stolen, 0),
      lost: serviceCells.reduce((count, cell) => count + cell.lost, 0),
    };
  });
  const services = source.tasks.map((task, index) => ({
    name: task.name.toUpperCase(),
    shape: SERVICE_SHAPES[index % SERVICE_SHAPES.length],
    sla: getCombinedSlaPercent(source.cells.filter((cell) =>
      cell.taskId === task.id && teamIndices.has(cell.teamId) && cell.checks > 0)),
  }));
  const serviceState = roster.map((team) => source.tasks.map((task) => {
    const cell = cells.get(`${team.id}:${task.id}`);
    return {
      status: cell?.status === 110 ? CHECKER_FAILED_LABEL : (cell && STATUS_META_BY_CODE[cell.status]?.label) ?? "NO DATA",
      sla: cell?.checks ? cell.sla : null,
      score: cell?.score ?? null,
      stolen: cell?.stolen ?? 0,
      lost: cell?.lost ?? 0,
      msg: "",
    };
  }));
  const locateCapture = (event: FlagLiveEvent | CircleFlagTransfer) => {
    const thief = teamIndices.get(event.attackerId);
    const victim = teamIndices.get(event.victimId);
    const service = event.taskId === undefined ? undefined : serviceIndices.get(event.taskId);
    if (thief === undefined || victim === undefined || thief === victim || service === undefined) {
      return [];
    }

    const t0 = event.ts / 1000;
    return [{
      id: event.id,
      thief,
      victim,
      service,
      t0,
      ta: t0 + FLIGHT_SECONDS,
      dur: FLIGHT_SECONDS,
      delta: event.kind === "flag_stolen" ? event.delta ?? 0 : 0,
    }];
  };
  const events = source.events.flatMap((event) => locateCapture(event));
  const firstBlood = announcements.flatMap(({ event, start }) => locateCapture(event).map(capture => ({
    ...capture,
    t: start,
  })));
  const scores = roster.map((team) => scoresById.get(team.id)!);
  const N = teams.length;
  const tl = {
    events,
    heat(t: number, tau: number) {
      const heat = Array.from({
        length: N
      }, () => new Array<number>(N).fill(0));
      for (const event of events) {
        const age = t - event.ta;
        if (age >= 0 && age < tau * 6) {
          heat[event.thief][event.victim] += Math.exp(-age / tau);
        }
      }

      return heat;
    },
  };

  const frame = (t: number, motion: boolean) => {
    const roundLen = Math.max(1, source.roundTime ?? 1);
    const since = source.roundStart === null ? roundLen : Math.max(
      0,
      (source.pausedAt ?? t) - source.roundStart - source.pausedSeconds,
    );
    const remaining = source.ticking ? Math.max(0, roundLen - since) : 0;
    const lastIn = new Array<number>(N).fill(NEVER);
    const lastOut = new Array<number>(N).fill(NEVER);
    if (motion) {
      for (const event of events) {
        if (event.ta <= t) {
          lastIn[event.thief] = Math.max(lastIn[event.thief], event.ta);
        }

        if (event.t0 <= t) {
          lastOut[event.victim] = Math.max(lastOut[event.victim], event.t0);
        }
      }
    }

    const recent = events
      .filter((event) => event.t0 <= t + 1)
      .sort((a, b) => b.t0 - a.t0)
      .slice(0, 12);

    return {
      t,
      brandName: source.brandName,
      brandLogo: source.brandLogo,
      N,
      tl: motion ? tl : {
        ...tl,
        events: []
      },
      teams,
      services,
      serviceState,
      scores: motion ? scores : scores.map((score) => ({
        ...score,
        prev: score.score,
        last: NEVER,
      })),
      scoreRank: scores.map((score) => motion ? displayedRank(score, t) : score.rank),
      stats,
      round: source.round,
      prevRound: Math.max(1, source.round - 1),
      totalRounds: source.roundLimit,
      roundLen,
      since,
      remaining,
      clockAvailable: source.ticking && source.roundStart !== null && source.roundTime !== null,
      clockPaused: source.pausedAt !== null,
      flying: motion ? events.filter((event) => event.t0 <= t && t <= event.ta + 1.1) : [],
      recent,
      fb: firstBlood.filter((event) => event.t <= t && t < event.t + FIRST_BLOOD_SECONDS),
      lastIn,
      lastOut,
    };
  };

  return {
    frame,
    teamIndices
  };
}

export type ScreenFrame = ReturnType<ReturnType<typeof prepareScreenFrame>["frame"]>;
