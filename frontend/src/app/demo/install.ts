import { validateTeam, validateTask } from "@/shared/lib/adminValidation";
import { prepareAnnouncement } from "@/shared/lib/prepareAnnouncement";
import { refreshGameQueries } from "@/shared/lib/queryClient";
import { randomHex, randomUuid } from "@/shared/lib/random";
import { getSlaPercent } from "@/shared/lib/sla";
import { AxiosError, AxiosHeaders } from "axios";
import type { AxiosAdapter, InternalAxiosRequestConfig } from "axios";
import type { Team, TeamDraft } from "@/entities/team/model/types";
import type { Task, TaskDraft } from "@/entities/task/model/types";
import type { TeamTaskLogEntry } from "@/entities/team-task/model/types";
import {
  TEAM_HISTORY_PAGE_SIZE,
  type TeamTaskStateRaw,
} from "@/entities/team-scoreboard/api";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import type { GameRuntimeStatus, RawTeamTask } from "@/entities/scoreboard/model/store";
import { useLiveScoreboardStore } from "@/entities/live-scoreboard/model/store";
import { mergeLiveEvents, type FlagLiveEvent } from "@/entities/live-scoreboard/model/events";
import {
  AdminBulkDeactivateRequest,
  AdminGameSettingsUpdate,
  GetAdminCheckerOverviewParams,
  GetAdminCheckerStatsParams,
  type AdminCheckerOverview,
  type AdminCheckerStats,
  type CheckerLogPage,
} from "@/shared/api/generated/schemas";
import { api, http } from "@/shared/lib/axios";
import { STATUS_OK } from "@/shared/config/statuses";
import {
  createDemoCaptureTotals,
  createDemoTeams,
  createDemoTasks,
  createDemoTeamTasks,
  createDemoHistory,
  DEMO_DEFAULT_SCORE,
  DEMO_INITIAL_CAPTURE_EVENTS,
  type DemoCapture,
  type DemoCaptureTotalsByCell,
  demoUuid,
  DEMO_INITIAL_ROUND,
  DEMO_ROUND_TIME,
} from "./data";

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;
const DEMO_SESSION_STORAGE_KEY = "forcad-demo-auth";
const DEMO_REQUEST_DELAY_MS = 100;
const DEMO_ADMIN_LOG_LIMIT = 10;
const DEMO_ADMIN_USERNAME = "demo";
const DEMO_ADMIN_PASSWORD = "demo";
const DEMO_CAPTURE_DELTA = 185;
const DEMO_RANK_SCORE_STEP = 1_000;
const DEMO_FAILED_STATUSES = [102, 103, 104, 110];
const GAME_ACTION_PATH =
  /^\/admin\/game\/(start|start_practice|start_final|pause|resume|finish|freeze|unfreeze)$/;
const UUID_PATH = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const UUID_PATTERN = new RegExp(`^${UUID_PATH}$`, "i");
const ADMIN_ENTITY_PATH = new RegExp(`^/admin/(teams|tasks)(?:/(${UUID_PATH}))?$`, "i");
const ADMIN_BULK_PATH = /^\/admin\/(teams|tasks)\/(activate|deactivate)$/;
const CLIENT_TEAM_HISTORY_PATH = new RegExp(`^/client/teams/(${UUID_PATH})$`, "i");
const CLIENT_CHECKER_LOGS_PATH = new RegExp(`^/client/teams/(${UUID_PATH})/tasks/(${UUID_PATH})/logs$`, "i");

const initialDemoGameSettings = (): Omit<AdminGameSettingsUpdate, "generation" | "settings_version" | "start_time"> => {
  return {
    rounds: 300,
    flag_lifetime: 3,
    game_hardness: 10,
    inflation: false,
    volga_attacks_mode: false,
    round_time: DEMO_ROUND_TIME,
    extra_checks: 0,
    public_scoreboard_freeze_rounds: 0,
    mode: "classic",
    timezone: "UTC",
  }
};

function versionRecord<T extends TeamDraft | TaskDraft>(record: T) {
  return {
    ...record,
    version: randomUuid(),
  };
}

let teams: Team[] = [];
let tasks: Task[] = [];
let rawTeamTasks: RawTeamTask[] = [];
let teamTaskHistory: TeamTaskStateRaw[] = [];
type DemoFlagLiveEvent = FlagLiveEvent & {
  captureRound: number;
};

const demoFirstBlood = new Map<string, DemoFlagLiveEvent>();
const demoAdminLogIds = new Map<string, string>();
let round = DEMO_INITIAL_ROUND;
let roundStart = 0;
let currentRoundStart = 0;
let currentRoundTime = DEMO_ROUND_TIME;
let isLoggedIn = false;
let phase: "waiting" | "running" | "paused" | "finished" = "running";
let practice = false;
let generation = 0;
let demoSettingsRevision = 0;
let scheduledStart = new Date(Date.now() - ONE_HOUR_MS).toISOString();
let pausedAt: number | null = null;
let pausedSeconds = 0;
let publicBoardFrozen = false;
let publicBoardManualUnfreeze = false;
let demoCsrfToken = "";
let demoGameSettings = initialDemoGameSettings();

function getRuntime(): GameRuntimeStatus {
  return {
    phase,
    practice,
    generation,
    can_start: phase === "waiting",
    can_start_practice: phase === "waiting" && new Date(scheduledStart).getTime() > Date.now(),
    reset_pending: false,
    scheduled_start: scheduledStart,
    paused_at: pausedAt,
    paused_seconds: pausedSeconds,
    round_time: phase === "waiting" ? demoGameSettings.round_time : currentRoundTime,
    round: phase === "waiting" ? 0 : round + 1,
    round_start: phase === "waiting" ? null : currentRoundStart,
    round_waiting: false,
    results_pending: false,
    public_board_frozen: publicBoardFrozen,
    public_board_manual_unfreeze: publicBoardManualUnfreeze,
  };
}

