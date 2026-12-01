import assert from "node:assert/strict";
import test from "node:test";
import { groupHistoryByRound } from "../src/entities/team-scoreboard/model/history.ts";
import {
  normalizeTeamTaskHistory,
  type TeamTaskStateRaw,
} from "../src/entities/team-scoreboard/model/normalizeHistory.ts";
import { STATUS_OK } from "../src/shared/config/statuses.ts";

const teamId = "0199f7c0-0000-7000-8000-000000000004";
const taskId = "0199f7c0-0000-7000-8000-000000000007";

function historyEntry(
  overrides: Partial<TeamTaskStateRaw> = {},
): TeamTaskStateRaw {
  return {
    team_id: teamId,
    task_id: taskId,
    round: 12,
    status: STATUS_OK,
    stolen: 1,
    lost: 0,
    score: 250,
    checks: 4,
    checks_passed: 3,
    timestamp: "1700000000-3",
    message: null,
    ...overrides,
  };
}

test("history is normalized, ordered newest first, and labels successful checks", () => {
  const history = normalizeTeamTaskHistory([
    historyEntry({
      timestamp: "1700000000-1"
    }),
    historyEntry({
      timestamp: "1700000001-0",
      status: 500,
      message: "failed"
    }),
    historyEntry({
      timestamp: "1700000000-4",
      checks_passed: 8
    }),
  ]);

  assert.deepEqual(
    history.map(({ timestampSecs, timestampNum }) => {
      return [timestampSecs, timestampNum]
    }),
    [
      [1700000001, 0],
      [1700000000, 4],
      [1700000000, 1],
    ],
  );
  assert.equal(history[1]?.checksPassed, 4);
  assert.equal(history[1]?.sla, 100);
  assert.equal(history[1]?.message, "OK");
  assert.equal(history[1]?.id, `${teamId}:${taskId}:1700000000-4`);
  assert.equal(history[1]?.teamId, teamId);
  assert.equal(history[1]?.taskId, taskId);
  assert.equal(new Set(history.map(({ id }) => {
    return id
  })).size, 3);
});
test("zero-observation history keeps the service score and does not invent rounds", () => {
  const [unobserved] = normalizeTeamTaskHistory([
    historyEntry({
      score: 2500,
      checks: 0,
      checks_passed: 0
    }),
  ]);

  assert.equal(unobserved?.checks, 0);
  assert.equal(unobserved?.checksPassed, 0);
  assert.equal(unobserved?.sla, 100);

  const [round] = groupHistoryByRound(unobserved ? [unobserved] : [], [taskId]);
  assert.equal(round?.score, 2500);
  assert.deepEqual(groupHistoryByRound([], [taskId]), []);
});
