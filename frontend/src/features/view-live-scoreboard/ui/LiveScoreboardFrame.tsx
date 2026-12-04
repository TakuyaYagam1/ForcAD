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
  const [onlyFirstBlood, setOnlyFirstBlood] = useState(false);
  const locale = getLocale();
  const query = filter.trim().toLocaleLowerCase(locale);
  const firstBlood = useFirstBlood();
  const firstBloodIds = useMemo(() => {
    return new Set(
      firstBlood?.map(({ id }) => {
        return id;
      }),
    );
  }, [firstBlood]);
  const matches = (event: LiveEvent) => {
    const text =
      event.kind === "admin_message"
        ? `${event.title} ${event.markdown} ${event.author ?? ""}`
        : `${event.attackerName} ${event.victimName} ${event.taskName}`;

    return text.toLocaleLowerCase(locale).includes(query);
  };
  const firstBloodMatches = onlyFirstBlood ? (firstBlood?.filter(matches) ?? []) : [];
  const filtered = onlyFirstBlood ? [] : events.filter(matches);
  const firstBloodCount = firstBlood?.length ?? 0;
  const hasVisibleEvents = onlyFirstBlood
    ? firstBloodMatches.length > 0
    : filtered.length > 0;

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
              return setFilter(event.target.value);
            }}
            placeholder={t("liveScoreboard.searchPlaceholder")}
          />
        </label>
        <button
          type="button"
          className={`events-filter-btn${onlyFirstBlood ? " is-active" : ""}`}
          aria-pressed={onlyFirstBlood}
          onClick={() => {
            return setOnlyFirstBlood((prev) => !prev);
          }}
        >
          <Droplet size={15} fill="currentColor" aria-hidden="true" />
          <span>{t("liveScoreboard.onlyFirstBlood")}</span>
          {firstBloodCount > 0 && (
            <span className="events-filter-count">{firstBloodCount}</span>
          )}
        </button>
      </div>
      {onlyFirstBlood && firstBloodMatches.length > 0 && (
        <section
          className="first-blood-events"
          aria-labelledby="first-blood-title"
        >
          <h2 id="first-blood-title">
            <Droplet size={17} fill="currentColor" aria-hidden="true" />
            {t("common:service.firstBlood")}
          </h2>
          <ul className="events-list">
            {firstBloodMatches.map((event) => {
              return <EventItem key={event.id} event={event} />;
            })}
          </ul>
        </section>
      )}
      {!onlyFirstBlood && filtered.length > 0 && (
        <section aria-label={t("liveScoreboard.recentCompetitionEvents")}>
          <ul className="events-list">
            {filtered.map((event) => {
              return (
                <EventItem
                  key={event.id}
                  event={event}
                  isFirstBlood={firstBloodIds.has(event.id)}
                />
              );
            })}
          </ul>
        </section>
      )}
      {!hasVisibleEvents && (
        <div className="empty-state mt-5">
          <h2>
            {query
              ? t("liveScoreboard.notFoundTitle")
              : onlyFirstBlood
                ? t("liveScoreboard.noFirstBloodTitle")
                : t("liveScoreboard.quietTitle")}
          </h2>
          <p>
            {query
              ? t("liveScoreboard.notFoundDescription")
              : onlyFirstBlood
                ? t("liveScoreboard.noFirstBloodDescription")
                : t("liveScoreboard.quietDescription")}
          </p>
        </div>
      )}
      {!onlyFirstBlood && (
        <p className="table-hint">{t("liveScoreboard.historyHint")}</p>
      )}
    </div>
  );
}
