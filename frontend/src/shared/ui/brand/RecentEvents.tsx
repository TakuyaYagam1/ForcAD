import { brand } from "@/app/config/brand";
import { ArrowRight, ArrowUpRight, Droplet } from "lucide-react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  useLiveScoreboardStore,
  type LiveEvent,
} from "@/entities/live-scoreboard/model/store";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { AnnouncementContent } from "./AnnouncementContent";
import { TeamAvatar } from "./TeamAvatar";
import { formatScore } from "@/shared/lib/formatScore";
import {
  resolveTeamFlagInfo,
} from "@/shared/lib/teamCountry";
import { getLocale } from "@/shared/i18n";

function EventTeamBadge({
  name,
  logoPath,
  flagUrl,
  size = "inline",
}: {
  name: string;
  logoPath?: string;
  flagUrl?: string;
  size?: "inline" | "compact";
}) {
  if (flagUrl) {
    return (
      <span
        className={`event-flag-badge event-flag-badge--${size}`}
        aria-hidden="true"
      >
        <img src={flagUrl} alt="" loading="lazy" />
      </span>
    );
  }

  return <TeamAvatar name={name} src={logoPath} size="small" />;
}

export function EventItem({
  event,
  compact = false,
  isFirstBlood = false,
}: {
  event: LiveEvent;
  compact?: boolean;
  isFirstBlood?: boolean;
}) {
  const { t } = useTranslation("common");
  const teams = useScoreboardStore((state) => state.teams);
  const timestamp = new Date(event.ts);

  if (event.kind === "admin_message") {
    return (
      <li className={`event-item event-item--announcement${compact ? " event-item--compact" : ""}`}>
        <time dateTime={timestamp.toISOString()}>
          {timestamp.toLocaleTimeString(getLocale(), {
            hour: "2-digit",
            minute: "2-digit",
            second: compact ? undefined : "2-digit",
          })}
        </time>
        <AnnouncementContent
          title={event.title}
          markdown={event.markdown}
          author={event.author}
        />
      </li>
    );
  }

  const attacker = teams?.find((team) => team.id === event.attackerId);
  const victim = teams?.find((team) => team.id === event.victimId);
  const attackerFlag = resolveTeamFlagInfo(
    attacker ?? {
      name: event.attackerName,
    },
    brand.countryNames,
  );
  const victimFlag = resolveTeamFlagInfo(
    victim ?? {
      name: event.victimName,
    },
    brand.countryNames,
  );
  const delta = event.delta;
  let roundSummary: string;

  if (event.captureRound === event.flagRound) {
    roundSummary = t("events.sameRound", {
      round: event.flagRound,
    });
  } else if (event.captureRound === undefined) {
    roundSummary = t("events.unknownCaptureRound", {
      flagRound: event.flagRound,
    });
  } else {
    roundSummary = t("events.differentRounds", {
      flagRound: event.flagRound,
      captureRound: event.captureRound,
    });
  }

  if (compact) {
    return (
      <li className="event-item event-item--compact">
        <time dateTime={timestamp.toISOString()}>
          {timestamp.toLocaleTimeString(getLocale(), {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </time>
        <div className="event-avatars">
          <Link
            to={`/team/${event.attackerId}`}
            aria-label={t("team.linkLabel", {
              name: event.attackerName,
            })}
          >
            <EventTeamBadge
              name={event.attackerName}
              logoPath={attacker?.logo_path}
              flagUrl={attackerFlag?.url}
              size="compact"
            />
          </Link>
          <ArrowRight size={16} aria-label={t("events.capturedFrom")} />
          <Link
            to={`/team/${event.victimId}`}
            aria-label={t("team.linkLabel", {
              name: event.victimName,
            })}
          >
            <EventTeamBadge
              name={event.victimName}
              logoPath={victim?.logo_path}
              flagUrl={victimFlag?.url}
              size="compact"
            />
          </Link>
        </div>
        <div className="event-description">
          <div className="event-names">
            <Link to={`/team/${event.attackerId}`}>{event.attackerName}</Link>
            <ArrowRight size={16} />
            <Link to={`/team/${event.victimId}`}>{event.victimName}</Link>
          </div>
          <div className="event-details">
            <span className="event-service">{event.taskName}</span>
            {delta !== undefined && (
              <span className={`event-gain ${delta < 0 ? "event-gain--negative" : ""}`}>
                {delta >= 0 ? "+" : ""}
                {formatScore(delta)}
              </span>
            )}
          </div>
          <small className="event-rounds">{roundSummary}</small>
        </div>
      </li>
    );
  }

  return (
    <li className="event-item event-item--full">
      <time dateTime={timestamp.toISOString()}>
        {timestamp.toLocaleTimeString(getLocale(), {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })}
      </time>
      <p className="event-sentence">
        {t("events.captureLead")}{" "}
        <Link className="event-team" to={`/team/${event.attackerId}`}>
          <EventTeamBadge
            name={event.attackerName}
            logoPath={attacker?.logo_path}
            flagUrl={attackerFlag?.url}
            size="inline"
          />
          <span className="event-team-name">{event.attackerName}</span>
        </Link>{" "}
        {t("events.capturedFrom")}{" "}
        <Link className="event-team" to={`/team/${event.victimId}`}>
          <EventTeamBadge
            name={event.victimName}
            logoPath={victim?.logo_path}
            flagUrl={victimFlag?.url}
            size="inline"
          />
          <span className="event-team-name">{event.victimName}</span>
        </Link>{" "}
        {t("events.onService")}{" "}
        <strong>{event.taskName}</strong>
        {isFirstBlood && (
          <span
            className="event-first-blood-icon"
            title={t("service.firstBlood")}
            aria-label={t("service.firstBlood")}
          >
            <Droplet size={13} fill="currentColor" aria-hidden="true" />
          </span>
        )}
        {delta !== undefined && (
          <>
            {" "}
            {t("events.earned")}{" "}
            <span className={delta < 0 ? "event-points event-points--negative" : "event-points"}>
              {delta >= 0 ? "+" : ""}
              {formatScore(delta)} FP
            </span>
          </>
        )}
        <small className="event-rounds">{roundSummary}</small>
      </p>
    </li>
  );
}

export function RecentEvents({ teamId }: {
  teamId?: string
}) {
  const { t } = useTranslation("common");
  const events = useLiveScoreboardStore((state) => {
    return state.events
  });
  const selected = (
    teamId === undefined
      ? events
      : events.filter(
        (event) => {
          return event.kind === "admin_message" ||
            event.attackerId === teamId ||
            event.victimId === teamId
        },
      )
  ).slice(0, 3);
  return (
    <section
      className={`recent-events ${teamId === undefined ? "recent-events--strip" : "recent-events--team team-panel"}`}
    >
      <div className="section-heading">
        <h2>{teamId === undefined ? t("events.latest") : t("events.team")}</h2>
        <Link to="/live" className="text-link">
          {t("events.all")} <ArrowUpRight size={15} />
        </Link>
      </div>
      {selected.length ? (
        <ul className="recent-events-grid">
          {selected.map((event) => {
            return (
              <EventItem key={event.id} event={event} compact />
            )
          })}
        </ul>
      ) : (
        <p className="quiet-empty">
          {t("events.empty")}
        </p>
      )}
    </section>
  );
}