function getDemoConfig() {
  return {
    id: 1,
    flag_lifetime: demoGameSettings.flag_lifetime,
    game_hardness: demoGameSettings.game_hardness,
    inflation: demoGameSettings.inflation,
    volga_attacks_mode: demoGameSettings.volga_attacks_mode,
    round_time: demoGameSettings.round_time,
    rounds: demoGameSettings.rounds,
    public_scoreboard_freeze_rounds: demoGameSettings.public_scoreboard_freeze_rounds,
    mode: demoGameSettings.mode,
    timezone: demoGameSettings.timezone,
    start_time: scheduledStart,
    real_round: round,
    game_running: phase === "running",
  };
}

function getDemoRules() {
  const hardness = demoGameSettings.game_hardness;
  const examples: Array<[number, number]> = [
    [DEMO_DEFAULT_SCORE, DEMO_DEFAULT_SCORE],
    [10, 10],
  ];
  return {
    config: getDemoConfig(),
    runtime: getRuntime(),
    extra_checks: demoGameSettings.extra_checks,
    services: tasks.filter((task) => {
      return task.active
    }).map((task) => {
      return {
        name: task.name,
        initial_fp: task.default_score,
      }
    }),
    limits: {
      max_batch_size: 100,
      team_flag_rate: 200,
      team_flag_burst: 500,
      ip_request_rate: null,
    },
    scoring_examples: examples.map(([attackerFp, victimFp]) => {
      const baseGain = 50 * Math.sqrt(hardness) / (
        1 + Math.exp(
          (Math.sqrt(attackerFp) - Math.sqrt(victimFp)) *
          Math.log(Math.log(hardness)) / 12
        )
      );
      const lossFp = Math.min(victimFp, baseGain);
      return {
        attacker_fp: attackerFp,
        victim_fp: victimFp,
        gain_fp: demoGameSettings.inflation ? baseGain : Math.min(baseGain, lossFp),
        loss_fp: lossFp,
      }
    }),
  };
}

function getParticipantTeams() {
  return teams
    .filter((team) => {
      return team.active
    })
    .map(({ id, name, ip, kind, highlighted, active, logo_path }) => {
      return {
        id: id!,
        name,
        ip,
        kind,
        highlighted,
        active,
        logo_path,
      }
    });
}

function getParticipantTasks() {
  return tasks
    .filter((task) => {
      return task.active
    })
    .map(({ id, name }) => {
      return {
        id: id!,
        name
      }
    });
}

function demoCheckerMessage(status: number) {
  switch (status) {
    case STATUS_OK:
      return "OK";
    case 102:
      return "Stored data is missing or corrupted";
    case 103:
      return "The service returned an invalid response";
    case 104:
      return "Service unavailable: connection refused";
    case 110:
      return "The checker could not complete the check";
    default:
      return "";
  }
}

function withDemoCheckerMessage<T extends RawTeamTask>(cell: T) {
  return {
    ...cell,
    message: demoCheckerMessage(cell.status),
  };
}

function demoCheckerLogs(teamId: string, taskId: string): CheckerLogPage {
  const cell = rawTeamTasks.find((item) => item.team_id === teamId && item.task_id === taskId);
  const logs: CheckerLogPage["logs"] = [];
  if (cell && currentRoundStart > 0) {
    const steps = [
      {
        action: "get",
        delay: 9,
        status: cell.status
      },
      {
        action: "put",
        delay: 6,
        status: STATUS_OK
      },
      {
        action: "check",
        delay: 3,
        status: STATUS_OK
      },
    ];
    const now = Date.now();
    for (const { action, delay, status } of steps) {
      const finishedAt = (currentRoundStart + delay) * 1000;
      if (finishedAt > now) {
        continue;
      }

      logs.push({
        id: demoUuid((round + 1) * 10 + delay),
        round: round + 1,
        action,
        stage: "classic",
        started_at: new Date(finishedAt - 400).toISOString(),
        finished_at: new Date(finishedAt).toISOString(),
        duration_ms: 400,
        timed_out: false,
        status,
        public_message: demoCheckerMessage(status),
      });
    }
  }

  return {
    team_id: teamId,
    task_id: taskId,
    limit: 100,
    has_more: false,
    logs
  };
}

function getDemoScoreboard() {
  const participantTeams = getParticipantTeams();
  const participantTasks = getParticipantTasks();
  const teamIds = new Set(participantTeams.map((team) => {
    return team.id
  }));
  const taskIds = new Set(participantTasks.map((task) => {
    return task.id
  }));

  return {
    state: {
      round_start: roundStart,
      round,
      team_tasks: rawTeamTasks.filter(
        (cell) => {
          return teamIds.has(cell.team_id) && taskIds.has(cell.task_id)
        },
      ).map(withDemoCheckerMessage),
    },
    teams: participantTeams,
    tasks: participantTasks,
    config: getDemoConfig(),
    runtime: getRuntime(),
  };
}

function publishState() {
  const scoreboard = useScoreboardStore.getState();
  scoreboard.handleInitScoreboardMessage(getDemoScoreboard());
  scoreboard.setConnected(true);
  refreshGameQueries();
}

function rememberSession(value: boolean) {
  isLoggedIn = value;
  demoCsrfToken = value ? randomHex(32) : "";

  try {
    if (value) {
      sessionStorage.setItem(DEMO_SESSION_STORAGE_KEY, "on");
    } else {
      sessionStorage.removeItem(DEMO_SESSION_STORAGE_KEY);
    }
  } catch {
    // In-memory demo login still works without storage.
  }
}

function rememberDemoFirstBlood(events: DemoFlagLiveEvent[]) {
  for (const event of events) {
    const previous = demoFirstBlood.get(event.taskId);
    if (
      !previous ||
      event.ts < previous.ts ||
      (event.ts === previous.ts && event.id < previous.id)
    ) {
      demoFirstBlood.set(event.taskId, event);
    }
  }
}

