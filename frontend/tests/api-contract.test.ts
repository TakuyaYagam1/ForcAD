import assert from "node:assert/strict";
import test from "node:test";
import { AdminTeam } from "../src/shared/api/generated/schemas/admin/adminTeam.zod.ts";
import { AdminTask } from "../src/shared/api/generated/schemas/admin/adminTask.zod.ts";
import { AdminTeamCreate } from "../src/shared/api/generated/schemas/admin/adminTeamCreate.zod.ts";
import { AdminTeamUpdate } from "../src/shared/api/generated/schemas/admin/adminTeamUpdate.zod.ts";
import { AdminTaskWrite } from "../src/shared/api/generated/schemas/admin/adminTaskWrite.zod.ts";
import { UpdateAdminTaskBody } from "../src/shared/api/generated/schemas/admin/updateAdminTaskBody.zod.ts";
import { AdminTeamTaskLogEntry } from "../src/shared/api/generated/schemas/admin/adminTeamTaskLogEntry.zod.ts";
import { GameConfig } from "../src/shared/api/generated/schemas/gameConfig.zod.ts";
import { ParticipantTask } from "../src/shared/api/generated/schemas/client/participantTask.zod.ts";
import { ParticipantTeamTaskHistory } from "../src/shared/api/generated/schemas/client/participantTeamTaskHistory.zod.ts";
import { RealtimeEvent } from "../src/shared/api/generated/schemas/realtimeEvent.zod.ts";
import { Scoreboard } from "../src/shared/api/generated/schemas/client/scoreboard.zod.ts";
import { parseRealtimeEvent } from "../src/shared/api/realtime.ts";

const teamId = "0199f7c0-0000-7000-8000-000000000003";
const taskId = "0199f7c0-0000-7000-8000-000000000008";
const historyId = "0199f7c0-0000-7000-8000-000000000108";

const runtime = {
  phase: "running",
  practice: false,
  reset_pending: false,
  generation: 4,
  scheduled_start: "2026-10-11T12:00:00Z",
  can_start: false,
  can_start_practice: false,
  round: 12,
  round_start: 1_791_719_200,
  paused_at: null,
  paused_seconds: 0,
  round_time: 120,
  round_waiting: false,
  results_pending: false,
  public_board_frozen: false,
  public_board_manual_unfreeze: false,
};

const config = {
  id: 1,
  flag_lifetime: 3,
  game_hardness: 2,
  inflation: false,
  volga_attacks_mode: false,
  round_time: 120,
  rounds: null,
  mode: "demo",
  timezone: "UTC",
  start_time: "2026-10-11T12:00:00Z",
  real_round: 12,
  game_running: true,
  public_scoreboard_freeze_rounds: 0,
};

const scoreboard = {
  state: {
    round_start: 1_791_719_200,
    round: 12,
    team_tasks: [
      {
        team_id: teamId,
        task_id: taskId,
        status: 101,
        stolen: 2,
        lost: 1,
        score: 900,
        checks: 10,
        checks_passed: 9,
        message: "",
      },
    ],
  },
  teams: [
    {
      id: teamId,
      name: "Northstar",
      ip: "10.10.14.8",
      kind: "player",
      highlighted: false,
      active: true,
      logo_path: "",
    },
  ],
  tasks: [{
    id: taskId,
    name: "Vault"
  }],
  config,
  runtime,
};

test("generated scoreboard schema accepts the complete public snapshot", () => {
  assert.deepEqual(Scoreboard.parse(scoreboard), scoreboard);
  assert.equal(GameConfig.parse(config).id, 1);
});

test("public scoreboard identifies the NPC test target by kind and IP", () => {
  const parsed = Scoreboard.parse({
    ...scoreboard,
    teams: [
      scoreboard.teams[0],
      {
        ...scoreboard.teams[0],
        id: "0199f7c0-0000-7000-8000-000000000019",
        ip: "10.183.119.2",
        kind: "npc",
      },
    ],
  });
  assert.equal(parsed.teams[1].kind, "npc");
  assert.equal(parsed.teams[1].ip, "10.183.119.2");
});

