import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptsPublishedSnapshot,
  getActiveTeamTasks,
  mapRawTeamTask,
  recalculateTeamScores,
} from "../src/entities/scoreboard/model/transforms.ts";
import type {
  RawTeamTask,
  ScoreboardTeam,
} from "../src/entities/scoreboard/model/store.ts";
import type { TeamTask } from "../src/entities/team-task/model/types.ts";
import { STATUS_OK } from "../src/shared/config/statuses.ts";

const teamOneId = "0199f7c0-0000-7000-8000-000000000001";
const teamTwoId = "0199f7c0-0000-7000-8000-000000000002";
const teamThreeId = "0199f7c0-0000-7000-8000-000000000003";
const taskId = "0199f7c0-0000-7000-8000-000000000010";

function team(id: string): ScoreboardTeam {
  return {
    id,
    name: `Team ${id}`,
    ip: `10.0.0.${id}`,
    highlighted: false,
    active: true,
    logo_path: "",
  };
}

function rawTeamTask(overrides: Partial<RawTeamTask> = {}): RawTeamTask {
  return {
    team_id: teamOneId,
    task_id: taskId,
    status: STATUS_OK,
    stolen: 0,
    lost: 0,
    score: 100,
    checks: 4,
    checks_passed: 4,
    message: null,
    ...overrides,
  };
}

function teamTask(teamId: string, score: number, sla: number): TeamTask {
  return {
    teamId,
    taskId,
    status: STATUS_OK,
    stolen: 0,
    lost: 0,
    checks: 1,
    checksPassed: 1,
    sla,
    score,
    message: "OK",
  };
}

test("scoreboard mapping clamps checks and filters inactive entities", () => {
  const mapped = mapRawTeamTask(
    rawTeamTask({
      checks: 4,
      checks_passed: 7,
      message: null
    }),
  );
  assert.equal(mapped.teamId, teamOneId);
  assert.equal(mapped.taskId, taskId);
  assert.equal(mapped.checksPassed, 4);
  assert.equal(mapped.sla, 100);
  assert.equal(mapped.message, "OK");

  const active = getActiveTeamTasks(
    [
      rawTeamTask(),
      rawTeamTask({
        team_id: "0199f7c0-0000-7000-8000-000000000009"
      }),
      rawTeamTask({
        task_id: "0199f7c0-0000-7000-8000-000000000099"
      }),
    ],
    [team(teamOneId)],
    [{
      id: taskId,
      name: "Service"
    }],
  );
  assert.deepEqual(active.map(({ teamId, taskId: activeTaskId }) => {
    return [teamId, activeTaskId]
  }), [
    [teamOneId, taskId],
  ]);
});

test("zero-observation cells retain full score without changing cell state", () => {
  const unobserved = mapRawTeamTask(rawTeamTask({
    status: -1,
    score: 2500,
    checks: 0,
    checks_passed: 0
  }));
  assert.deepEqual(
    [unobserved.status, unobserved.score, unobserved.checks, unobserved.checksPassed, unobserved.sla],
    [-1, 2500, 0, 0, 100],
  );

  const malformed = mapRawTeamTask(rawTeamTask({
    checks: Number.NaN,
    checks_passed: 0
  }));
  assert.equal(malformed.sla, null);

  const active = getActiveTeamTasks(
    [
      rawTeamTask({
        status: -1,
        score: 2500,
        checks: 0,
        checks_passed: 0
      }),
      rawTeamTask({
        team_id: teamTwoId,
        score: 2500,
        checks: 1,
        checks_passed: 0
      }),
    ],
    [team(teamOneId), team(teamTwoId), team(teamThreeId)],
    [{
      id: taskId,
      name: "Service",
    }],
  );
  assert.deepEqual(active.map(({ teamId }) => {
    return teamId
  }), [teamOneId, teamTwoId]);

  const ranked = recalculateTeamScores(
    [team(teamThreeId), team(teamTwoId), team(teamOneId)],
    active,
  );
  assert.deepEqual(ranked.map(({ id, score }) => {
    return [id, score]
  }), [
    [teamOneId, 2500],
    [teamTwoId, 0],
    [teamThreeId, 0],
  ]);
});

test("the first UP after ten DOWN results does not erase the team's outage", () => {
  const recovering = mapRawTeamTask(rawTeamTask({
    status: STATUS_OK,
    checks: 11,
    checks_passed: 1,
    score: 2_500,
  }));
  const [standing] = recalculateTeamScores([team(teamOneId)], [recovering]);

  assert.equal(recovering.status, STATUS_OK);
  assert.equal(recovering.sla?.toFixed(2), "9.09");
  assert.equal(standing?.score?.toFixed(2), "227.27");
});

test("team scores use SLA weighting and break ties by team ID", () => {
  const ranked = recalculateTeamScores(
    [team(teamThreeId), team(teamTwoId), team(teamOneId)],
    [
      teamTask(teamOneId, 200, 50),
      teamTask(teamTwoId, 100, 100),
      teamTask(teamThreeId, 150, 100),
    ],
  );

  assert.deepEqual(
    ranked.map(({ id, score }) => {
      return {
        id,
        score
      }
    }),
    [
      {
        id: teamThreeId,
        score: 150
      },
      {
        id: teamOneId,
        score: 100
      },
      {
        id: teamTwoId,
        score: 100
      },
    ],
  );
});

test("NPC stays outside the ranked teams even when its service has a score", () => {
  const npc = {
    ...team(teamThreeId),
    kind: "npc",
  };
  const ranked = recalculateTeamScores(
    [team(teamOneId), npc, team(teamTwoId)],
    [
      teamTask(teamOneId, 100, 100),
      teamTask(teamThreeId, 1000, 100),
      teamTask(teamTwoId, 200, 100),
    ],
  );

  assert.deepEqual(
    ranked.map(({ id }) => {
      return id;
    }),
    [teamTwoId, teamOneId],
  );
});

test("published snapshots reject older rounds and empty results in one generation", () => {
  const current = {
    generation: 7,
    publishedGeneration: 7,
    round: 127,
  };

  assert.equal(
    acceptsPublishedSnapshot(current, {
      generation: 7,
      round: 126,
    }),
    false,
  );
  assert.equal(
    acceptsPublishedSnapshot(current, {
      generation: 7,
      round: null,
    }),
    false,
  );
});

test("published snapshots accept a new generation rollback and same-round refresh", () => {
  assert.equal(
    acceptsPublishedSnapshot({
      generation: 8,
      publishedGeneration: 7,
      round: 127,
    }, {
      generation: 8,
      round: 2,
    }),
    true,
  );
  assert.equal(
    acceptsPublishedSnapshot({
      generation: 7,
      publishedGeneration: 7,
      round: 127,
    }, {
      generation: 7,
      round: 127,
    }),
    true,
  );
  assert.equal(
    acceptsPublishedSnapshot({
      generation: 8,
      publishedGeneration: 7,
      round: 127,
    }, {
      generation: 7,
      round: 128,
    }),
    false,
  );
});
