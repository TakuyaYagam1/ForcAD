import { useMemo, useState } from "react";
import { Droplet, Search, WifiOff } from "lucide-react";
import { useFirstBlood } from "@/entities/live-scoreboard/api";
import type { LiveEvent } from "@/entities/live-scoreboard/model/events";
import { useLiveScoreboardStore } from "@/entities/live-scoreboard/model/store";
import { EventItem } from "@/shared/ui/brand/RecentEvents";
import { useTranslation } from "react-i18next";
import { getLocale } from "@/shared/i18n";

export function LiveScoreboardFrame() {
  const { t } = useTranslation(["public", "common"]);
  const events = useLiveScoreboardStore((state) => {
    return state.events
  });
  const error = useLiveScoreboardStore((state) => {
    return state.error
  });
  const [filter, setFilter] = useState("");
  const locale = getLocale();
  const query = filter.trim().toLocaleLowerCase(locale);
  const firstBlood = useFirstBlood();
  const firstBloodIds = useMemo(() => {
    return new Set(firstBlood?.map(({ id }) => {
      return id;
    }));
  }, [firstBlood]);
  const matches = (event: LiveEvent) => {
    const text = event.kind === "admin_message"
      ? `${event.title} ${event.markdown} ${event.author ?? ""}`
      : `${event.attackerName} ${event.victimName} ${event.taskName}`;
    return text.toLocaleLowerCase(locale).includes(query);
  };
  const pinned = firstBlood?.filter(matches);
  const filtered = events.filter((event) => {
    return !firstBloodIds.has(event.id) && matches(event);
  });
  return (
    <div className="w-full">
      <h1 className="sr-only">{t("liveScoreboard.title")}</h1>
      {error && (
        <div className="notice" role="status">
          <WifiOff size={16} />
          {t("liveScoreboard.reconnecting")}
        </div>
      )}
      <div className="events-toolbar">
        <label className="search-field">
          <Search size={17} />
          <input
            type="search"
            aria-label={t("liveScoreboard.searchLabel")}
            value={filter}
            onChange={(event) => {
              return setFilter(event.target.value)
            }}
            placeholder={t("liveScoreboard.searchPlaceholder")}
          />
        </label>
      </div>
      {!!pinned?.length && (
        <section className="first-blood-events" aria-labelledby="first-blood-title">
          <h2 id="first-blood-title">
            <Droplet size={17} fill="currentColor" aria-hidden="true" />
            {t("common:service.firstBlood")}
          </h2>
          <ul className="events-list">
            {pinned.map((event) => {
              return <EventItem key={event.id} event={event} />;
            })}
          </ul>
        </section>
      )}
      {filtered.length ? (
        <section aria-label={t("liveScoreboard.recentCompetitionEvents")}>
          <ul className="events-list">
            {filtered.map((event) => {
              return <EventItem key={event.id} event={event} />;
            })}
          </ul>
        </section>
      ) : !pinned?.length && (
        <div className="empty-state mt-5">
          <h2>
            {query
              ? t("liveScoreboard.notFoundTitle")
              : t("liveScoreboard.quietTitle")}
          </h2>
          <p>
            {query
              ? t("liveScoreboard.notFoundDescription")
              : t("liveScoreboard.quietDescription")}
          </p>
        </div>
      )}
      <p className="table-hint">
        {t("liveScoreboard.historyHint")}
      </p>
    </div>
  );
}
