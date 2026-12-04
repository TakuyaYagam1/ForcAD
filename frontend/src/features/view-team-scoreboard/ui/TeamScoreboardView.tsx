import { brand } from "@/app/config/brand";
import { useScoreboardStandings } from "@/entities/live-scoreboard/model/useScoreboardStandings";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import type { Task } from "@/entities/task/model/types";
import { ServiceCheckerSummary } from "@/features/view-checker-status/ui/ServiceCheckerSummary";
import { ServiceVizCarousel } from "@/features/view-team-scoreboard/ui/ServiceVizCarousel";
import { getLocale } from "@/shared/i18n";
import { formatScore } from "@/shared/lib/formatScore";
import { getCombinedSlaPercent } from "@/shared/lib/sla";
import {
  resolveTeamFlagInfo,
} from "@/shared/lib/teamCountry";
import { useViewportAnimations } from "@/shared/lib/useViewportAnimations";
import { normalizeUuid } from "@/shared/lib/uuid";
import { ScoreValue } from "@/shared/ui/brand/ScoreValue";
import { ServiceCell } from "@/shared/ui/brand/ServiceCell";
import { StatCard } from "@/shared/ui/brand/StatCard";
import { TeamAvatar } from "@/shared/ui/brand/TeamAvatar";
import { WavingSilkFlag } from "@/shared/ui/brand/WavingSilkFlag";
import { AlertCircle, ArrowLeft } from "lucide-react";
import type { CSSProperties } from "react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";

const EMPTY_TASKS: Task[] = [];

export function TeamScoreboardView() {
  const { t } = useTranslation("public");
  const locale = getLocale();
  const formatNumber = new Intl.NumberFormat(locale).format;
  const heroRef = useRef<HTMLDivElement>(null);
  const { teamId: rawTeamId } = useParams();
  const teamId = normalizeUuid(rawTeamId) ?? null;
  const invalid = teamId === null;

  const { teams, teamTasks } = useScoreboardStandings();
  const tasks = useScoreboardStore((state) => state.tasks) ?? EMPTY_TASKS;
  const current = teamTasks ?? [];

  const team = teams?.find((item) => {
    return item.id === teamId;
  });
  const flagInfo = team ? resolveTeamFlagInfo(team, brand.countryNames) : null;
  useViewportAnimations(heroRef, team?.id);

  const values = current.filter((item) => {
    return item.teamId === teamId;
  });
  const place = teams?.findIndex((item) => {
    return item.id === teamId;
  });

  const sla = getCombinedSlaPercent(
    values.filter(({ sla: serviceSla }) => {
      return serviceSla !== null;
    }),
  );

  const stolen = values.reduce((sum, value) => {
    return sum + value.stolen;
  }, 0);
  const lost = values.reduce((sum, value) => {
    return sum + value.lost;
  }, 0);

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

  const serviceGridStyle = {
    "--service-count": Math.max(1, tasks.length),
  } as CSSProperties;

  return (
    <div className="team-page">
      <div
        ref={heroRef}
        className={`team-hero${flagInfo ? " team-hero--has-flag" : ""}`}
        data-viewport-animation="running"
      >
        {flagInfo && (
          <WavingSilkFlag
            src={flagInfo.url}
            variant="hero"
            tilt={-0.09}
            className="team-hero-flag"
          />
        )}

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

      <div className="team-content-grid team-content-grid--full">
        <div className="team-content-main">
          <section className="team-panel services-panel">
            <div className="section-heading">
              <h2>{t("teamScoreboard.servicesTitle")}</h2>
            </div>

            <div className="services-grid" style={serviceGridStyle}>
              {(tasks ?? []).map((task) => {
                const value = values.find((item) => {
                  return item.taskId === task.id;
                });

                return (
                  <div className="service-card" key={task.id}>
                    <div className="service-card-copy">
                      <div className="service-card-header">
                        <span>{task.name}</span>
                      </div>

                      <ServiceCell name={task.name} value={value}>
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

          <ServiceVizCarousel
            tasks={tasks}
            values={values}
            teamName={team.name}
            teamIp={team.ip}
            teamFlagUrl={flagInfo?.url ?? null}
          />
        </div>
      </div>
    </div>
  );
}
