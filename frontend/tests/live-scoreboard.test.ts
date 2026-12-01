import assert from "node:assert/strict";
import test from "node:test";
import type { ScoreboardTeam } from "../src/entities/scoreboard/model/store.ts";
import type { TeamTask } from "../src/entities/team-task/model/types.ts";
import {
  applyLiveScoreboardFrame,
  useCurrentScoreboardStore,
  type CurrentScoreboardContext,
  type LiveScoreboardFrame,
} from "../src/entities/live-scoreboard/model/current.ts";

const firstTeamId = "0199f7c0-0000-7000-8000-000000000001";
const secondTeamId = "0199f7c0-0000-7000-8000-000000000002";
const taskId = "0199f7c0-0000-7000-8000-000000000010";

type Phase = "waiting" | "running" | "paused" | "finished";

function player(id: string, name: string): ScoreboardTeam {
  return {
    id,
    name,
    ip: "192.0.2.1",
    kind: "player",
    highlighted: false,
    active: true,
    logo_path: "",
  };
}


function liveFrame(revision = 1): LiveScoreboardFrame {
  return {
    generation: 4,
    round: 13,
    revision,
    team_tasks: [
      {
        team_id: firstTeamId,
        task_id: taskId,
        score: 600,
        checks: 2,
        checks_passed: 1,
        stolen: 2,
        lost: 1,
        status: 104,
      },
      {
        team_id: secondTeamId,
        task_id: taskId,
        score: 2_000,
        checks: 4,
        checks_passed: 4,
        stolen: 5,
        lost: 1,
        status: 103,
      },
    ],
  };
}

function snapshotCell(teamId: string, score: number, message: string): TeamTask {
  return {
    teamId,
    taskId,
    status: 101,
    score,
    checks: 8,
    checksPassed: 8,
    sla: 100,
    stolen: 0,
    lost: 0,
    message,
  };
}

function setBaseline(
  generation = 4,
  round = 12,
  runtimeRound = 13,
  phase: Phase = "running",
) {
  const teams = [
    {
      ...player(firstTeamId, "First Team"),
      score: 1_000,
    },
    {
      ...player(secondTeamId, "Second Team"),
      score: 700,
    },
  ];
  const tasks = [{
    id: taskId,
    name: "Vault",
  }];
  const teamTasks = [
    snapshotCell(firstTeamId, 1_000, "First snapshot"),
    snapshotCell(secondTeamId, 700, "Second snapshot"),
  ];
  const context: CurrentScoreboardContext = {
    phase,
    generation,
    resetPending: false,
    round,
    runtimeRound,
    teams,
    tasks,
    teamTasks,
  };
  useCurrentScoreboardStore.getState().setContext(context);
  useCurrentScoreboardStore.getState().noteSnapshotGeneration(generation);
  return {
    teams,
    teamTasks,
    context,
  };
}

function resetStores() {
  useCurrentScoreboardStore.getState().reset();
}

test("live frames update public metrics and ranks without mutating the published snapshot", () => {
  resetStores();
  const { teams, teamTasks } = setBaseline();

  useCurrentScoreboardStore.getState().receiveFrame(liveFrame());
  const frame = useCurrentScoreboardStore.getState().frame;
  assert.equal(frame?.revision, 1);
  const view = applyLiveScoreboardFrame(teams, teamTasks, frame);

  assert.deepEqual(view.teams.map(({ id, score }) => {
    return [id, score]
  }), [
    [secondTeamId, 2_000],
    [firstTeamId, 300],
  ]);
  assert.deepEqual(view.teamTasks.map((cell) => {
    return [cell.teamId, cell.status, cell.score, cell.sla, cell.stolen, cell.lost]
  }), [
    [firstTeamId, 104, 600, 50, 2, 1],
    [secondTeamId, 103, 2_000, 100, 5, 1],
  ]);
  assert.deepEqual(teams.map(({ id, score }) => {
    return [id, score]
  }), [
    [firstTeamId, 1_000],
    [secondTeamId, 700],
  ]);
  assert.deepEqual(teamTasks.map(({ score, message }) => {
    return [score, message]
  }), [
    [1_000, "First snapshot"],
    [700, "Second snapshot"],
  ]);
  resetStores();
});
test("zero-observation live cells keep full score without inventing status or checks", () => {
  resetStores();
  const { teams, teamTasks } = setBaseline();
  const frame: LiveScoreboardFrame = {
    ...liveFrame(),
    team_tasks: [
      {
        team_id: firstTeamId,
        task_id: taskId,
        score: 2500,
        checks: 0,
        checks_passed: 0,
        stolen: 0,
        lost: 0,
        status: -1,
      },
      {
        team_id: secondTeamId,
        task_id: taskId,
        score: 2500,
        checks: 1,
        checks_passed: 0,
        stolen: 0,
        lost: 0,
        status: 104,
      },
    ],
  };

  useCurrentScoreboardStore.getState().receiveFrame(frame);
  const view = applyLiveScoreboardFrame(
    teams,
    teamTasks,
    useCurrentScoreboardStore.getState().frame,
  );

  assert.deepEqual(view.teams.map(({ id, score }) => {
    return [id, score]
  }), [
    [firstTeamId, 2500],
    [secondTeamId, 0],
  ]);
  assert.deepEqual(view.teamTasks.map((cell) => {
    return [cell.status, cell.checks, cell.checksPassed, cell.sla, cell.score]
  }), [
    [-1, 0, 0, 100, 2500],
    [104, 1, 0, 0, 2500],
  ]);
  assert.deepEqual(teamTasks.map(({ checks, checksPassed }) => {
    return [checks, checksPassed]
  }), [
    [8, 8],
    [8, 8],
  ]);
  resetStores();
});