export function resetDemoData() {
  practice = false;
  generation += 1;
  scheduledStart = new Date(Date.now() - ONE_HOUR_MS).toISOString();
  demoGameSettings = initialDemoGameSettings();
  demoSettingsRevision = 0;
  phase = "running";
  pausedAt = null;
  pausedSeconds = 0;
  teams = createDemoTeams().map(versionRecord);
  tasks = createDemoTasks().map(versionRecord);
  rawTeamTasks = createDemoTeamTasks(teams, tasks);
  round = DEMO_INITIAL_ROUND;
  const now = Math.floor(Date.now() / 1000);
  currentRoundStart = now - 35;
  currentRoundTime = demoGameSettings.round_time;
  roundStart = currentRoundStart - currentRoundTime;
  teamTaskHistory = createDemoHistory(rawTeamTasks, round, now);
  demoAdminLogIds.clear();
  publishState();

  const scoreboard = useScoreboardStore.getState();
  const captureCounts = new Map<number, number>();
  for (const event of DEMO_INITIAL_CAPTURE_EVENTS) {
    captureCounts.set(
      event.captureRoundOffset,
      (captureCounts.get(event.captureRoundOffset) ?? 0) + 1,
    );
  }
  const capturePositions = new Map<number, number>();
  const seededEvents = DEMO_INITIAL_CAPTURE_EVENTS.map(
    ({
      attackerId,
      victimId,
      taskId,
      delta,
      captureRoundOffset,
      flagRoundOffset,
    }, index): DemoFlagLiveEvent => {
      const capturePosition = capturePositions.get(captureRoundOffset) ?? 0;
      capturePositions.set(captureRoundOffset, capturePosition + 1);
      const captureCount = captureCounts.get(captureRoundOffset)!;
      const roundEnd =
        roundStart + demoGameSettings.round_time * (1 - captureRoundOffset);
      const secondsBeforeRoundEnd =
        ((capturePosition + 1) / (captureCount + 1)) * demoGameSettings.round_time;
      return {
        id: demoUuid(300_000 + index),
        ts: Math.floor(roundEnd - secondsBeforeRoundEnd) * 1000,
        kind: "flag_stolen",
        attackerId,
        victimId,
        taskId,
        attackerName: scoreboard.teams!.find((team) => {
          return team.id === attackerId
        })!
          .name,
        victimName: scoreboard.teams!.find((team) => {
          return team.id === victimId
        })!
          .name,
        taskName: tasks.find((task) => {
          return task.id === taskId
        })!
          .name,
        flagRound: DEMO_INITIAL_ROUND - flagRoundOffset,
        captureRound: DEMO_INITIAL_ROUND - captureRoundOffset,
        delta,
      }
    },
  );
  demoFirstBlood.clear();
  rememberDemoFirstBlood(seededEvents);
  useLiveScoreboardStore.setState({
    events: [
      {
        id: demoUuid(400_000),
        ts: now * 1000,
        kind: "admin_message",
        author: "admin",
        title: "Service checks are back online",
        markdown: "If you still see a failed check, send the service name and round number to the jury.",
      },
      ...seededEvents,
    ],
    error: null
  });
}

export function prepareDemoGame() {
  phase = "waiting";
  practice = false;
  generation += 1;
  scheduledStart = new Date(Date.now() + ONE_DAY_MS).toISOString();
  pausedAt = null;
  pausedSeconds = 0;
  publicBoardFrozen = false;
  publicBoardManualUnfreeze = false;
  round = 0;
  roundStart = 0;
  currentRoundStart = 0;
  teamTaskHistory = [];
  demoFirstBlood.clear();
  demoAdminLogIds.clear();
  rawTeamTasks = rawTeamTasks.map((cell) => {
    return {
      ...cell,
      score: DEMO_DEFAULT_SCORE,
      stolen: 0,
      lost: 0,
      checks: 0,
      checks_passed: 0,
      status: -1,
    }
  });
  publishState();
}

function recordSnapshot(
  totals?: DemoCaptureTotalsByCell,
  teamNames?: ReadonlyMap<string, string>,
) {
  const snapshotRound = round > 0 ? round : getRuntime().round;
  let previousSnapshots: Map<string, TeamTaskStateRaw> | undefined;
  if (teamTaskHistory[0]?.round === snapshotRound) {
    previousSnapshots = new Map();
    for (const entry of teamTaskHistory) {
      if (entry.round !== snapshotRound) {
        break;
      }

      previousSnapshots.set(`${entry.team_id}:${entry.task_id}`, entry);
    }
  }

  const now = Math.floor(Date.now() / 1000);
  const snapshots = rawTeamTasks.map((teamTask) => {
    const key = `${teamTask.team_id}:${teamTask.task_id}`;
    const previous = previousSnapshots?.get(key);
    const captures = totals?.get(key);
    return {
      ...teamTask,
      round: snapshotRound,
      round_flags_captured: captures?.stolen ?? previous?.round_flags_captured ?? 0,
      round_fp_gained: captures?.fpGained ?? previous?.round_fp_gained ?? 0,
      round_flags_lost: captures?.lost ?? previous?.round_flags_lost ?? 0,
      round_opponent_fp: captures?.opponentFp ?? previous?.round_opponent_fp ?? 0,
      round_attackers: captures?.attackers
        ? [...captures.attackers].map(([teamId, attacker]) => {
          return {
            team_id: teamId,
            name: teamNames?.get(teamId) ?? "",
            ...attacker,
          }
        })
        : previous?.round_attackers,
      timestamp: `${now}-${tasks.findIndex((task) => {
        return task.id === teamTask.task_id
      }) + 1}`,
    }
  });
  if (previousSnapshots) {
    teamTaskHistory.splice(0, previousSnapshots.size, ...snapshots);
  } else {
    teamTaskHistory.unshift(...snapshots);
  }
}

