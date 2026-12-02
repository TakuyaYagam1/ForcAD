import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  getGetAdminCheckerOverviewQueryKey,
  useGetAdminCheckerOverview,
} from "@/shared/api/generated/endpoints";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import type { AdminCheckerOverview } from "@/shared/api/generated/schemas/admin/adminCheckerOverview.zod";
import "./CheckerOverviewMatrix.css";

const ROUND_WINDOW = 10;

type OverviewState =
  | "down"
  | "up"
  | "problem"
  | "timed_out"
  | "pending"
  | "no_result"
  | "no_telemetry";

interface CheckerOverviewMatrixProps {
  serviceId: string;
  onSelectCell(teamId: string, round: number): void;
}

export function CheckerOverviewMatrix({
  serviceId,
  onSelectCell,
}: CheckerOverviewMatrixProps) {
  const { t } = useTranslation("admin");
  const generation = useScoreboardStore((state) => state.generation);
  const phase = useScoreboardStore((state) => state.phase);
  const pending = useScoreboardStore((state) => state.resultsPending);
  const params = {
    service_id: serviceId,
    rounds: ROUND_WINDOW,
  };
  const query = useGetAdminCheckerOverview(params, {
    query: {
      queryKey: [...getGetAdminCheckerOverviewQueryKey(params), generation, phase, pending],
      enabled: Boolean(serviceId),
      refetchInterval: phase === "running" || pending ? 5000 : false,
      retry: false,
    },
  });
  const cellsByKey = useMemo(() => {
    const cells = new Map<string, AdminCheckerOverview["cells"][number]>();
    for (const cell of query.data?.cells ?? []) {
      cells.set(`${cell.team_id}:${cell.round}`, cell);
    }
    return cells;
  }, [query.data?.cells]);
  const coverageByRound = useMemo(() => {
    const coverage = new Map<
      number,
      AdminCheckerOverview["round_put_coverage"][number]
    >();
    for (const round of query.data?.round_put_coverage ?? []) {
      coverage.set(round.round, round);
    }
    return coverage;
  }, [query.data?.round_put_coverage]);
  const stateLabels: Record<OverviewState, string> = {
    down: t("checkerOverview.states.down"),
    up: t("checkerOverview.states.up"),
    problem: t("checkerOverview.states.problem"),
    timed_out: t("checkerOverview.states.timed_out"),
    pending: t("checkerOverview.states.pending"),
    no_result: t("checkerOverview.states.no_result"),
    no_telemetry: t("checkerOverview.states.no_telemetry"),
  };

  if (!serviceId) {
    return <p role="status">{t("checkerOverview.noServices")}</p>;
  }

  if (query.isError) {
    return (
      <div className="checker-overview__state">
        <p role="alert">{t("checkerOverview.error")}</p>
        <button type="button" onClick={() => void query.refetch()}>
          {t("checkerOverview.retry")}
        </button>
      </div>
    );
  }

  if (!query.data) {
    return <p role="status">{t("checkerOverview.loading")}</p>;
  }

  if (!query.data.teams.length) {
    return <p role="status">{t("checkerOverview.noTeams")}</p>;
  }

  if (!query.data.rounds.length) {
    return <p role="status">{t("checkerOverview.noRounds")}</p>;
  }

  return (
    <section
      className="checker-overview"
      aria-label={t("checkerOverview.title")}
    >
      <h3>{t("checkerOverview.title")}</h3>
      <p className="checker-overview__hint">
        {t("checkerOverview.roundsDescription")}
      </p>
      <div className="checker-overview__matrix-scroll">
        <table aria-label={t("checkerOverview.tableLabel")}>
          <thead>
            <tr>
              <th scope="col">{t("common.team")}</th>
              {query.data.rounds.map((round) => {
                return (
                  <th scope="col" key={round}>
                    {t("checkerOverview.round", {
                      round
                    })}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {query.data.teams.map((team) => {
              return (
                <tr key={team.team_id}>
                  <th scope="row">{team.name}</th>
                  {query.data.rounds.map((round) => {
                    const cell = cellsByKey.get(`${team.team_id}:${round}`);
                    const state: OverviewState = cell?.state ?? "no_telemetry";
                    const label = stateLabels[state];
                    const successfulPut = cell?.successful_put ?? false;
                    return (
                      <td key={round}>
                        <button
                          type="button"
                          className="checker-overview__cell"
                          data-state={state}
                          aria-label={t("checkerOverview.cell", {
                            team: team.name,
                            round,
                            state: label,
                          })}
                          onClick={() => onSelectCell(team.team_id, round)}
                        >
                          <span>{label}</span>
                          {successfulPut && (
                            <span
                              className="checker-overview__put"
                              aria-label={t("checkerOverview.successfulPut")}
                              title={t("checkerOverview.successfulPut")}
                            >
                              PUT
                            </span>
                          )}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            <tr className="checker-overview__coverage">
              <th scope="row">{t("checkerOverview.putCoverage")}</th>
              {query.data.rounds.map((round) => {
                const coverage = coverageByRound.get(round);
                return (
                  <td key={round}>
                    {coverage?.has_telemetry
                      ? t("checkerOverview.coverageCount", {
                        successful: coverage.successful_teams,
                        total: coverage.total_teams,
                      })
                      : t("checkerOverview.noCoverage")}
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
