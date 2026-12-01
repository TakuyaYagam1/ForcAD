import { useLiveScoreboardStore } from "@/entities/live-scoreboard/model/store";
import { EventItem } from "@/shared/ui/brand/RecentEvents";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

const RECENT_CAPTURE_COUNT = 5;

export function TeamRecentCaptures({ serviceId }: {
  serviceId?: string;
}) {
  const { t } = useTranslation(["admin", "common"]);
  const events = useLiveScoreboardStore((state) => {
    return state.events;
  });
  const error = useLiveScoreboardStore((state) => {
    return state.error;
  });
  const captures = useMemo(() => {
    return events.filter((event) => {
      return event.kind === "flag_stolen" && (!serviceId || event.taskId === serviceId);
    }).slice(0, RECENT_CAPTURE_COUNT);
  }, [events, serviceId]);

  return (
    <details className="admin-statistics__recent-captures">
      <summary>{t("statistics.recentCaptures")}</summary>
      <p className="admin-statistics__hint">{t("statistics.recentCapturesHint")}</p>
      {error && <p role="status">{t("statistics.eventsReconnecting")}</p>}
      <div
        className="admin-statistics__history"
        role="region"
        aria-label={t("statistics.recentCaptures")}
        tabIndex={0}
      >
        {captures.length ? (
          <ul className="events-list">
            {captures.map((event) => {
              return <EventItem key={event.id} event={event} />;
            })}
          </ul>
        ) : (
          <p role="status">{t("statistics.noRecentCaptures")}</p>
        )}
      </div>
    </details>
  );
}

export function TeamStatisticsEvents({ teamId }: {
  teamId?: string;
}) {
  const { t } = useTranslation(["admin", "common"]);
  const events = useLiveScoreboardStore((state) => {
    return state.events;
  });
  const error = useLiveScoreboardStore((state) => {
    return state.error;
  });
  const visibleEvents = useMemo(() => {
    if (!teamId) {
      return events;
    }

    return events.filter((event) => {
      return event.kind !== "admin_message" &&
        (event.attackerId === teamId || event.victimId === teamId);
    });
  }, [events, teamId]);

  return (
    <>
      <p className="admin-statistics__hint">{t("statistics.eventsHint")}</p>
      {error && <p role="status">{t("statistics.eventsReconnecting")}</p>}
      <div
        className="admin-statistics__history admin-statistics__events"
        role="region"
        aria-label={t("statistics.eventsRegion")}
        tabIndex={0}
      >
        {visibleEvents.length ? (
          <ul className="events-list">
            {visibleEvents.map((event) => {
              return <EventItem key={event.id} event={event} />;
            })}
          </ul>
        ) : (
          <p role="status">{t("statistics.noEvents")}</p>
        )}
      </div>
    </>
  );
}