function shuffleDemoScores(cells: readonly RawTeamTask[]) {
  const ranked = useScoreboardStore.getState().teams ?? [];
  if (ranked.length < 2) {
    return;
  }

  const order = ranked.map(({ id }) => {
    return id
  });
  // Sattolo's shuffle guarantees every entry leaves its old position.
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * i);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const slaWeights = new Map<string, number>();
  for (const cell of cells) {
    const rate = (getSlaPercent(cell.checks, cell.checks_passed) ?? 0) / 100;
    slaWeights.set(cell.team_id, (slaWeights.get(cell.team_id) ?? 0) + rate);
  }
  const fpByTeam = new Map<string, number>();
  for (const [index, teamId] of order.entries()) {
    const weight = slaWeights.get(teamId) ?? 0;
    if (weight > 0) {
      fpByTeam.set(teamId, ((order.length - index) * DEMO_RANK_SCORE_STEP) / weight);
    }
  }
  // The demo rebases FP to exercise the normal SLA-weighted sort without
  // inventing flag captures or changing the score shown for earlier rounds.
  for (const cell of cells) {
    cell.score = fpByTeam.get(cell.team_id) ?? cell.score;
  }
}

function demoRoundCaptures(
  participantTeams: readonly {
    id: string
  }[],
  participantTasks: readonly {
    id: string
  }[],
): DemoCapture[] {
  if (participantTeams.length < 2) {
    return [];
  }

  return participantTasks.flatMap((task, serviceIndex) => {
    const span = participantTeams.length - 1;
    const offset = 1 + ((round - DEMO_INITIAL_ROUND + serviceIndex) % span + span) % span;
    return participantTeams.map((victim, index) => {
      // Rotating neighbours gives every team one capture and one loss per service.
      const attacker = participantTeams[(index + offset) % participantTeams.length];
      return {
        attackerId: attacker.id,
        victimId: victim.id,
        taskId: task.id,
        delta: DEMO_CAPTURE_DELTA - ((round + serviceIndex * 3 + index * 5) % 13) * 12.5,
      }
    })
  });
}

export function simulateDemoCapture(reorder = false) {
  if (phase !== "running") {
    return;
  }

  const participantTeams = getParticipantTeams().filter((team) => {
    return team.kind !== "npc"
  });
  const participantTasks = getParticipantTasks();
  if (!participantTeams.length || !participantTasks.length) {
    return;
  }

  const teamNames = new Map(participantTeams.map(({ id, name }) => {
    return [id, name]
  }));
  const taskNames = new Map(participantTasks.map(({ id, name }) => {
    return [id, name]
  }));
  const captures = reorder ? [] : demoRoundCaptures(participantTeams, participantTasks);
  const totals = createDemoCaptureTotals(captures);
  round += 1;
  const activeCells = rawTeamTasks.filter(({ team_id, task_id }) => {
    return teamNames.has(team_id) && taskNames.has(task_id)
  });
  for (const [index, cell] of activeCells.entries()) {
    const capturesForCell = totals.get(`${cell.team_id}:${cell.task_id}`);
    if (capturesForCell) {
      cell.score = Math.max(0, cell.score - capturesForCell.opponentFp) + capturesForCell.fpGained;
      cell.stolen += capturesForCell.stolen;
      cell.lost += capturesForCell.lost;
    }

    cell.status = cell.status === STATUS_OK ? DEMO_FAILED_STATUSES[(round + index) % DEMO_FAILED_STATUSES.length] : STATUS_OK;
    cell.checks += 1;
    cell.checks_passed += Number(cell.status === STATUS_OK);
  }
  if (reorder) {
    shuffleDemoScores(activeCells);
  }

  pausedSeconds = 0;
  refreshGameQueries();
  roundStart = currentRoundStart;
  const now = Date.now();
  currentRoundStart = Math.floor(now / 1000);
  currentRoundTime = demoGameSettings.round_time;
  recordSnapshot(totals, teamNames);
  const scoreboard = useScoreboardStore.getState();
  scoreboard.setRuntime(getRuntime());
  scoreboard.handleUpdateScoreboardMessage({
    round,
    round_start: roundStart,
    team_tasks: rawTeamTasks.map(withDemoCheckerMessage),
  });
  if (captures.length > 0) {
    const events = captures.map(({ attackerId, victimId, taskId, delta }, index): DemoFlagLiveEvent => {
      return {
        id: `demo:${generation}:${round}:${index}`,
        ts: now,
        kind: "flag_stolen",
        attackerId,
        victimId,
        taskId,
        attackerName: teamNames.get(attackerId) ?? "",
        victimName: teamNames.get(victimId) ?? "",
        taskName: taskNames.get(taskId) ?? "",
        flagRound: round,
        captureRound: round,
        delta,
      }
    });
    rememberDemoFirstBlood(events);
    useLiveScoreboardStore.setState((current) => {
      return {
        events: mergeLiveEvents(current.events, events),
        error: null,
      }
    });
  }
}

function makeResponse(
  config: InternalAxiosRequestConfig,
  data: unknown,
  status = 200,
) {
  return {
    data: structuredClone(data),
    status,
    statusText: status < 400 ? "OK" : "Demo request failed",
    headers: new AxiosHeaders({
      "content-type": "application/json"
    }),
    config,
  };
}

function fail(
  config: InternalAxiosRequestConfig,
  status: number,
  message: string,
  code?: "stale_version",
): never {
  throw new AxiosError(
    message,
    AxiosError.ERR_BAD_REQUEST,
    config,
    undefined,
    makeResponse(config, {
      error: message,
      ...(code && {
        code,
      }),
    }, status),
  );
}

function readBody(config: InternalAxiosRequestConfig): Record<string, unknown> {
  const data: unknown = config.data;
  if (typeof data === "string") {
    try {
      const parsed: unknown = JSON.parse(data);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      fail(config, 400, "Invalid demo request data");
    }
  }

  if (data && typeof data === "object" && !Array.isArray(data)) {
    return data as Record<string, unknown>;
  }

  return {};
}