test("generated entity schemas reject legacy numeric IDs and retain UUID log IDs", () => {
  const adminTeam = {
    version: "team-version-1",
    id: teamId,
    name: "Northstar",
    ip: "10.10.14.8",
    kind: "player",
    token: "0123456789abcdef",
    highlighted: false,
    active: true,
    logo_path: "",
  };
  const adminTask = {
    id: taskId,
    version: "task-version-1",
    name: "Vault",
    checker: "check.py",
    gets: 1,
    puts: 1,
    places: 1,
    checker_timeout: 20,
    checker_type: "hackerdom",
    env_path: "",
    default_score: 2500,
    get_period: 10,
    active: true,
  };
  const historyEntry = {
    team_id: teamId,
    task_id: taskId,
    round: 12,
    status: 101,
    stolen: 2,
    lost: 1,
    round_fp_gained: 12.5,
    round_flags_captured: 2,
    round_flags_lost: 1,
    round_opponent_fp: null,
    score: 900,
    checks: 10,
    checks_passed: 9,
    timestamp: "1700000000-3",
    message: null,
  };
  const adminLogEntry = {
    id: historyId,
    round: 12,
    team_id: teamId,
    task_id: taskId,
    status: 101,
    score: 900,
    stolen: 2,
    lost: 1,
    checks: 10,
    checks_passed: 9,
    ts: 1_700_000_000_000,
    public_message: "OK",
    private_message: null,
    command: null,
  };

  assert.equal(AdminTeam.parse(adminTeam).version, "team-version-1");
  assert.equal(AdminTask.parse(adminTask).version, "task-version-1");
  assert.equal(ParticipantTask.parse({
    id: taskId,
    name: "Vault"
  }).id, taskId);
  assert.equal("id" in ParticipantTeamTaskHistory.parse(historyEntry), false);
  assert.equal(AdminTeamTaskLogEntry.parse(adminLogEntry).id, historyId);
  assert.equal(AdminTeamTaskLogEntry.parse(adminLogEntry).ts, 1_700_000_000_000);

  assert.throws(() => {
    return AdminTeam.parse({
      ...adminTeam,
      version: undefined
    });
  });
  assert.throws(() => {
    return AdminTask.parse({
      ...adminTask,
      version: undefined
    });
  });
  assert.throws(() => {
    return AdminTeam.parse({
      ...adminTeam,
      id: 3
    })
  });
  assert.throws(() => {
    return AdminTeam.parse({
      ...adminTeam,
      id: "not-a-uuid"
    })
  });
  assert.throws(() => {
    return ParticipantTask.parse({
      id: 8,
      name: "Vault"
    })
  });
  assert.throws(() => {
    return Scoreboard.parse({
      ...scoreboard,
      teams: [{
        ...scoreboard.teams[0],
        id: 3
      }],
    })
  },
  );
  assert.throws(() => {
    return Scoreboard.parse({
      ...scoreboard,
      state: {
        ...scoreboard.state,
        team_tasks: [{
          ...scoreboard.state.team_tasks[0],
          team_id: 3
        }],
      },
    })
  },
  );
  assert.throws(() => {
    return ParticipantTeamTaskHistory.parse({
      ...historyEntry,
      team_id: 3
    })
  });
  assert.throws(() => {
    return ParticipantTeamTaskHistory.parse({
      ...historyEntry,
      task_id: "8"
    })
  });
  assert.throws(() => {
    return AdminTeamTaskLogEntry.parse({
      ...adminLogEntry,
      id: 108
    })
  });
});

test("admin replacement bodies require versions while create bodies do not", () => {
  const teamBody = {
    name: "Northstar",
    ip: "10.10.14.8",
    token: "0123456789abcdef",
    kind: "player",
    highlighted: false,
    active: true,
    logo_path: "",
  };
  const taskBody = {
    name: "Vault",
    checker: "check.py",
    gets: 1,
    puts: 1,
    places: 1,
    checker_timeout: 20,
    checker_type: "hackerdom",
    env_path: "",
    default_score: 2500,
    get_period: 10,
    active: true,
  };

  assert.doesNotThrow(() => AdminTeamCreate.parse(teamBody));
  assert.doesNotThrow(() => AdminTaskWrite.parse(taskBody));
  assert.throws(() => AdminTeamUpdate.parse(teamBody));
  assert.throws(() => UpdateAdminTaskBody.parse(taskBody));
  assert.doesNotThrow(() => AdminTeamUpdate.parse({
    ...teamBody,
    version: "team-version-1",
  }));
  assert.doesNotThrow(() => UpdateAdminTaskBody.parse({
    ...taskBody,
    version: "task-version-1",
  }));
});


