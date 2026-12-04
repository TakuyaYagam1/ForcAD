import { DEMO_MODE } from "@/app/demo/mode";
import { brand } from "@/app/config/brand";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { ServiceCheckerSummary } from "@/features/view-checker-status/ui/ServiceCheckerSummary";
import {
  resolveTeamFlagInfo,
} from "@/shared/lib/teamCountry";
import { useViewportAnimations } from "@/shared/lib/useViewportAnimations";
import { RankBadge } from "@/shared/ui/brand/RankBadge";
import { ScoreValue } from "@/shared/ui/brand/ScoreValue";
import { ServiceCell } from "@/shared/ui/brand/ServiceCell";
import { TeamAvatar } from "@/shared/ui/brand/TeamAvatar";
import { WavingFlagAvatar } from "@/shared/ui/brand/WavingFlagAvatar";
import { useTranslation } from "react-i18next";
import { useMemo, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ScoreboardRows } from "./ScoreboardRows";
import "./ScoreboardTable.css";

export interface ScoreboardTeam {
  id: string;
  name: string;
  score: number;
  highlighted?: boolean;
  logo_path?: string;
  ip: string;
}

export interface ScoreboardTask {
  id: string;
  name: string;
}

export interface ScoreboardTeamTask {
  teamId: string;
  taskId: string;
  status: number;
  score: number;
  checks: number;
  checksPassed: number;
  sla: number | null;
  stolen: number;
  lost: number;
  message: string;
}

interface ScoreboardTableProps {
  teams: ScoreboardTeam[];
  tasks: ScoreboardTask[];
  teamTasks: ScoreboardTeamTask[];
  firstBloodWinners: ReadonlyMap<string, string>;
  onTeamClick?: (teamId: string) => void;
  onTaskClick?: (taskId: string) => void;
  admin: boolean;
}

export function ScoreboardTable({
  teams,
  tasks,
  teamTasks,
  firstBloodWinners,
  onTeamClick,
  onTaskClick,
  admin,
}: ScoreboardTableProps) {
  const { t } = useTranslation("public");
  const { t: tAdmin } = useTranslation("admin");
  const navigate = useNavigate();
  const { search } = useLocation();
  const motionEpoch = useScoreboardStore((state) => state.snapshotEpoch);
  const frameRef = useRef<HTMLDivElement>(null);
  const previewLarge =
    DEMO_MODE &&
    !admin &&
    ["127.0.0.1", "localhost"].includes(window.location.hostname) &&
    new URLSearchParams(search).get("preview") === "large";

  useViewportAnimations(frameRef, teams.length > 0);

  const cells = useMemo(
    () => {
      return new Map(
        teamTasks.map((value) => {
          return [`${value.teamId}:${value.taskId}`, value]
        }),
      )
    },
    [teamTasks],
  );

  if (!teams.length) {
    return (
      <div className="empty-state">
        <h2>{t("scoreboard.table.noTeamsTitle")}</h2>
        <p>{t("scoreboard.table.noTeamsDescription")}</p>
      </div>
    );
  }

  return (
    <div
      ref={frameRef}
      data-viewport-animation="running"
      className="table-frame"
    >
      <div
        className="table-scroll"
        role="region"
        aria-label={t("scoreboard.table.regionLabel")}
        tabIndex={0}
      >
        <table className="scoreboard-table">
          <caption className="sr-only">
            {t("scoreboard.table.caption")}
          </caption>
          {admin && (
            <colgroup>
              <col className="admin-rank-track" />
              <col className="admin-team-track" />
              <col className="admin-score-track" />
            </colgroup>
          )}

          <thead>
            <tr>
              <th scope="col" className="place-column">
                {t("scoreboard.table.place")}
              </th>
              <th scope="col" className="team-column">
                {admin && brand.countryNames ? tAdmin("scoreboard.country") : t("scoreboard.table.team")}
              </th>
              <th scope="col" className="total-column">
                {t("scoreboard.table.score")}
              </th>

              {tasks.map((task) => {
                return (
                  <th scope="col" key={task.id}>
                    {onTaskClick ? (
                      <button type="button" onClick={() => {
                        return onTaskClick(task.id)
                      }}>
                        {task.name}
                      </button>
                    ) : (
                      task.name
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>

          <ScoreboardRows teams={teams} motionEpoch={motionEpoch}>
            {teams.map((team, index) => {
              const rank = index + 1;
              const flagInfo = admin ? null : resolveTeamFlagInfo(team, brand.countryNames);
              return (
                <tr
                  key={team.id}
                  data-team-id={team.id}
                  className={`scoreboard-row ${rank === 1 ? "is-leader" : ""} ${team.highlighted ? "is-highlighted" : ""}`}
                >
                  <td className="place-column">
                    <RankBadge rank={rank} />
                  </td>

                  <td className="team-column">
                    <button
                      type="button"
                      className="team-identity"
                      title={team.name}
                      onClick={() => {
                        return onTeamClick
                          ? onTeamClick(team.id)
                          : navigate(`/team/${team.id}`)
                      }
                      }
                    >
                      {!admin && flagInfo ? (
                        <WavingFlagAvatar
                          src={flagInfo.url}
                          phase={index * 0.85 + 0.4}
                        />
                      ) : (
                        <TeamAvatar
                          name={team.name}
                          src={team.logo_path}
                          size={admin ? "small" : "normal"}
                          countryMode={admin && brand.countryNames}
                          showFallbackIcon={admin && brand.countryNames}
                          decorative={admin}
                        />
                      )}
                      <span>
                        <span className="team-name">{team.name}</span>
                        <span className="team-ip">{team.ip}</span>
                      </span>
                    </button>
                  </td>

                  <td className="total-column">
                    <ScoreValue value={team.score} motionEpoch={motionEpoch} />
                  </td>

                  {tasks.map((task, taskIndex) => {
                    const value = cells.get(`${team.id}:${task.id}`);
                    return (
                      <td key={task.id} className="service-column">
                        <span className="service-cell-name">{task.name}</span>
                        <ServiceCell
                          mutedStatus={admin}
                          firstBlood={firstBloodWinners.get(task.id) === team.id}
                          motionEpoch={motionEpoch}
                          value={
                            previewLarge && rank === 1 && taskIndex === 0 && value
                              ? {
                                ...value,
                                score: 12345.67,
                                stolen: 1234,
                                lost: 1234
                              }
                              : value
                          }
                          teamName={team.name}
                          name={task.name}
                        >
                          <ServiceCheckerSummary teamId={team.id} taskId={task.id} />
                        </ServiceCell>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </ScoreboardRows>
        </table>
      </div>
    </div>
  );
}