function addMissingCells() {
  const teamIds = new Set(teams.map((team) => {
    return team.id
  }));
  const taskIds = new Set(tasks.map((task) => {
    return task.id
  }));
  const existingCells = new Set(
    rawTeamTasks.map(({ team_id, task_id }) => {
      return `${team_id}:${task_id}`
    }),
  );

  for (const team of teams) {
    for (const task of tasks) {
      const cellKey = `${team.id}:${task.id}`;
      if (existingCells.has(cellKey)) {
        continue;
      }

      rawTeamTasks.push({
        team_id: team.id!,
        task_id: task.id!,
        score: task.default_score,
        stolen: 0,
        lost: 0,
        checks: 0,
        checks_passed: 0,
        status: -1,
        message: "",
      });
      existingCells.add(cellKey);
    }
  }
  rawTeamTasks = rawTeamTasks.filter(
    (teamTask) => {
      return teamIds.has(teamTask.team_id) && taskIds.has(teamTask.task_id)
    },
  );
}

function demoLogs(teamId: string, taskId: string): TeamTaskLogEntry[] {
  const entries: TeamTaskStateRaw[] = [];
  for (const entry of teamTaskHistory) {
    if (entry.team_id !== teamId || entry.task_id !== taskId) {
      continue;
    }

    entries.push(entry);
    if (entries.length > DEMO_ADMIN_LOG_LIMIT) {
      break;
    }
  }
  return entries.slice(0, DEMO_ADMIN_LOG_LIMIT).map((entry, index) => {
    const previous = entries[index + 1];
    const baseline = previous?.round === entry.round - 1 ? previous : undefined;
    return {
      ...entry,
      round_fp_delta: baseline && entry.score - baseline.score,
      round_flags_captured: entry.round_flags_captured ?? undefined,
      round_flags_lost: entry.round_flags_lost ?? undefined,
      round_checks: baseline && entry.checks - baseline.checks,
      round_checks_passed: baseline && entry.checks_passed - baseline.checks_passed,
      id: getDemoAdminLogId(entry),
      team_id: teamId,
      task_id: taskId,
      ts: Number(entry.timestamp.slice(0, entry.timestamp.indexOf("-"))),
      public_message: demoCheckerMessage(entry.status),
      private_message: "Demo: check completed",
      command: `python demo/checker.py check ${teams.find((team) => {
        return team.id === teamId
      })?.ip ?? "10.10.14.8"}`,
    }
  });
}

function getDemoAdminLogId(entry: TeamTaskStateRaw): string {
  const key = `${entry.team_id}:${entry.task_id}:${entry.timestamp}`;
  const existingId = demoAdminLogIds.get(key);
  if (existingId) {
    return existingId;
  }

  const id = randomUuid();
  demoAdminLogIds.set(key, id);
  return id;
}

type DemoResponse = ReturnType<typeof makeResponse>;

function handleClientRequest(
  config: InternalAxiosRequestConfig,
  requestPath: string,
): DemoResponse | undefined {
  if (requestPath === "/rules") {
    return makeResponse(config, getDemoRules());
  }

  if (requestPath === "/client/status") {
    return makeResponse(config, getRuntime());
  }

  if (requestPath === "/client/config") {
    return makeResponse(config, getDemoConfig());
  }

  if (requestPath === "/client/scoreboard") {
    return makeResponse(config, getDemoScoreboard());
  }

  if (requestPath === "/client/first-blood") {
    const pinned = [...demoFirstBlood.values()].sort((a, b) => {
      return a.ts - b.ts || a.id.localeCompare(b.id);
    }).map((event) => {
      return {
        id: event.id,
        kind: "flag_stolen",
        created_at: new Date(event.ts).toISOString(),
        attacker_id: event.attackerId,
        attacker_name: event.attackerName,
        attacker_delta: event.delta,
        victim_id: event.victimId,
        victim_name: event.victimName,
        task_id: event.taskId,
        task_name: event.taskName,
        flag_round: event.flagRound,
        capture_round: event.captureRound,
      };
    });
    return makeResponse(config, pinned);
  }

  if (requestPath === "/client/teams") {
    return makeResponse(config, getParticipantTeams());
  }

  if (requestPath === "/client/tasks") {
    return makeResponse(config, getParticipantTasks());
  }

  const checkerLogsMatch = requestPath.match(CLIENT_CHECKER_LOGS_PATH);
  if (checkerLogsMatch) {
    return makeResponse(config, demoCheckerLogs(checkerLogsMatch[1]!, checkerLogsMatch[2]!));
  }

  const teamHistoryMatch = requestPath.match(CLIENT_TEAM_HISTORY_PATH);
  if (!teamHistoryMatch) {
    return;
  }

  const teamId = teamHistoryMatch[1]!.toLowerCase();

  const params = config.params as
    | {
      task_id?: string;
      through_round?: number;
    }
    | undefined;
  const taskIdValue = params?.task_id;
  if (taskIdValue !== undefined && !UUID_PATTERN.test(taskIdValue)) {
    fail(config, 400, "Invalid team history task ID");
  }

  const taskId = taskIdValue?.toLowerCase();
  const throughRound = params?.through_round;
  if (
    throughRound !== undefined &&
    (
      !Number.isInteger(throughRound) ||
      throughRound <= 0 ||
      throughRound > 2_147_483_647
    )
  ) {
    fail(config, 400, "Invalid team history round");
  }

  const history: TeamTaskStateRaw[] = [];
  const latestPublishedRound = Math.min(throughRound ?? round, round);
  let includedRounds = 0;
  let previousRound: number | undefined;
  for (const entry of teamTaskHistory) {
    if (entry.round <= 0 || entry.round > latestPublishedRound) {
      continue;
    }

    const matchesTeam = entry.team_id === teamId;
    const matchesScope = matchesTeam &&
      (taskId === undefined || entry.task_id === taskId);
    if ((taskId !== undefined || throughRound !== undefined) && !matchesScope) {
      continue;
    }

    if (entry.round !== previousRound) {
      if (includedRounds >= TEAM_HISTORY_PAGE_SIZE) {
        break;
      }

      previousRound = entry.round;
      includedRounds += 1;
    }

    if (matchesScope) {
      history.push(withDemoCheckerMessage(entry));
    }
  }
  return makeResponse(config, history);
}

