import { useEffect, useMemo, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useFirstBlood } from "@/entities/live-scoreboard/api";
import {
  applyLiveScoreboardFrame,
  selectVisibleLiveScoreboardFrame,
  useCurrentScoreboardStore,
} from "@/entities/live-scoreboard/model/current";
import type { CircleFlagTransfer } from "@/entities/live-scoreboard/model/events";
import { useLiveScoreboardStore } from "@/entities/live-scoreboard/model/store";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { DEMO_MODE } from "@/app/demo/mode";
import { brand } from "@/app/config/brand";
import { ScreenArt } from "./ScreenArt";
import type { ScreenFrameSource } from "../model/screenFrame";
import "./live-circle.css";

export function LiveCirclePage() {
  const [params, setParams] = useSearchParams();
  const teams = useScoreboardStore((state) => state.teams);
  const tasks = useScoreboardStore((state) => state.tasks);
  const teamTasks = useScoreboardStore((state) => state.teamTasks);
  const publicBoardFrozen = useScoreboardStore((state) => state.publicBoardFrozen);
  const liveFrame = useCurrentScoreboardStore((state) => {
    return publicBoardFrozen ? null : selectVisibleLiveScoreboardFrame(state);
  });
  const liveSnapshot = useMemo(() => {
    if (!teams || !teamTasks || !liveFrame) {
      return null;
    }

    return applyLiveScoreboardFrame(teams, teamTasks, liveFrame);
  }, [liveFrame, teamTasks, teams]);
  const round = useScoreboardStore((state) => state.runtimeRound ?? state.round);
  const roundLimit = useScoreboardStore((state) => state.roundLimit);
  const roundStart = useScoreboardStore((state) => state.currentRoundStart);
  const roundTime = useScoreboardStore((state) => state.roundTime);
  const phase = useScoreboardStore((state) => state.phase);
  const pausedAt = useScoreboardStore((state) => state.pausedAt);
  const pausedSeconds = useScoreboardStore((state) => state.pausedSeconds);
  const generation = useScoreboardStore((state) => state.generation);
  const circleTransfers = useLiveScoreboardStore((state) => state.circleTransfers);
  const publicScoreboardFreezeRounds = useScoreboardStore((state) => state.publicScoreboardFreezeRounds);
  const { t } = useTranslation("shell");
  const firstBlood = useFirstBlood();
  const [demoCaptures, setDemoCaptures] = useState<CircleFlagTransfer[]>([]);

  useEffect(() => {
    if (!DEMO_MODE) {
      return;
    }

    let sequence = 0;
    const publishDemoCapture = () => {
      const current = useScoreboardStore.getState();
      const players = (current.teams ?? []).filter((team) => {
        return team.kind !== "npc" && team.active !== false;
      });
      const taskList = current.tasks ?? [];
      if (players.length < 2 || taskList.length === 0) {
        return;
      }

      const attackerIndex = Math.floor(Math.random() * players.length);
      let victimIndex = Math.floor(Math.random() * players.length);
      while (victimIndex === attackerIndex) {
        victimIndex = Math.floor(Math.random() * players.length);
      }

      const attacker = players[attackerIndex];
      const victim = players[victimIndex];
      const task = taskList[Math.floor(Math.random() * taskList.length)];
      const timestamp = Date.now();
      const nextCapture: CircleFlagTransfer = {
        id: `demo-live-capture:${timestamp}:${sequence}`,
        ts: timestamp,
        kind: "circle_flag_transfer",
        attackerId: attacker.id,
        victimId: victim.id,
        taskId: task.id,
      };
      setDemoCaptures((current) => [...current, nextCapture].slice(-64));
      sequence += 1;
    };

    publishDemoCapture();
    const timer = window.setInterval(publishDemoCapture, 900);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  const liveEvents = useMemo(() => {
    return demoCaptures.length ? [...circleTransfers, ...demoCaptures] : circleTransfers;
  }, [circleTransfers, demoCaptures]);
  const visibleTeams = liveSnapshot?.teams ?? teams;
  const visibleTeamTasks = liveSnapshot?.teamTasks ?? teamTasks;
  const visibleRound = liveFrame?.round ?? round;
  const selectedTeamId = params.get("team");
  const selectedTeam = visibleTeams?.find((team) => team.id === selectedTeamId);
  const scene = selectedTeam ? "spotlight" : "nations";

  useEffect(() => {
    const goBack = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented || document.fullscreenElement) {
        return;
      }

      if (!selectedTeamId) {
        return;
      }

      event.preventDefault();
      setParams((previous) => {
        const next = new URLSearchParams(previous);
        next.delete("team");
        return next;
      });
    };
    window.addEventListener("keydown", goBack);
    return () => window.removeEventListener("keydown", goBack);
  }, [selectedTeamId, setParams]);

  const selectTeam = (teamId: string) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set("team", teamId);
      return next;
    });
  };

  const source = useMemo<ScreenFrameSource>(() => ({
    brandName: brand.name,
    brandLogo: brand.logo,
    teams: visibleTeams ?? [],
    tasks: tasks ?? [],
    cells: visibleTeamTasks ?? [],
    events: liveEvents,
    firstBlood,
    countryMode: false,
    round: visibleRound,
    roundLimit,
    roundStart,
    roundTime,
    pausedAt: phase === "paused" ? pausedAt : null,
    pausedSeconds,
    ticking: phase === "running" || phase === "paused",
  }), [firstBlood, liveEvents, pausedAt, pausedSeconds, phase, roundLimit, roundStart, roundTime, tasks, visibleRound, visibleTeamTasks, visibleTeams]);

  if (!teams?.length) {
    return (
      <main className="live-circle" id="main-content">
        <p className="live-circle__empty">Loading scoreboard...</p>
      </main>
    );
  }

  return (
    <main className="live-circle" id="main-content" data-scene={scene}>
      <Link
        className="live-circle__back"
        to={selectedTeamId ? "/circle" : "/"}
        aria-label={selectedTeamId ? "Back to live circle" : "Back to scoreboard"}
        title={selectedTeamId ? "Back to live circle" : "Back to scoreboard"}
      >
        <ArrowLeft aria-hidden="true" focusable="false" />
        <span>{selectedTeamId ? "Live circle" : "Scoreboard"}</span>
      </Link>
      {publicBoardFrozen && phase !== "finished" && (
        <p className="live-circle__frozen" role="status" data-testid="public-board-frozen">
          {publicScoreboardFreezeRounds > 0
            ? t("frozenWithRounds", {
              count: Math.max(0, (roundLimit ?? round) - round + 1),
            })
            : t("frozen")}
        </p>
      )}
      <ScreenArt
        source={source}
        scene={scene}
        generation={generation}
        focusedTeamId={selectedTeam?.id}
        label={selectedTeam ? `${brand.name} team spotlight: ${selectedTeam.name}` : `${brand.name} standings`}
        onSelectTeam={selectTeam}
      />
    </main>
  );
}
