import { useMemo, useState } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { fetchTeamsAdmin } from "@/entities/team/api/admin";
import {
  getClientTeamHistory,
  getGetAdminCheckerStatsQueryKey,
  getGetClientTeamHistoryQueryKey,
  useGetAdminCheckerStats,
} from "@/shared/api/generated/endpoints";
import { STATUS_META_BY_CODE, STATUS_OK } from "@/shared/config/statuses";
import { compareUuid } from "@/shared/lib/uuid";
import { ServiceCheckerSummary } from "./ServiceCheckerSummary";
import { CheckerOverviewMatrix } from "./CheckerOverviewMatrix";
import "./CheckerStatusPanel.css";

function CheckerResults({ teamId, round, serviceId }: {
  teamId: string;
  round: number;
  serviceId: string;
}) {
  const { t } = useTranslation("admin");
  const generation = useScoreboardStore((state) => state.generation);
  const phase = useScoreboardStore((state) => state.phase);
  const pending = useScoreboardStore((state) => state.resultsPending);
  const publishedRound = useScoreboardStore((state) => state.round);
  const params = {
    team_id: teamId,
    round,
  };
  const query = useGetAdminCheckerStats(params, {
    query: {
      queryKey: [...getGetAdminCheckerStatsQueryKey(params), generation, phase, pending],
      refetchInterval: phase === "running" || pending ? 5000 : false,
      retry: false,
    },
  });
  const tasks = (query.data?.tasks ?? []).filter(({ task_id }) => {
    return serviceId === "" || task_id === serviceId;
  });
  const hasTelemetry = tasks.some((task) => {
    return task.diagnostic || [task.check, task.put, task.get].some((count) => {
      return count.maximum > 0 || count.reported > 0;
    });
  });
  const historyParams = round > 0 && round <= publishedRound && serviceId !== "" ? {
    task_id: serviceId,
    through_round: round,
  } : null;
  const historyQuery = useQuery({
    queryKey: historyParams
      ? [...getGetClientTeamHistoryQueryKey(teamId, historyParams), generation]
      : ["checker-status-snapshot", teamId, generation],
    queryFn: historyParams
      ? ({ signal }) => {
        return getClientTeamHistory(teamId, historyParams, signal)
      }
      : skipToken,
    enabled: Boolean(historyParams && query.data && !hasTelemetry),
    retry: false,
    staleTime: Infinity,
  });
  if (query.isError) {
    return <p role="alert">{t("checkerStatus.error")}</p>;
  }

  if (!query.data) {
    return <p role="status">{t("checkerStatus.loading")}</p>;
  }

  if (round === -1 && !hasTelemetry) {
    return (
      <>
        <p role="status">
          {t(serviceId ? "checkerStatus.publishedHistoryOnly" : "checkerStatus.noAggregateTelemetry")}
        </p>
        {serviceId && (
          <ServiceCheckerSummary key={`${generation}:${teamId}:${serviceId}`} teamId={teamId} taskId={serviceId} />
        )}
      </>
    );
  }

  if (round > 0 && !hasTelemetry) {
    if (!historyParams) {
      return <p role="status">{t("checkerStatus.noTelemetry")}</p>;
    }

    const snapshot = historyQuery.data?.find((entry) => {
      return entry.team_id === teamId && entry.task_id === serviceId &&
        entry.round === round && entry.status !== -1;
    });
    const snapshotStatus = snapshot && STATUS_META_BY_CODE[snapshot.status]?.label;
    return (
      <div className="checker-results__snapshot">
        {historyQuery.isPending && <p role="status">{t("statistics.historyLoading")}</p>}
        {historyQuery.isError && <p role="alert">{t("statistics.historyError")}</p>}
        {!historyQuery.isPending && !historyQuery.isError && !snapshot && (
          <p role="status">{t("checkerStatus.noPublishedSnapshot")}</p>
        )}
        {snapshot && (
          <>
            <p role="status">{t("checkerStatus.snapshotOnly")}</p>
            <p className="checker-results__snapshot-status">
              <strong className={snapshot.status === STATUS_OK ? undefined : "checker-results__failure"}>
                {snapshot.status}{snapshotStatus ? ` ${snapshotStatus}` : ""}
              </strong>
              {snapshot.message && <span>{snapshot.message}</span>}
            </p>
          </>
        )}
      </div>
    );
  }

  return (
    <>
      <p className="checker-results__basis">
        {t(round === -1 ? "checkerStatus.allRoundsBasis" : "checkerStatus.basis")}
      </p>
      <div className="checker-results__grid">
        {tasks.map((task) => {
          return (
            <article className="checker-status__card" aria-label={task.name} key={task.task_id}>
              <strong title={task.name}>{task.name}</strong>
              <dl className="checker-results__counts">
                {(["check", "put", "get"] as const).map((action) => {
                  const count = task[action];
                  return (
                    <div key={action}>
                      <dt>{action.toUpperCase()}</dt>
                      <dd>
                        {count.maximum > 0
                          ? t("checkerStatus.reportedAgainst", {
                            reported: count.reported,
                            maximum: count.maximum,
                          })
                          : count.reported > 0
                            ? t("checkerStatus.persistedCount", {
                              count: count.reported,
                            })
                            : t("checkerStatus.unplanned")}
                        {!!count.statuses?.length && (
                          <ul className="checker-results__statuses">
                            {count.statuses.map(({ status, count: total }) => {
                              const label = STATUS_META_BY_CODE[status]?.label;
                              return (
                                <li key={status}>
                                  <span className={status === STATUS_OK ? undefined : "checker-results__failure"}>
                                    {status}{label ? ` ${label}` : ""}
                                  </span>
                                  <span>{" × "}{total}</span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                        {(count.timed_out ?? 0) > 0 && <small className="checker-results__failure">
                          {t("checkerStatus.timedOut", {
                            count: count.timed_out
                          })}
                        </small>}
                        {count.failed > 0 && <small className="checker-results__failure">
                          {t("checkerStatus.failedCount", {
                            count: count.failed
                          })}
                        </small>}
                        {count.no_result > 0 && <small>
                          {t("checkerStatus.noResult", {
                            count: count.no_result
                          })}
                        </small>}
                        {count.failure_message && <small className="checker-results__failure">
                          {count.failure_message}
                        </small>}
                      </dd>
                    </div>
                  );
                })}
              </dl>
              {task.diagnostic && (
                <div className="checker-results__diagnostic">
                  <small>{t("checkerStatus.diagnostic")}</small>
                  <pre>{task.diagnostic}</pre>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </>
  );
}

const ALL_TEAMS = "all";

export function CheckerStatusPanel() {
  const { t } = useTranslation("admin");
  const teamsQuery = useQuery({
    queryKey: ["admin-teams"],
    queryFn: ({ signal }) => {
      return fetchTeamsAdmin(signal)
    },
  });
  const currentRound = useScoreboardStore((state) => state.runtimeRound);
  const generation = useScoreboardStore((state) => state.generation);
  const services = useScoreboardStore((state) => state.tasks);
  const [serviceSelection, setServiceSelection] = useState("");
  const serviceId = services?.some(({ id }) => {
    return id === serviceSelection;
  }) ? serviceSelection : "";
  const [selection, setSelection] = useState("");
  const isAllTeams = selection === ALL_TEAMS;
  const overviewServiceId = serviceId || services?.[0]?.id || "";
  const [roundSelection, setRoundSelection] = useState<{
    generation: number;
    round: number;
  } | null>(null);
  const [roundDraft, setRoundDraft] = useState<{
    generation: number;
    value: string;
  } | null>(null);
  const selectedRound = roundSelection?.generation === generation &&
    (currentRound === null || currentRound <= 0 || roundSelection.round <= currentRound)
    ? roundSelection.round : null;
  const round = selectedRound ?? -1;
  const roundValue = roundDraft?.generation === generation
    ? roundDraft.value
    : selectedRound === null ? "" : String(selectedRound);
  const teams = useMemo(() => {
    return (teamsQuery.data ?? []).filter((candidate): candidate is typeof candidate & {
      id: string
    } => {
      return candidate.id !== null;
    }).sort((a, b) => {
      return compareUuid(a.id, b.id)
    });
  }, [teamsQuery.data]);
  const team = teams.find((candidate) => {
    return candidate.id === selection
  }) ?? teams.find(({ active }) => {
    return active
  }) ?? teams[0];
  let contents;
  if (teamsQuery.isError) {
    contents = <p role="alert">{t("checkerStatus.error")}</p>;
  } else if (teamsQuery.isSuccess && !team) {
    contents = <p role="status">{t("checkerStatus.noTeams")}</p>;
  } else if (isAllTeams) {
    contents = (
      <CheckerOverviewMatrix
        serviceId={overviewServiceId}
        onSelectCell={(teamId, round) => {
          setSelection(teamId);
          setServiceSelection(overviewServiceId);
          setRoundSelection({
            generation,
            round
          });
          setRoundDraft(null);
        }}
      />
    );
  } else if (team) {
    contents = <CheckerResults teamId={team.id} round={round} serviceId={serviceId} />;
  } else {
    contents = <p role="status">{t("checkerStatus.loading")}</p>;
  }

  return (
    <section className="admin-form admin-statistics checker-status" aria-label={t("checkerStatus.title")}>
      <h2>{t("statistics.title")}</h2>
      <div className="admin-statistics__toolbar">
        {team && (
          <label className="admin-statistics__field checker-status__team">
            {t("checkerStatus.team")}
            <select value={isAllTeams ? ALL_TEAMS : team.id} onChange={(event) => {
              setSelection(event.target.value);
            }}>
              <option value={ALL_TEAMS}>{t("statistics.allTeams")}</option>
              {teams.map((candidate) => {
                return <option key={candidate.id} value={candidate.id}>{candidate.name} ({candidate.ip})</option>;
              })}
            </select>
          </label>
        )}
        {!!services?.length && (
          <label className="admin-statistics__field">
            {t("statistics.service")}
            <select value={isAllTeams ? overviewServiceId : serviceId} onChange={(event) => {
              setServiceSelection(event.target.value);
            }}>
              {!isAllTeams && <option value="">{t("statistics.allServices")}</option>}
              {services.map(({ id, name }) => {
                return <option key={id} value={id}>{name}</option>;
              })}
            </select>
          </label>
        )}
        {!isAllTeams && team && (
          <form className="checker-results__round" onSubmit={(event) => {
            event.preventDefault();
            const value = Number(roundDraft?.generation === generation ? roundDraft.value : "");
            if (Number.isInteger(value) && value >= 1 &&
              (currentRound === null || currentRound <= 0 || value <= currentRound)) {
              setRoundSelection({
                generation,
                round: value,
              });
              setRoundDraft(null);
            }
          }}>
            <label className="admin-statistics__field">
              {t("checkerStatus.selectRound")}
              <input
                type="number"
                name="round"
                min={1}
                max={currentRound !== null && currentRound > 0 ? currentRound : undefined}
                step={1}
                placeholder={t("checkerStatus.allRounds")}
                value={roundValue}
                onChange={(event) => {
                  if (event.target.value === "") {
                    setRoundSelection(null);
                    setRoundDraft(null);
                    return;
                  }

                  setRoundDraft({
                    generation,
                    value: event.target.value,
                  });
                }}
              />
            </label>
          </form>
        )}
      </div>
      {contents}
    </section>
  );
}