test("unrelated scoreboard updates do not notify current-table subscribers", () => {
  resetStores();
  const { context } = setBaseline();
  const store = useCurrentScoreboardStore;
  store.getState().receiveFrame(liveFrame());
  let updates = 0;
  const unsubscribe = store.subscribe(() => {
    updates += 1;
  });

  try {
    store.getState().setContext({
      ...context
    });
    assert.equal(updates, 0);
    store.getState().setContext({
      ...context,
      round: 13,
    });
    assert.equal(store.getState().frame, null);
    assert.ok(updates > 0);
  } finally {
    unsubscribe();
    resetStores();
  }
});

test("a frame received before its generation baseline stays hidden until inventories and runtime match", () => {
  resetStores();
  useCurrentScoreboardStore.getState().receiveFrame({
    ...liveFrame(),
    generation: 5,
    round: 1,
  });
  assert.equal(useCurrentScoreboardStore.getState().frame, null);

  setBaseline(4, 12, 13);
  assert.equal(useCurrentScoreboardStore.getState().frame, null);

  setBaseline(5, 0, 1);
  assert.equal(useCurrentScoreboardStore.getState().frame?.generation, 5);
  resetStores();
});

test("reordered frames are ignored and a reconnect replay keeps the accepted revision", () => {
  resetStores();
  setBaseline();
  const store = useCurrentScoreboardStore.getState();
  const newest = liveFrame(3);
  store.receiveFrame(newest);
  store.receiveFrame({
    ...liveFrame(2),
    team_tasks: liveFrame(2).team_tasks.map((cell) => {
      return {
        ...cell,
        score: 1,
      }
    }),
  });
  assert.equal(useCurrentScoreboardStore.getState().frame?.revision, 3);
  store.receiveFrame(newest);
  assert.equal(useCurrentScoreboardStore.getState().frame?.revision, 3);
  assert.equal(useCurrentScoreboardStore.getState().frame?.team_tasks[1]?.score, 2_000);

  store.receiveFrame({
    ...liveFrame(4),
    team_tasks: liveFrame(4).team_tasks.slice(0, 1),
  });
  assert.equal(useCurrentScoreboardStore.getState().frame?.revision, 3);
  assert.equal(useCurrentScoreboardStore.getState().frame?.team_tasks[1]?.score, 2_000);
  resetStores();
});

test("paused and finished frames remain visible until a published round supersedes them", () => {
  resetStores();
  const { context } = setBaseline();
  useCurrentScoreboardStore.getState().receiveFrame(liveFrame());
  useCurrentScoreboardStore.getState().setContext({
    ...context,
    phase: "paused",
  });
  assert.equal(useCurrentScoreboardStore.getState().frame?.round, 13);
  useCurrentScoreboardStore.getState().setContext({
    ...context,
    phase: "finished",
  });
  useCurrentScoreboardStore.getState().receiveFrame(liveFrame(2));
  assert.equal(useCurrentScoreboardStore.getState().frame?.revision, 2);

  useCurrentScoreboardStore.getState().setContext({
    ...context,
    round: 13,
    teamTasks: [
      snapshotCell(firstTeamId, 900, "Published result"),
      snapshotCell(secondTeamId, 800, "Published result"),
    ],
  });

  assert.equal(useCurrentScoreboardStore.getState().frame, null);
  assert.equal(useCurrentScoreboardStore.getState().context?.teamTasks?.[0]?.score, 900);
  resetStores();
});