function handleAdminSessionRequest(
  config: InternalAxiosRequestConfig,
  requestPath: string,
  method: string,
  body: Record<string, unknown>,
): DemoResponse | undefined {
  if (requestPath === "/admin/login") {
    if (method !== "POST") {
      fail(config, 405, "Sign-in requires POST");
    }

    if (
      body.username !== DEMO_ADMIN_USERNAME ||
      body.password !== DEMO_ADMIN_PASSWORD
    ) {
      fail(config, 403, "Use demo as both the username and password");
    }

    rememberSession(true);
    if (!isLoggedIn) {
      fail(config, 403, "No active demo session");
    }

    return makeResponse(config, {
      status: "ok",
      username: DEMO_ADMIN_USERNAME,
      csrf_token: demoCsrfToken
    });
  }

  if (requestPath === "/admin/status") {
    if (method !== "GET") {
      fail(config, 405, "Session checks require GET");
    }

    if (!isLoggedIn) {
      fail(config, 403, "No active demo session");
    }

    return makeResponse(config, {
      username: DEMO_ADMIN_USERNAME,
      status: "ok",
      csrf_token: demoCsrfToken,
    });
  }

  if (requestPath === "/admin/logout") {
    if (method !== "POST") {
      fail(config, 405, "Sign-out requires POST");
    }

    rememberSession(false);
    return makeResponse(config, {
      status: "ok"
    });
  }
}

function requireAdminSession(
  config: InternalAxiosRequestConfig,
  requestPath: string,
): void {
  if (requestPath.startsWith("/admin/") && !isLoggedIn) {
    fail(config, 403, "No active demo session");
  }
}

function handleGameSettingsRequest(
  config: InternalAxiosRequestConfig,
  requestPath: string,
  method: string,
  body: Record<string, unknown>,
): DemoResponse | undefined {
  if (requestPath !== "/admin/game/config") {
    return;
  }

  if (method === "GET") {
    return makeResponse(config, {
      config: getDemoConfig(),
      runtime: getRuntime(),
      extra_checks: demoGameSettings.extra_checks,
      settings_version: `demo-settings-${demoSettingsRevision}`,
    });
  }

  if (method !== "PUT") {
    fail(config, 405, "Game settings require PUT");
  }

  const parsed = AdminGameSettingsUpdate.safeParse(body);
  if (!parsed.success) {
    fail(config, 400, "Invalid game settings");
  }

  const next = parsed.data;
  if (next.game_hardness <= 1 || (next.mode !== "classic" && next.extra_checks > 0)) {
    fail(config, 400, "Invalid game settings");
  }

  try {
    if (next.timezone === "Local") {
      fail(config, 400, "Invalid timezone");
    }

    new Intl.DateTimeFormat("en", {
      timeZone: next.timezone
    });
  } catch {
    fail(config, 400, "Invalid timezone");
  }

  if (next.generation !== generation || next.settings_version !== `demo-settings-${demoSettingsRevision}` ||
    phase === "finished") {
    fail(config, 409, "Game session has changed");
  }

  const changedRules =
    next.flag_lifetime !== demoGameSettings.flag_lifetime ||
    next.game_hardness !== demoGameSettings.game_hardness ||
    next.inflation !== demoGameSettings.inflation ||
    next.volga_attacks_mode !== demoGameSettings.volga_attacks_mode ||
    next.extra_checks !== demoGameSettings.extra_checks ||
    next.mode !== demoGameSettings.mode ||
    next.timezone !== demoGameSettings.timezone ||
    Date.parse(next.start_time) !== Date.parse(scheduledStart);
  if (phase !== "waiting" && changedRules) {
    fail(config, 409, "Only the round limit and duration can change after game start");
  }

  if (phase !== "waiting" && next.rounds !== null && next.rounds <= round) {
    fail(config, 409, "Round limit must exceed the current round");
  }

  demoGameSettings = {
    rounds: next.rounds,
    flag_lifetime: next.flag_lifetime,
    game_hardness: next.game_hardness,
    inflation: next.inflation,
    volga_attacks_mode: next.volga_attacks_mode,
    round_time: next.round_time,
    extra_checks: next.extra_checks,
    public_scoreboard_freeze_rounds: next.public_scoreboard_freeze_rounds,
    mode: next.mode,
    timezone: next.timezone,
  };
  demoSettingsRevision++;
  scheduledStart = new Date(next.start_time).toISOString();
  publishState();
  return makeResponse(config, {
    config: getDemoConfig(),
    runtime: getRuntime(),
    extra_checks: demoGameSettings.extra_checks,
    settings_version: `demo-settings-${demoSettingsRevision}`,
  });
}

function handleBulkStateRequest(
  config: InternalAxiosRequestConfig,
  requestPath: string,
  method: string,
  body: Record<string, unknown>,
): DemoResponse | undefined {
  const match = requestPath.match(ADMIN_BULK_PATH);
  if (!match) {
    return;
  }

  const activate = match[2] === "activate";
  if (method !== "POST") {
    fail(
      config,
      405,
      activate
        ? "Batch activation requires POST"
        : "Batch deactivation requires POST",
    );
  }

  const parsed = AdminBulkDeactivateRequest.safeParse(body);
  if (!parsed.success) {
    fail(config, 400, "Batch must contain 1–100 unique IDs");
  }

  const requestedIds = new Set(parsed.data.ids);
  if (requestedIds.size !== parsed.data.ids.length) {
    fail(config, 400, "Batch must contain 1–100 unique IDs");
  }

  const collection = match[1] === "teams" ? teams : tasks;
  const collectionIds = new Set(collection.flatMap((record) => {
    return record.id === null ? [] : [record.id]
  }));
  if (parsed.data.ids.some((id) => {
    return !collectionIds.has(id)
  })) {
    fail(config, 404, "Record not found");
  }

  let changed = 0;
  for (const record of collection) {
    if (
      record.active !== activate
      && record.id !== null
      && requestedIds.has(record.id)
    ) {
      record.active = activate;
      record.version = randomUuid();
      changed += 1;
    }
  }
  if (changed > 0) {
    addMissingCells();
    publishState();
  }

  return makeResponse(
    config,
    activate
      ? {
        activated: changed,
      }
      : {
        deactivated: changed,
      },
  );
}

