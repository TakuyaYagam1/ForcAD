import { brand } from "@/app/config/brand";
import { useScoreboardStandings } from "@/entities/live-scoreboard/model/useScoreboardStandings";
import { useScoreboardStore, type ScoreboardTeam } from "@/entities/scoreboard/model/store";
import {
  resolveTeamFlagInfo,
  type TeamFlagInfo,
} from "@/shared/lib/teamCountry";
import { useViewportAnimations } from "@/shared/lib/useViewportAnimations";
import { ScoreValue } from "@/shared/ui/brand/ScoreValue";
import { TeamAvatar } from "@/shared/ui/brand/TeamAvatar";
import { WavingSilkFlag } from "@/shared/ui/brand/WavingSilkFlag";
import { ArrowUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatScore } from "@/shared/lib/formatScore";
import { useRef } from "react";
import { Link } from "react-router-dom";
import { TeamRankMotion } from "./TeamRankMotion";
import "./TeamsPage.css";

function TeamCard({
  team,
  rank,
  flagInfo,
}: {
  team: ScoreboardTeam;
  rank: number;
  flagInfo: TeamFlagInfo | null;
}) {
  const { t } = useTranslation("public");
  const podium = rank >= 1 && rank <= 3;
  const formattedRank = formatScore(rank);
  const cardClasses = [
    "team-card",
    podium ? "team-card--podium" : "",
    flagInfo ? "team-card--has-flag" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Link
      to={`/team/${team.id}`}
      className={cardClasses}
      data-team-id={team.id}
      data-rank={rank}
    >
      {flagInfo && (
        <WavingSilkFlag
          src={flagInfo.url}
          variant="card"
          phase={Number.parseInt(team.id.slice(-4), 16) / 0x10000 * 2 * Math.PI}
          tilt={-0.08}
          className="team-card-flag"
        />
      )}

      {podium ? (
        <div className="team-podium-copy">
          {!flagInfo && <TeamAvatar name={team.name} src={team.logo_path} />}
          <h2>{team.name}</h2>
          <span className="team-ip">{team.ip}</span>
          <span className="team-podium-place">
            {t("teams.podiumPlace", {
              rank: formattedRank,
            })}
          </span>
        </div>
      ) : (
        <>
          <span className="team-card-place">
            {t("teams.podiumPlace", {
              rank: formattedRank,
            })}
          </span>
          <div className="team-card-top">
            {!flagInfo && <TeamAvatar name={team.name} src={team.logo_path} />}
            <div>
              <h2>{team.name}</h2>
              <span className="team-ip">{team.ip}</span>
            </div>
          </div>
        </>
      )}

      <div className="team-card-bottom">
        <div>
          <small>{t("teams.score")}</small>
          <ScoreValue value={team.score ?? 0} />
        </div>
        <span className="text-link">
          {t("teams.profile")} <ArrowUpRight size={16} />
        </span>
      </div>
    </Link>
  );
}

export function TeamsPage() {
  const { t } = useTranslation("public");
  const leadersRef = useRef<HTMLElement>(null);
  const { teams } = useScoreboardStandings();
  const generation = useScoreboardStore((state) => state.generation);
  const npcTeams = useScoreboardStore((state) => state.npcTeams);
  const ranked = (teams ?? []).map((team, index) => {
    return {
      team,
      rank: index + 1,
      flagInfo: resolveTeamFlagInfo(team, brand.countryNames),
    };
  });
  const leaders = ranked.slice(0, 3);
  const others = ranked.slice(3);
  useViewportAnimations(leadersRef, leaders.length > 0);

  return (
    <TeamRankMotion teams={teams} generation={generation}>
      <h1 className="sr-only">{t("teams.leaders")}</h1>
      {npcTeams.length > 0 && (
        <section className="teams-test-target" aria-label={t("teams.testTarget")}>
          <div className="section-heading">
            <h2>{t("teams.testTarget")}</h2>
            <p>{t("teams.testTargetDescription")}</p>
          </div>
          <div className="teams-grid">
            {npcTeams.map((team) => (
              <article className="team-card" key={team.id}>
                <div className="team-card-top">
                  <TeamAvatar name={team.name} src={team.logo_path} />
                  <div>
                    <h2>{team.name}</h2>
                    <span className="team-ip">{team.ip}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
      {ranked.length ? (
        <>
          {leaders.length > 0 && (
            <section
              ref={leadersRef}
              data-viewport-animation="running"
              className="teams-leaders"
              aria-label={t("teams.leaders")}
            >
              <div className="teams-podium">
                {leaders.map(({ team, rank, flagInfo }) => {
                  return (
                    <TeamCard
                      key={team.id}
                      team={team}
                      rank={rank}
                      flagInfo={flagInfo}
                    />
                  );
                })}
              </div>
            </section>
          )}

          {others.length > 0 && (
            <section
              className="teams-roster"
              aria-label={t("teams.rosterLabel")}
            >
              {leaders.length > 0 && (
                <div className="section-heading">
                  <h2>{t("teams.otherTeams")}</h2>
                </div>
              )}
              <div className="teams-grid">
                {others.map(({ team, rank, flagInfo }) => {
                  return (
                    <TeamCard
                      key={team.id}
                      team={team}
                      rank={rank}
                      flagInfo={flagInfo}
                    />
                  );
                })}
              </div>
            </section>
          )}
        </>
      ) : (
        <div className="empty-state mt-5">
          <h2>{t("teams.waitingTitle")}</h2>
          <p>{t("teams.waitingDescription")}</p>
        </div>
      )}
    </TeamRankMotion>
  );
}
