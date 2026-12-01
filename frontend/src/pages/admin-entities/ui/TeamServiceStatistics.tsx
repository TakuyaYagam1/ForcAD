import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import type { TeamTask } from "@/entities/team-task/model/types";
import { STATUS_META_BY_CODE } from "@/shared/config/statuses";
import { formatScore } from "@/shared/lib/formatScore";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

export function TeamServiceStatistics({
  teamId,
  serviceId,
}: {
  teamId: string;
  serviceId?: string;
}) {
  const { t } = useTranslation(["admin", "common"]);
  const teams = useScoreboardStore((state) => {
    return state.teams;
  });
  const services = useScoreboardStore((state) => {
    return state.tasks;
  });
  const teamTasks = useScoreboardStore((state) => {
    return state.teamTasks;
  });
  const error = useScoreboardStore((state) => {
    return state.error;
  });
  const visibleTeams = useMemo(() => {
    return (teams ?? []).filter(({ id }) => {
      return !teamId || id === teamId;
    });
  }, [teamId, teams]);
  const visibleServices = useMemo(() => {
    return (services ?? []).filter(({ id }) => {
      return !serviceId || id === serviceId;
    });
  }, [serviceId, services]);
  const valuesByTeam = useMemo(() => {
    const byTeam = new Map<string, Map<string, TeamTask>>();
    for (const value of teamTasks ?? []) {
      let byService = byTeam.get(value.teamId);
      if (!byService) {
        byService = new Map();
        byTeam.set(value.teamId, byService);
      }

      byService.set(value.taskId, value);
    }
    return byTeam;
  }, [teamTasks]);

  if (error === "stateUnavailable") {
    return <p role="alert">{t("statistics.scoreboardError")}</p>;
  }

  if (teams === null || services === null || teamTasks === null) {
    return (
      <>
        {error === "connectionLost" && (
          <p role="status">{t("statistics.scoreboardReconnecting")}</p>
        )}
        <p role="status">{t("statistics.scoreboardLoading")}</p>
      </>
    );
  }

  if (!visibleTeams.length || !visibleServices.length) {
    return <p role="status">{t("statistics.noPublishedStats")}</p>;
  }

  return (
    <>
      {error === "connectionLost" && (
        <p role="status">{t("statistics.scoreboardReconnecting")}</p>
      )}
      <div
        className="admin-statistics__history admin-statistics__team-services"
        role="region"
        aria-label={t("statistics.teamServices")}
        tabIndex={0}
      >
        <table
          className="admin-statistics__metrics"
          aria-label={t("statistics.teamServices")}
        >
          <thead>
            <tr>
              <th scope="col">{t("statistics.team")}</th>
              <th scope="col">{t("statistics.service")}</th>
              <th scope="col">{t("common:service.statusColumn")}</th>
              <th scope="col" title="SLA">
                {t("statistics.sla")}
              </th>
              <th scope="col" title={t("common:service.score")}>
                {t("common:service.score")}
              </th>
              <th scope="col" title={t("common:service.capturedFlags")}>
                {t("common:service.capturedFlags")}
              </th>
              <th scope="col" title={t("common:service.lostFlags")}>
                {t("common:service.lostFlags")}
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleTeams.flatMap((team) => {
              return visibleServices.map((service) => {
                const value = valuesByTeam.get(team.id)?.get(service.id);
                const statusMeta = value
                  ? STATUS_META_BY_CODE[value.status]
                  : undefined;
                const statusLabel =
                  !value || value.status === -1
                    ? t("common:service.noStatusData")
                    : (statusMeta?.label ??
                      `${value.status} ${t("common:service.unknownStatus")}`);
                const slaValue =
                  value &&
                  value.sla !== null &&
                  (value.checks > 0 ||
                    (value.checks === 0 &&
                      value.checksPassed === 0 &&
                      value.sla === 100))
                    ? value.sla
                    : null;
                return (
                  <tr key={`${team.id}:${service.id}`}>
                    <th scope="row">{team.name}</th>
                    <td>{service.name}</td>
                    <td title={statusMeta?.description}>{statusLabel}</td>
                    <td>
                      {slaValue === null ? "-" : `${formatScore(slaValue)}%`}
                    </td>
                    <td>{value ? formatScore(value.score) : "-"}</td>
                    <td>{value ? formatScore(value.stolen) : "-"}</td>
                    <td>{value ? formatScore(value.lost) : "-"}</td>
                  </tr>
                );
              });
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