function handleGameActionRequest(
  config: InternalAxiosRequestConfig,
  requestPath: string,
  method: string,
  body: Record<string, unknown>,
): DemoResponse | undefined {
  const gameAction = requestPath.match(GAME_ACTION_PATH)?.[1];
  if (!gameAction) {
    return;
  }

  if (method !== "POST") {
    fail(config, 405, "Game controls require POST");
  }

  if (
    (gameAction === "finish" || gameAction === "start_final") &&
    body.confirm !== true
  ) {
    fail(config, 400, "Game action confirmation is required");
  }

  if (body.generation !== undefined && body.generation !== generation) {
    fail(config, 409, "Game session has changed");
  }

  if (phase === "finished" && gameAction !== "finish") {
    fail(config, 409, "Game has already finished");
  }

  const startsGame =
    gameAction === "start" ||
    gameAction === "start_practice" ||
    gameAction === "start_final";
  if (startsGame) {
    if (phase !== "waiting") {
      fail(config, 409, "Game cannot be started in its current state");
    }

    const scheduledStartIsFuture =
      new Date(scheduledStart).getTime() > Date.now();
    if (gameAction === "start_practice" && !scheduledStartIsFuture) {
      fail(config, 409, "The scheduled start has arrived; rehearsal cannot start");
    }

    practice = gameAction !== "start_final" && scheduledStartIsFuture;
    generation += 1;
    phase = "running";
    currentRoundStart = Math.floor(Date.now() / 1000);
    currentRoundTime = demoGameSettings.round_time;
    roundStart = currentRoundStart - currentRoundTime;
    recordSnapshot();
  } else if (gameAction === "finish" && practice) {
    const originalStart = scheduledStart;
    prepareDemoGame();
    scheduledStart = originalStart;
  } else if (gameAction === "resume") {
    if (pausedAt !== null) {
      pausedSeconds += Date.now() / 1000 - pausedAt;
    }

    pausedAt = null;
    phase = "running";
  } else if (gameAction === "freeze" || gameAction === "unfreeze") {
    publicBoardFrozen = gameAction === "freeze";
    publicBoardManualUnfreeze = gameAction === "freeze";
  } else {
    pausedAt ??= Date.now() / 1000;
    phase = gameAction === "finish" ? "finished" : "paused";
  }

  publishState();
  return makeResponse(config, getRuntime());
}

function handleAdminEntityRequest(
  config: InternalAxiosRequestConfig,
  requestPath: string,
  method: string,
  body: Record<string, unknown>,
): DemoResponse | undefined {
  const entityMatch = requestPath.match(ADMIN_ENTITY_PATH);
  if (!entityMatch) {
    return;
  }

  const isTeamCollection = entityMatch[1] === "teams";
  const collection = isTeamCollection ? teams : tasks;
  const recordId = entityMatch[2]?.toLowerCase() ?? null;
  const existingRecord = collection.find((record) => {
    return record.id === recordId
  });

  if (method === "GET") {
    if (recordId === null) {
      return makeResponse(config, collection);
    }

    if (!existingRecord) {
      fail(config, 404, "Record not found");
    }

    return makeResponse(config, existingRecord);
  }

  if (method === "DELETE") {
    if (!existingRecord) {
      fail(config, 404, "Record not found");
    }

    if (existingRecord.active) {
      existingRecord.active = false;
      existingRecord.version = randomUuid();
    }

    addMissingCells();
    publishState();
    return makeResponse(config, {
      status: "ok"
    });
  }

  if (method !== "POST" && method !== "PUT") {
    fail(config, 405, "Action is not supported in demo mode");
  }

  if (method === "PUT") {
    if (typeof body.version !== "string" || !body.version || body.version.length > 128) {
      fail(config, 400, "A record version is required");
    }

    if (!existingRecord) {
      fail(config, 404, "Record not found");
    }

    if (existingRecord.version !== body.version) {
      fail(config, 409, "The record has changed", "stale_version");
    }
  }

  const nextId = existingRecord?.id ?? randomUuid();
  let savedRecord: Team | Task;

  if (isTeamCollection) {
    const savedTeam = versionRecord({
      ...(existingRecord ?? createDemoTeams()[0]),
      ...body,
      id: nextId,
    } as TeamDraft);
    if (method === "POST") {
      savedTeam.token = randomHex(8);
    }

    const validationError = validateTeam(savedTeam, method === "POST");
    if (validationError) {
      fail(config, 400, validationError);
    }

    const tokenAlreadyExists = teams.some(
      (team) => {
        return team.id !== nextId && team.token === savedTeam.token
      },
    );
    if (tokenAlreadyExists) {
      fail(config, 409, "Token is already used by another team");
    }

    savedTeam.name = savedTeam.name.trim();
    savedTeam.ip = savedTeam.ip.trim();
    teams = [...teams.filter((team) => {
      return team.id !== nextId
    }), savedTeam];
    savedRecord = savedTeam;
  } else {
    const savedTask = versionRecord({
      ...(existingRecord ?? createDemoTasks()[0]),
      ...body,
      id: nextId,
    } as TaskDraft);
    const validationError = validateTask(savedTask);
    if (validationError) {
      fail(config, 400, validationError);
    }

    tasks = [...tasks.filter((task) => {
      return task.id !== nextId
    }), savedTask];
    savedRecord = savedTask;
  }

  addMissingCells();
  recordSnapshot();
  publishState();
  return makeResponse(config, savedRecord, method === "POST" ? 201 : 200);
}

