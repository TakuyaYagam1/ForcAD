import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import {
  roundHistoryQueryOptions,
  type TeamTaskStateRaw,
} from "@/entities/team-scoreboard/api";
import { fetchTeamsAdmin } from "@/entities/team/api/admin";
import { formatScore } from "@/shared/lib/formatScore";
import { ServiceCheckerSummary } from "@/shared/ui/brand/ServiceCheckerSummary";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TeamServiceStatistics } from "./TeamServiceStatistics";
import {
  TeamRecentCaptures,
  TeamStatisticsEvents,
} from "./TeamStatisticsEvents";

const roundMetrics = [
  ["round_fp_gained", "+FP", "service.gainedFp"],
  ["round_flags_captured", "+FLAGS", "service.capturedFlags"],
  ["round_opponent_fp", "−FP", "service.opponentFp"],
  ["round_flags_lost", "−FLAGS", "service.lostFlags"],
] as const;

type RoundTotals = Record<(typeof roundMetrics)[number][0], number | null>;

function totalsByRound(
  history: TeamTaskStateRaw[],
  teamId: string,
  publishedRound: number,
) {
  const rounds = new Map<number, RoundTotals>();
  for (const entry of history) {
    if (
      entry.team_id !== teamId ||
      entry.round <= 0 ||
      entry.round > publishedRound
    ) {
      continue;
    }

    let totals = rounds.get(entry.round);
    if (!totals) {
      totals = {
        round_fp_gained: 0,
        round_flags_captured: 0,
        round_opponent_fp: 0,
        round_flags_lost: 0,
      };
      rounds.set(entry.round, totals);
    }

    for (const [field] of roundMetrics) {
      const total = totals[field];
      const value = entry[field];
      totals[field] = total == null || value == null ? null : total + value;
    }
  }
  return [...rounds].sort(([first], [second]) => {
    return second - first;
  });
}

