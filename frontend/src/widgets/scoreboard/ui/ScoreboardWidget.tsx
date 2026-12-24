import { fetchScoreboardConfig } from "@/entities/scoreboard/api/config";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { useFirstBlood } from "@/entities/live-scoreboard/api";
import {
  applyLiveScoreboardFrame,
  selectVisibleLiveScoreboardFrame,
  useCurrentScoreboardStore,
} from "@/entities/live-scoreboard/model/current";
import {
  ScoreboardTable,
  type ScoreboardTask,
  type ScoreboardTeam,
  type ScoreboardTeamTask,
} from "@/features/view-scoreboard/ui/ScoreboardTable";
import { SCOREBOARD_STATUSES } from "@/shared/config/statuses";
import { useQuery } from "@tanstack/react-query";
import { WifiOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useScoreboardEntrance } from "../model/useScoreboardEntrance";
import { useScoreboardViewport } from "../model/useScoreboardViewport";
import "./ScoreboardWidget.css";

const emptyScoreboardItems: never[] = [];
const MIN_SCOREBOARD_GRID_WIDTH = {
  table: 720,
  place: 64,
  team: 288,
  score: 104,
  service: 135,
} as const;

function minScoreboardGridWidth(serviceCount: number): number {
  return Math.max(
    MIN_SCOREBOARD_GRID_WIDTH.table,
    MIN_SCOREBOARD_GRID_WIDTH.place +
      MIN_SCOREBOARD_GRID_WIDTH.team +
      MIN_SCOREBOARD_GRID_WIDTH.score +
      serviceCount * MIN_SCOREBOARD_GRID_WIDTH.service,
  );
}

interface ScoreboardWidgetProps {
  onTeamClick?: (teamId: string) => void;
  onTaskClick?: (taskId: string) => void;
  admin?: boolean;
  toolbarActions?: ReactNode;
}

export function ScoreboardWidget({
  onTeamClick,
  onTaskClick,
  admin = false,
  toolbarActions,
}: ScoreboardWidgetProps) {
  const { t } = useTranslation("public");
  const teams = useScoreboardStore((state) => {
    return state.teams ?? emptyScoreboardItems
  });
  const tasks = useScoreboardStore((state) => {
    return state.tasks ?? emptyScoreboardItems
  });
  const teamTasks = useScoreboardStore((state) => {
    return state.teamTasks ?? emptyScoreboardItems
  });
  const firstBlood = useFirstBlood(admin);
  const firstBloodWinners = useMemo(() => {
    return new Map(firstBlood?.map(({ taskId, attackerId }) => {
      return [taskId, attackerId];
    }));
  }, [firstBlood]);

  const publicBoardFrozen = useScoreboardStore((state) => state.publicBoardFrozen);
  const liveFrame = useCurrentScoreboardStore((state) => {
    return !admin && publicBoardFrozen
      ? null
      : selectVisibleLiveScoreboardFrame(state);
  });
  const tableData = useMemo(() => {
    return liveFrame
      ? applyLiveScoreboardFrame(teams, teamTasks, liveFrame)
      : {
        teams,
        teamTasks,
      }
  }, [liveFrame, teamTasks, teams]);
  const error = useScoreboardStore((state) => {
    return state.error
  });
  const roundTime = useScoreboardStore((state) => {
    return state.roundTime
  });
  const setRoundTime = useScoreboardStore((state) => {
    return state.setRoundTime
  });

  const { pageRef, tableRef } = useScoreboardEntrance(!admin, teams.length > 0);
  const [cardsLayout, setCardsLayout] = useState(false);
  const minGridWidth = minScoreboardGridWidth(tasks.length);

  useLayoutEffect(() => {
    if (admin) {
      return;
    }

    const page = pageRef.current;
    if (!page) {
      return;
    }

    const updateLayout = () => {
      setCardsLayout(page.getBoundingClientRect().width < minGridWidth);
    };
    const observer = new ResizeObserver(updateLayout);
    observer.observe(page);
    updateLayout();

    return () => {
      observer.disconnect();
    };
  }, [admin, minGridWidth, pageRef]);

  useScoreboardViewport(!admin && !cardsLayout, pageRef, teams.length);

  const config = useQuery({
    queryKey: ["game-config"],
    queryFn: ({ signal }) => {
      return fetchScoreboardConfig(signal)
    },
    enabled: roundTime === null,
    retry: 2,
    refetchInterval: 10000,
  });
  useEffect(() => {
    if (roundTime === null && config.data?.round_time) {
      setRoundTime(config.data.round_time);
    }
  }, [config.data, roundTime, setRoundTime]);

  return (
    <div
      ref={pageRef}
      className={
        admin
          ? "scoreboard-page scoreboard-page--admin"
          : `scoreboard-page scoreboard-page--compact${
            teams.length >= 10 ? " scoreboard-page--dense" : ""
          }${cardsLayout ? " scoreboard-page--cards" : ""}`
      }
      style={{
        "--scoreboard-min-grid-width": `${minGridWidth}px`,
      } as CSSProperties}
    >
      {!admin && <h1 className="sr-only">{t("scoreboard.title")}</h1>}

      {error && (
        <div className="notice" role="status">
          <WifiOff size={16} />
          {error === "stateUnavailable"
            ? t("scoreboard.stateUnavailable")
            : t("scoreboard.connectionLost")}
        </div>
      )}

      <div className={`scoreboard-toolbar${toolbarActions ? " scoreboard-toolbar--with-actions" : ""}`}>
        <div
          className="status-legend"
          aria-label={t("scoreboard.serviceStates")}
        >
          {SCOREBOARD_STATUSES.map((status) => {
            return (
              <span
                key={status.code}
                title={status.description}
                style={{
                  backgroundColor: status.color
                }}
              >
                {status.label}
              </span>
            )
          })}
        </div>
        {toolbarActions}
      </div>

      <div ref={tableRef} className="scoreboard-reveal">
        <ScoreboardTable
          teams={tableData.teams as ScoreboardTeam[]}
          tasks={tasks as ScoreboardTask[]}
          teamTasks={tableData.teamTasks as ScoreboardTeamTask[]}
          firstBloodWinners={firstBloodWinners}
          onTeamClick={onTeamClick}
          onTaskClick={onTaskClick}
          admin={admin}
        />
      </div>

    </div>
  );
}