function demoCheckerOverview(config: InternalAxiosRequestConfig): DemoResponse {
  const parsed = GetAdminCheckerOverviewParams.safeParse(config.params);
  if (!parsed.success) {
    fail(config, 400, "Invalid service or round count");
  }

  const { service_id, rounds: limit } = parsed.data;
  const activeTeams = getParticipantTeams().map(({ id, name }) => ({
    team_id: id,
    name,
  }));
  const completed = Array.from({
    length: Math.min(round, limit),
  }, (_, offset) => round - offset);
  // Demo snapshots have no action journal. Do not present them as successful checks.
  const overview: AdminCheckerOverview = {
    service_id,
    current_round: getRuntime().round,
    rounds: completed,
    teams: activeTeams,
    cells: activeTeams.flatMap(({ team_id }) => completed.map((r) => ({
      team_id,
      round: r,
      state: "no_telemetry" as const,
      successful_put: false,
    }))),
    round_put_coverage: completed.map((r) => ({
      round: r,
      has_telemetry: false,
      successful_teams: 0,
      total_teams: activeTeams.length,
    })),
  };
  return makeResponse(config, overview);
}

function demoCheckerStats(config: InternalAxiosRequestConfig): DemoResponse {
  const parsed = GetAdminCheckerStatsParams.safeParse(config.params);
  if (!parsed.success) {
    fail(config, 400, "Expected a team ID and a round of -1 or greater");
  }

  const { team_id, round: requestedRound } = parsed.data;
  const active = teams.some((team) => {
    return team.active && team.id === team_id
  });
  const result: AdminCheckerStats = {
    team_id,
    round: requestedRound,
    tasks: [],
  };
  // The offline board has scoreboard snapshots, but no checker jobs or action logs.
  const count = (configured: number) => {
    return {
      maximum: requestedRound === 0 ? configured : 0,
      reported: 0,
      failed: 0,
      no_result: 0,
    };
  };
  if (active) {
    for (const task of tasks) {
      if (task.active && task.id !== null) {
        const checksEnabled = demoGameSettings.mode !== "blitz" || task.get_period >= 0;
        result.tasks.push({
          task_id: task.id,
          name: task.name,
          check: count(checksEnabled ? 1 + demoGameSettings.extra_checks : 0),
          put: count(task.puts),
          get: count(checksEnabled ? task.gets : 0),
        });
      }
    }
  }

  return makeResponse(config, result);
}

function handleAdminTeamTaskLogRequest(
  config: InternalAxiosRequestConfig,
  requestPath: string,
): DemoResponse | undefined {
  if (requestPath !== "/admin/teamtasks") {
    return;
  }

  const params = config.params as
    | {
      team_id?: string;
      task_id?: string
    }
    | undefined;
  return makeResponse(
    config,
    params?.team_id && params.task_id
      ? demoLogs(params.team_id.toLowerCase(), params.task_id.toLowerCase())
      : [],
  );
}

const demoAdapter: AxiosAdapter = async (config) => {
  // Resolve requests entirely in the browser; no backend connection is made.
  await new Promise<void>((resolve) => {
    return window.setTimeout(resolve, DEMO_REQUEST_DELAY_MS)
  },
  );
  if (config.signal?.aborted) {
    throw new AxiosError("Cancelled", AxiosError.ERR_CANCELED, config);
  }

  const requestBase = config.baseURL ?? window.location.origin;
  const requestUrl = new URL(config.url ?? "/", requestBase + "/");
  const requestPath = requestUrl.pathname.replace(/^\/api\/v1/, "").replace(/\/$/, "");
  const method = config.method?.toUpperCase() ?? "GET";
  const body = readBody(config);

  const clientResponse = handleClientRequest(config, requestPath);
  if (clientResponse) {
    return clientResponse;
  }

  const sessionResponse = handleAdminSessionRequest(
    config,
    requestPath,
    method,
    body,
  );
  if (sessionResponse) {
    return sessionResponse;
  }

  requireAdminSession(config, requestPath);

  if (requestPath === "/admin/events") {
    if (method !== "POST") {
      fail(config, 405, "Publishing an announcement requires POST");
    }

    const draft = prepareAnnouncement(
      typeof body.title === "string" ? body.title : "",
      typeof body.markdown === "string" ? body.markdown : "",
    );
    if (!draft.ok) {
      fail(config, 400, "Invalid announcement title or message");
    }

    const event = {
      id: randomUuid(),
      kind: "admin_message" as const,
      created_at: new Date().toISOString(),
      author: DEMO_ADMIN_USERNAME,
      ...draft.data,
    };
    useLiveScoreboardStore.getState().hydrateEvents([event]);
    return makeResponse(config, event, 201);
  }

  const settingsResponse = handleGameSettingsRequest(
    config,
    requestPath,
    method,
    body,
  );
  if (settingsResponse) {
    return settingsResponse;
  }

  const bulkResponse = handleBulkStateRequest(
    config,
    requestPath,
    method,
    body,
  );
  if (bulkResponse) {
    return bulkResponse;
  }

  const gameResponse = handleGameActionRequest(
    config,
    requestPath,
    method,
    body,
  );
  if (gameResponse) {
    return gameResponse;
  }

  const entityResponse = handleAdminEntityRequest(
    config,
    requestPath,
    method,
    body,
  );
  if (entityResponse) {
    return entityResponse;
  }

  if (requestPath === "/admin/checker-overview") {
    if (method !== "GET") {
      fail(config, 405, "Checker overview requires GET");
    }

    return demoCheckerOverview(config);
  }

  if (requestPath === "/admin/checker-stats") {
    if (method !== "GET") {
      fail(config, 405, "Checker statistics require GET");
    }

    return demoCheckerStats(config);
  }

  const logResponse = handleAdminTeamTaskLogRequest(config, requestPath);
  if (logResponse) {
    return logResponse;
  }

  fail(config, 404, "Request is not supported in demo mode");
};

export function installDemoData() {
  try {
    isLoggedIn = sessionStorage.getItem(DEMO_SESSION_STORAGE_KEY) === "on";
  } catch {
    isLoggedIn = false;
  }

  demoCsrfToken = isLoggedIn ? randomHex(32) : "";
  api.defaults.adapter = demoAdapter;
  http.defaults.adapter = demoAdapter;
  resetDemoData();
}