function TeamRoundHistory({
  teamId,
  publishedRound,
  generation,
}: {
  teamId: string;
  publishedRound: number;
  generation: number;
}) {
  const { t } = useTranslation(["admin", "common"]);
  const [anchorRound, setAnchorRound] = useState<number | null>(null);
  const through = Math.min(anchorRound ?? publishedRound, publishedRound);
  const history = useInfiniteQuery(
    roundHistoryQueryOptions(teamId, undefined, through, generation),
  );
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = history;
  const nextPage = useRef<HTMLButtonElement>(null);
  const loadOlder = useCallback(() => {
    setAnchorRound(through);
    void fetchNextPage({
      cancelRefetch: false,
    });
  }, [fetchNextPage, through]);
  useEffect(() => {
    const button = nextPage.current;
    if (!button || !hasNextPage || isFetchingNextPage || isFetchNextPageError) {
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) {
        loadOlder();
      }
    });
    observer.observe(button);
    return () => {
      observer.disconnect();
    };
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, loadOlder]);
  const rounds = useMemo(() => {
    return data ? totalsByRound(data.pages.flat(), teamId, through) : [];
  }, [data, teamId, through]);

  if (!data && history.isError) {
    return <p role="alert">{t("statistics.historyError")}</p>;
  }

  if (history.isLoading) {
    return <p role="status">{t("statistics.historyLoading")}</p>;
  }

  if (!rounds.length) {
    return <p role="status">{t("statistics.noHistory")}</p>;
  }

  return (
    <>
      <p className="admin-statistics__hint">{t("statistics.pickService")}</p>
      <div
        className="admin-statistics__history"
        role="region"
        aria-label={t("statistics.recentRounds")}
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">{t("common:service.roundColumn")}</th>
              {roundMetrics.map(([field, label, description]) => {
                return (
                  <th
                    key={field}
                    scope="col"
                    title={t(`common:${description}`)}
                  >
                    {label}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rounds.map(([round, totals]) => {
              return (
                <tr key={round}>
                  <th scope="row">{round}</th>
                  {roundMetrics.map(([field]) => {
                    const value = totals[field];
                    return (
                      <td key={field}>
                        {value == null ? "-" : formatScore(value)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        {isFetchNextPageError && (
          <p role="alert">{t("statistics.historyError")}</p>
        )}
        {hasNextPage && (
          <button
            type="button"
            ref={nextPage}
            className="text-link"
            onClick={loadOlder}
            disabled={isFetchingNextPage}
          >
            {t(
              isFetchingNextPage
                ? "statistics.historyLoading"
                : "statistics.olderRounds",
            )}
          </button>
        )}
      </div>
    </>
  );
}

export function TeamStatistics() {
  const { t } = useTranslation(["admin", "common"]);
  const publishedRound = useScoreboardStore((state) => {
    return state.round;
  });
  const generation = useScoreboardStore((state) => {
    return state.generation;
  });
  const services = useScoreboardStore((state) => {
    return state.tasks;
  });
  const [tab, setTab] = useState("statistics");
  const [teamSelection, setTeamSelection] = useState("");
  const [serviceSelection, setServiceSelection] = useState("");
  const teamsQuery = useQuery({
    queryKey: ["admin-teams"],
    queryFn: ({ signal }) => {
      return fetchTeamsAdmin(signal);
    },
  });
  const teams =
    teamsQuery.data?.filter(({ id, kind }) => {
      return id !== null && kind !== "npc";
    }) ?? [];
  const teamId =
    teams.find(({ id }) => {
      return id === teamSelection;
    })?.id ?? "";
  const serviceId = services?.find(({ id }) => {
    return id === serviceSelection;
  })?.id;

  return (
    <section
      className="admin-form admin-statistics admin-statistics--teams"
      aria-label={t("statistics.title")}
    >
      <Tabs
        value={tab}
        onValueChange={setTab}
        className="admin-statistics__tabs"
      >
        <TabsList
          aria-label={t("statistics.tabs.label")}
          className="admin-statistics__tab-list"
        >
          <TabsTrigger value="statistics">
            {t("statistics.tabs.statistics")}
          </TabsTrigger>
          <TabsTrigger value="events">
            {t("statistics.tabs.events")}
          </TabsTrigger>
        </TabsList>
        <div className="admin-statistics__toolbar">
          <label className="admin-statistics__field">
            {t("statistics.team")}
            <select
              value={teamId}
              disabled={!teamsQuery.data}
              onChange={(event) => {
                setTeamSelection(event.target.value);
              }}
            >
              <option value="">{t("statistics.allTeams")}</option>
              {teams.map(({ id, name }) => {
                return (
                  <option key={id ?? ""} value={id ?? ""}>
                    {name}
                  </option>
                );
              })}
            </select>
          </label>
          {tab === "statistics" && !!services?.length && (
            <label className="admin-statistics__field">
              {t("statistics.service")}
              <select
                value={serviceId ?? ""}
                onChange={(event) => {
                  setServiceSelection(event.target.value);
                }}
              >
                <option value="">{t("statistics.allServices")}</option>
                {services.map(({ id, name }) => {
                  return (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  );
                })}
              </select>
            </label>
          )}
        </div>
        {teamsQuery.isPending && <p role="status">{t("common.loadingData")}</p>}
        {teamsQuery.isError && <p role="alert">{t("entities.loadError")}</p>}
        {teamsQuery.isSuccess && !teams.length && (
          <p role="status">{t("checkerStatus.noTeams")}</p>
        )}
        <TabsContent value="statistics" className="admin-statistics__tab-panel">
          {!teamId && <TeamRecentCaptures serviceId={serviceId} />}
          <TeamServiceStatistics teamId={teamId} serviceId={serviceId} />
          {teamId &&
            (serviceId ? (
              <ServiceCheckerSummary
                key={`${generation}:${teamId}:${serviceId}`}
                teamId={teamId}
                taskId={serviceId}
              />
            ) : (
              <TeamRoundHistory
                key={`${generation}:${teamId}`}
                teamId={teamId}
                publishedRound={publishedRound}
                generation={generation}
              />
            ))}
        </TabsContent>
        <TabsContent value="events" className="admin-statistics__tab-panel">
          <TeamStatisticsEvents teamId={teamId || undefined} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
