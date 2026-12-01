import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import type { Task } from "@/entities/task/model/types";
import { teamHistoryQueryOptions } from "@/entities/team-scoreboard/api";
import { normalizeTeamTaskHistory } from "@/entities/team-scoreboard/model/normalizeHistory";
import { groupHistoryByRound } from "@/entities/team-scoreboard/model/history";
import { ServiceCheckerSummary } from "@/features/view-checker-status/ui/ServiceCheckerSummary";
import { formatScore } from "@/shared/lib/formatScore";
import { getCombinedSlaPercent } from "@/shared/lib/sla";
import { useViewportAnimations } from "@/shared/lib/useViewportAnimations";
import { normalizeUuid } from "@/shared/lib/uuid";
import { RecentEvents } from "@/shared/ui/brand/RecentEvents";
import { ScoreValue } from "@/shared/ui/brand/ScoreValue";
import { ServiceCell } from "@/shared/ui/brand/ServiceCell";
import { StatCard } from "@/shared/ui/brand/StatCard";
import { TeamAvatar } from "@/shared/ui/brand/TeamAvatar";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ArrowLeft } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getLocale } from "@/shared/i18n";

const EMPTY_TASKS: Task[] = [];

export function TeamScoreboardView() {
  const { t } = useTranslation("public");
  const locale = getLocale();
  const formatNumber = new Intl.NumberFormat(locale).format;
  const heroRef = useRef<HTMLDivElement>(null);
  const [expandedHistory, setExpandedHistory] = useState(false);
  const { teamId: rawTeamId } = useParams();
  const teamId = normalizeUuid(rawTeamId) ?? null;
  const invalid = teamId === null;

  const teams = useScoreboardStore((state) => state.teams);
  const tasks = useScoreboardStore((state) => state.tasks) ?? EMPTY_TASKS;
  const current = useScoreboardStore((state) => state.teamTasks) ?? [];
  const publishedRound = useScoreboardStore((state) => state.round);
  const generation = useScoreboardStore((state) => state.generation);

  const team = teams?.find((item) => {
    return item.id === teamId
  });
  useViewportAnimations(heroRef, team?.id);

  const values = current.filter((item) => {
    return item.teamId === teamId
  });
  const place = teams?.findIndex((item) => {
    return item.id === teamId
  });

  const sla = getCombinedSlaPercent(values.filter(({ sla }) => {
    return sla !== null
  }));

  const stolen = values.reduce((sum, value) => {
    return sum + value.stolen
  }, 0);
  const lost = values.reduce((sum, value) => {
    return sum + value.lost
  }, 0);

  const historyQuery = useQuery({
    ...teamHistoryQueryOptions(teamId, publishedRound, generation),
    refetchInterval: 10000,
  });
  const normalizedHistory = useMemo(
    () => {
      return normalizeTeamTaskHistory(historyQuery.data ?? [])
    },
    [historyQuery.data],
  );

  const history = useMemo(
    () => {
      return groupHistoryByRound(
        normalizedHistory,
        tasks.map((task) => {
          return task.id
        }).filter((id): id is string => {
          return id !== null
        }),
      )
    },
    [normalizedHistory, tasks],
  );

  if (invalid) {
    return (
      <div className="notice">
        <AlertCircle size={16} />
        {t("teamScoreboard.invalidId")}
      </div>
    );
  }

  if (!team) {
    return (
      <div className="empty-state mt-8">

        <h2>
          {teams === null
            ? t("teamScoreboard.waitingTitle")
            : t("teamScoreboard.notFoundTitle")}
        </h2>

        <p>
          {teams === null
            ? t("teamScoreboard.waitingDescription")
            : t("teamScoreboard.notFoundDescription")}
        </p>

        <Link to="/" className="text-link mt-4">
          <ArrowLeft size={14} />
          {t("teamScoreboard.backToScoreboard")}
        </Link>
      </div>
    );
  }

  return (
    <div className="team-page">
      <div
        ref={heroRef}
        className="team-hero"
        data-viewport-animation="running"
      >
        <Link to="/" className="back-link">
          <ArrowLeft size={18} />
          {t("teamScoreboard.backToScoreboard")}
        </Link>

        <section className="team-header">
          <div className="team-header-identity">
            <TeamAvatar name={team.name} src={team.logo_path} size="large" />

            <div className="team-header-copy">
              <h1>{team.name}</h1>

              <div className="team-header-meta">
                <span>{team.ip}</span>
                {!team.active && <span>{t("teamScoreboard.inactive")}</span>}
              </div>
            </div>
          </div>
        </section>
      </div>

      <div className="stats-grid">
        <StatCard
          label={t("teamScoreboard.place")}
          value={
            place !== undefined && place >= 0
              ? formatNumber(place + 1)
              : "-"
          }
        />

        <StatCard
          label={t("teamScoreboard.score")}
          value={<ScoreValue value={team.score ?? 0} />}
        />

        <StatCard
          label={t("teamScoreboard.availability")}
          value={
            sla === null ? (
              "-"
            ) : (
              <>
                {formatScore(sla)}% <small>SLA</small>
              </>
            )
          }
        />

        <StatCard
          label={t("teamScoreboard.captured")}
          value={formatNumber(stolen)}
          detail={
            <>
              {t("teamScoreboard.lost")} <b>{formatNumber(lost)}</b>
            </>
          }
        />
      </div>

      <div className="team-content-grid">
        <div className="team-content-main">
          <section className="team-panel services-panel">
            <div className="section-heading">
              <h2>{t("teamScoreboard.servicesTitle")}</h2>
            </div>

            <div className="services-grid">
              {(tasks ?? []).map((task) => {
                const value = values.find((item) => {
                  return item.taskId === task.id
                });

                return (
                  <div className="service-card" key={task.id}>
                    <div className="service-card-copy">
                      <div className="service-card-header">
                        <span>{task.name}</span>
                      </div>

                      <ServiceCell
                        name={task.name}
                        value={value}
                      >
                        <ServiceCheckerSummary
                          teamId={teamId ?? undefined}
                          taskId={task.id ?? undefined}
                        />
                      </ServiceCell>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="team-panel history-panel">
            <div className="section-heading">
              <h2>{t("teamScoreboard.historyTitle")}</h2>

              {history.length > 5 && (
                <button
                  type="button"
                  className="history-expand text-link"
                  aria-expanded={expandedHistory}
                  onClick={() => {
                    return setExpandedHistory(!expandedHistory)
                  }}
                >
                  {expandedHistory
                    ? t("teamScoreboard.collapseHistory")
                    : t("teamScoreboard.expandHistory", {
                      formattedCount: formatNumber(history.length),
                    })}
                </button>
              )}
            </div>

            {historyQuery.isError && (
              <div className="notice" role="alert">
                <AlertCircle size={15} />
                {t("teamScoreboard.historyLoadError")}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    return void historyQuery.refetch()
                  }}
                >
                  {t("teamScoreboard.retry")}
                </button>
              </div>
            )}

            <div className="table-frame">
              <div
                className="table-scroll"
                role="region"
                aria-label={t("teamScoreboard.historyRegionLabel")}
                tabIndex={0}
              >
                <table
                  className="scoreboard-table history-table"
                  style={{
                    minWidth: `${Math.max(650, 182 + tasks.length * 210)}px`
                  }}
                >
                  <caption className="sr-only">
                    {t("teamScoreboard.historyCaption")}
                  </caption>
                  <colgroup>
                    <col style={{
                      width: "72px"
                    }} />
                    <col style={{
                      width: "110px"
                    }} />
                    {tasks.map((task) => {
                      return <col key={task.id} />
                    })}
                  </colgroup>

                  <thead>
                    <tr>
                      <th scope="col">{t("teamScoreboard.round")}</th>

                      <th
                        scope="col"
                        className="total-column"
                        title={t("teamScoreboard.historicalScoreTitle")}
                      >
                        {t("teamScoreboard.score")}
                      </th>

                      {tasks.map((task) => {
                        return (
                          <th scope="col" key={task.id}>
                            {task.name}
                          </th>
                        )
                      })}
                    </tr>
                  </thead>

                  <tbody>
                    {(expandedHistory ? history : history.slice(0, 5)).map(
                      (row, index) => {
                        const formattedRound = formatNumber(row.round);
                        const roundLabel = row.incomplete
                          ? t("teamScoreboard.incompleteRound", {
                            round: formattedRound,
                          })
                          : formattedRound;
                        const serviceRoundLabel = t(
                          "teamScoreboard.roundForService",
                          {
                            round: roundLabel
                          },
                        );

                        return (
                          <tr
                            key={row.round}
                            className={index === 0 ? "history-current" : ""}
                          >
                            <td className="history-round">{roundLabel}</td>

                            <td
                              className="total-column"
                              title={
                                row.incomplete
                                  ? t("teamScoreboard.partialScoreTitle")
                                  : t("teamScoreboard.scoreWithSlaTitle")
                              }
                            >
                              {formatScore(row.score)}
                            </td>

                            {tasks.map((task) => {
                              return (
                                <td key={task.id} className="history-value-cell">
                                  <ServiceCell
                                    name={`${task.name}, ${serviceRoundLabel}`}
                                    value={row.tasks.find(
                                      (value) => {
                                        return value.taskId === task.id
                                      },
                                    )}
                                  >
                                    <ServiceCheckerSummary
                                      teamId={teamId ?? undefined}
                                      taskId={task.id ?? undefined}
                                      snapshotRound={row.round}
                                    />
                                  </ServiceCell>
                                </td>
                              )
                            })}
                          </tr>
                        );
                      },
                    )}

                    {!history.length && (
                      <tr>
                        <td
                          colSpan={2 + tasks.length}
                          className="quiet-empty text-center"
                        >
                          {historyQuery.isPending
                            ? t("teamScoreboard.loadingHistory")
                            : t("teamScoreboard.historyUnavailable")}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <p className="sr-only">
              {t("teamScoreboard.totalScoreNote")}
            </p>
          </section>
        </div>

        <aside
          className="team-content-aside"
          aria-label={t("teamScoreboard.eventsLabel")}
        >
          <RecentEvents teamId={teamId} />
        </aside>
      </div>
    </div>
  );
}
