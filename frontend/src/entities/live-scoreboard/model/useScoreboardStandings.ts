import { useMemo } from "react";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import {
  applyLiveScoreboardFrame,
  selectVisibleLiveScoreboardFrame,
  useCurrentScoreboardStore,
} from "./current";

export function useScoreboardStandings(includeLiveRound = true) {
  const teams = useScoreboardStore((state) => state.teams);
  const teamTasks = useScoreboardStore((state) => state.teamTasks);
  const frame = useCurrentScoreboardStore((state) => {
    return includeLiveRound ? selectVisibleLiveScoreboardFrame(state) : null;
  });

  return useMemo(() => {
    return frame && teams && teamTasks
      ? applyLiveScoreboardFrame(teams, teamTasks, frame)
      : {
        teams,
        teamTasks,
      };
  }, [frame, teams, teamTasks]);
}