test("generated event schema accepts all public stream event envelopes", () => {
  const timestamp = "2026-10-11T12:00:00Z";
  const events = [
    {
      type: "init_scoreboard",
      payload: {
        data: scoreboard
      },
      timestamp,
    },
    {
      type: "update_scoreboard",
      payload: {
        data: scoreboard.state
      },
      timestamp,
    },
    {
      type: "flag_stolen",
      payload: {
        data: {
          attacker_id: teamId,
          victim_id: "0199f7c0-0000-7000-8000-000000000007",
          task_id: taskId,
          flag_round: 7,
          capture_round: 9,
          attacker_delta: 125.5,
          generation: 4,
          event_id: `flag_stolen:${taskId}:${teamId}`,
          created_at: timestamp,
        },
      },
      timestamp,
    },
    {
      type: "admin_message",
      payload: {
        data: {
          id: `admin_message:${taskId}`,
          kind: "admin_message",
          created_at: timestamp,
          title: "Round update",
          markdown: "The round starts soon.",
          author: "admin",
        },
      },
      timestamp,
    },
    {
      type: "live_scoreboard",
      payload: {
        data: {
          generation: 4,
          round: 13,
          revision: 1,
          team_tasks: [{
            team_id: teamId,
            task_id: taskId,
            score: 320.5,
            checks: 6,
            checks_passed: 3,
            stolen: 2,
            lost: 1,
            status: 102,
          }],
        },
      },
      timestamp,
    },
  ];

  for (const event of events) {
    assert.deepEqual(RealtimeEvent.parse(event), event);
    assert.deepEqual(parseRealtimeEvent(JSON.stringify(event)), event);
  }
});
test("live scoreboard events expose only the public current-round matrix", () => {
  const event = {
    type: "live_scoreboard",
    payload: {
      data: {
        generation: 4,
        round: 13,
        revision: 1,
        team_tasks: [{
          team_id: teamId,
          task_id: taskId,
          score: 320.5,
          checks: 6,
          checks_passed: 3,
          stolen: 2,
          lost: 1,
          status: 102,
        }],
      },
    },
    timestamp: "2026-10-11T12:00:00Z",
  };
  assert.deepEqual(parseRealtimeEvent(JSON.stringify(event)), event);

  const withMessage = {
    ...event,
    payload: {
      data: {
        ...event.payload.data,
        team_tasks: event.payload.data.team_tasks.map((cell) => {
          return {
            ...cell,
            message: "checker-private text",
          }
        }),
      },
    },
  };
  assert.deepEqual(parseRealtimeEvent(JSON.stringify(withMessage)), event);
});

test("flag event parsing drops checker-private fields and rejects unknown events", () => {
  const parsed = parseRealtimeEvent(
    JSON.stringify({
      type: "flag_stolen",
      payload: {
        data: {
          attacker_id: teamId,
          victim_id: "0199f7c0-0000-7000-8000-000000000007",
          task_id: taskId,
          flag_round: 7,
          capture_round: 9,
          attacker_delta: 125.5,
          generation: 4,
          event_id: `flag_stolen:${taskId}:${teamId}`,
          created_at: "2026-10-11T12:00:00Z",
          flag: "private-value",
          private_message: "checker output",
        },
      },
      timestamp: "2026-10-11T12:00:00Z",
    }),
  );

  assert.deepEqual(parsed, {
    type: "flag_stolen",
    payload: {
      data: {
        attacker_id: teamId,
        victim_id: "0199f7c0-0000-7000-8000-000000000007",
        task_id: taskId,
        attacker_delta: 125.5,
        generation: 4,
        event_id: `flag_stolen:${taskId}:${teamId}`,
        created_at: "2026-10-11T12:00:00Z",
        flag_round: 7,
        capture_round: 9,
      },
    },
    timestamp: "2026-10-11T12:00:00Z",
  });
  assert.equal(parseRealtimeEvent("not json"), null);
  assert.equal(
    parseRealtimeEvent(
      JSON.stringify({
        type: "flag_stolen",
        payload: {
          data: {
            attacker_id: 3,
            victim_id: "0199f7c0-0000-7000-8000-000000000007",
            task_id: taskId,
            attacker_delta: 125,
            flag_round: 7,
            capture_round: 9,
            event_id: `flag_stolen:${taskId}:${teamId}`,
            created_at: "2026-10-11T12:00:00Z",
            generation: 4,
          },
        },
        timestamp: "2026-10-11T12:00:00Z",
      }),
    ),
    null,
  );
  assert.equal(
    parseRealtimeEvent(
      JSON.stringify({
        type: "admin_secret",
        payload: {},
        timestamp: "now"
      }),
    ),
    null,
  );
});

test("live capture notifications require both flag and acceptance rounds", () => {
  const missingCaptureRound = {
    type: "flag_stolen",
    payload: {
      data: {
        attacker_id: teamId,
        victim_id: "0199f7c0-0000-7000-8000-000000000007",
        task_id: taskId,
        flag_round: 7,
        attacker_delta: 125.5,
        generation: 4,
        event_id: `flag_stolen:${taskId}:${teamId}`,
        created_at: "2026-10-11T12:00:00Z",
      },
    },
    timestamp: "2026-10-11T12:00:00Z",
  };
  assert.equal(parseRealtimeEvent(JSON.stringify(missingCaptureRound)), null);
  const missingFlagRound = {
    ...missingCaptureRound,
    payload: {
      data: {
        ...missingCaptureRound.payload.data,
        flag_round: undefined,
        capture_round: 9,
      },
    },
  };
  assert.equal(parseRealtimeEvent(JSON.stringify(missingFlagRound)), null);
});
