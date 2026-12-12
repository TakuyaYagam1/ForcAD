import { CHECKER_FAILED_LABEL } from "@/features/view-team-scoreboard/lib/serviceVizRenderer";
import { serviceClipKey } from "@/features/view-team-scoreboard/lib/serviceClips";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { brand } from "@/app/config/brand";
import { DEMO_MODE } from "@/app/demo/mode";
import { useFirstBlood } from "@/entities/live-scoreboard/api";
import type { FlagLiveEvent } from "@/entities/live-scoreboard/model/events";
import { useScoreboardStandings } from "@/entities/live-scoreboard/model/useScoreboardStandings";
import { useLiveScoreboardStore } from "@/entities/live-scoreboard/model/store";
import { useScoreboardStore, type ScoreboardTeam } from "@/entities/scoreboard/model/store";
import { STATUS_META_BY_CODE } from "@/shared/config/statuses";
import { formatScore } from "@/shared/lib/formatScore";
import { gameStatusLabel } from "@/shared/lib/gameStatus";
import { isMotionAllowed } from "@/shared/lib/motionPreference";
import { getCombinedSlaPercent } from "@/shared/lib/sla";
import { TeamAvatar } from "@/shared/ui/brand/TeamAvatar";
import { useAnimatedScore } from "@/shared/ui/brand/useAnimatedScore";
import {
  sceneForScreen,
  parseScreenId,
  spotlightOrder,
  teamIndexForFilm,
  teamIndexForTime,
} from "../model/screenCycle";
import type { ScreenFrameSource } from "../model/screenFrame";
import { useScreenLayout } from "../model/useScreenLayout";
import { ScreenArt } from "./ScreenArt";
import "./live-screen.css";

type ScreenFormat = "widescreen" | "ultrawide" | "portrait" | "totem";

function classifyFormat(width: number, height: number): ScreenFormat {
  if (!width || !height) {
    return "widescreen";
  }

  const ratio = width / height;
  if (ratio > 2.45) {
    return "ultrawide";
  }

  if (ratio < 0.45) {
    return "totem";
  }

  if (ratio < 1.35) {
    return "portrait";
  }

  return "widescreen";
}

function statusKey(label: string | undefined): string {
  switch (label) {
    case "UP":
      return "up";
    case "MUMBLE":
      return "mumble";
    case "CORRUPT":
      return "corrupt";
    case "DOWN":
      return "down";
    case CHECKER_FAILED_LABEL:
      return "check-failed";
    default:
      return "no-data";
  }
}

function useScreenClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: number;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      timer = window.setTimeout(tick, 250 - current % 250);
    };
    const sync = () => {
      window.clearTimeout(timer);
      tick();
    };
    tick();
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return now;
}

function TeamFlag({ team }: {
  team: ScoreboardTeam;
}) {
  return <TeamAvatar name={team.name} src={team.logo_path ?? undefined} countryMode={brand.countryNames} showFallbackIcon decorative />;
}

function Points({ score, generation }: {
  score: number;
  generation: number;
}) {
  const scoreRef = useAnimatedScore<HTMLSpanElement>(score, 100, generation);
  const deltaRef = useRef<HTMLSpanElement>(null);
  const previous = useRef({
    score,
    generation,
  });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = {
      score,
      generation,
    };
    const delta = Math.round((score - before.score) * 100) / 100;
    const element = deltaRef.current;
    if (!element || !delta || before.generation !== generation || document.visibilityState === "hidden") {
      return;
    }

    element.textContent = delta > 0 ? `+${formatScore(delta)}` : formatScore(delta);
    element.dataset.direction = delta > 0 ? "up" : "down";
    const moving = isMotionAllowed(window.matchMedia("(prefers-reduced-motion: reduce)")) &&
      document.documentElement.dataset.motion !== "off";
    const animation = element.animate([
      {
        opacity: 1,
        transform: "translateY(0)",
      },
      {
        opacity: 1,
        transform: "translateY(0)",
        offset: 0.7,
      },
      {
        opacity: 0,
        transform: moving ? "translateY(-0.45em)" : "translateY(0)",
      },
    ], {
      duration: 1_500,
    });
    return () => animation.cancel();
  }, [score, generation]);
  return (
    <span className="screen-points">
      <span ref={scoreRef}>{formatScore(score)}</span>
      <span aria-hidden="true" ref={deltaRef} className="screen-points__delta" />
    </span>
  );
}

function LiveScreen({ screen }: {
  screen: bigint;
}) {
  const { t } = useTranslation(["public", "common"]);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const now = useScreenClock();
  const { ref, width, height } = useScreenLayout<HTMLElement>();
  const standings = useScoreboardStandings();
  const game = useScoreboardStore(useShallow((state) => ({
    round: state.runtimeRound ?? state.round,
    roundStart: state.currentRoundStart,
    roundLimit: state.roundLimit,
    roundTime: state.roundTime,
    phase: state.phase,
    waiting: state.roundWaiting,
    pausedAt: state.pausedAt,
    pausedSeconds: state.pausedSeconds,
    connected: state.connected,
    generation: state.generation,
    ready: state.publishedGeneration === state.generation && !state.resetPending,
    tasks: state.tasks,
  })));
  const firstBlood = useFirstBlood(screen !== 1n);
  const events = useLiveScoreboardStore((state) => state.events);
  const teams = game.ready ? standings.teams : null;
  const cells = game.ready ? standings.teamTasks : null;
  const tasks = game.ready ? game.tasks : null;
  const selectedTeam = screen === 1n ? teams?.find((team) => team.id === params.get("team")) : undefined;
  const scene = selectedTeam ? "spotlight" : sceneForScreen(screen);
  const standalone = scene === "carousel" || scene === "flags";

  useEffect(() => {
    const goBack = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented || document.fullscreenElement) {
        return;
      }

      event.preventDefault();
      if (window.history.state?.idx > 0) {
        void navigate(-1);
      } else {
        void navigate("/", {
          replace: true
        });
      }
    };
    window.addEventListener("keydown", goBack);
    return () => window.removeEventListener("keydown", goBack);
  }, [navigate]);

  const selectTeam = (teamId: string) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete("view");
      next.set("team", teamId);
      return next;
    });
  };

  const spotlightRoster = useMemo(
    () => teams?.map((team) => ({
      team,
      order: spotlightOrder(team.id),
    })).sort((a, b) => a.order - b.order || a.team.id.localeCompare(b.team.id)).map(({ team }) => team) ?? [],
    [teams],
  );

  const [filmSlot, setFilmSlot] = useState(0);
  const nextFilm = useCallback(() => setFilmSlot(slot => slot + 1), []);
  const filmRotation = scene === "services" && tasks?.some(task => serviceClipKey(task.name, "UP", DEMO_MODE));
  const focusedTeam = selectedTeam ?? (scene === "services" && spotlightRoster.length
    ? spotlightRoster[filmRotation && tasks
      ? teamIndexForFilm(screen, filmSlot, spotlightRoster.length, tasks.length)
      : teamIndexForTime(screen, now, spotlightRoster.length)]
    : undefined);

  const teamServices = focusedTeam ? cells?.filter((cell) => cell.teamId === focusedTeam.id) ?? [] : [];
  const teamServiceById = new Map(teamServices.map((cell) => [cell.taskId, cell]));

  const observedSla = getCombinedSlaPercent(teamServices.filter((cell) => cell.checks > 0));
  const finishingTime = game.phase === "paused" && game.pausedAt !== null ? game.pausedAt : now / 1_000;
  const hasClock = (game.phase === "running" || game.phase === "paused") && game.roundStart !== null && game.roundTime !== null;
  const seconds = hasClock
    ? Math.max(0, Math.ceil(game.roundTime! - Math.max(0, finishingTime - game.roundStart! - game.pausedSeconds)))
    : null;
  const clock = seconds === null ? "–:––" : `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  const status = game.waiting ? t("scoreboard.round.waitingResults") : gameStatusLabel(game.phase);
  const title = t(scene === "flags" ? "screens.flagRing" : `screens.${scene}`);
  const round = game.round > 0 ? `${game.round}${game.roundLimit ? ` / ${game.roundLimit}` : ""}` : "–";
  const connection = DEMO_MODE ? t("screens.demo") : game.connected ? t("screens.live") : t("screens.reconnecting");

  const artSource = useMemo<ScreenFrameSource>(() => ({
    teams: teams ?? [],
    tasks: tasks ?? [],
    cells: cells ?? [],
    events,
    firstBlood,
    countryMode: brand.countryNames,
    round: game.round,
    roundLimit: game.roundLimit,
    roundStart: game.roundStart,
    roundTime: game.roundTime,
    pausedAt: game.phase === "paused" ? game.pausedAt : null,
    pausedSeconds: game.pausedSeconds,
    ticking: game.phase === "running" || game.phase === "paused",
  }), [teams, tasks, cells, events, firstBlood, game.round, game.roundLimit, game.roundStart,
    game.roundTime, game.pausedAt, game.pausedSeconds, game.phase]);

  const recentCaptures = useMemo(
    () => events
      .filter((event): event is FlagLiveEvent =>
        event.kind === "flag_stolen" &&
        event.attackerId !== event.victimId &&
        event.ts <= now + 1_000)
      .slice(0, 8),
    [events, now],
  );

  const capture = scene !== "carousel" ? recentCaptures.find((event) =>
    now - event.ts < 5_000 &&
    teams?.some((team) => team.id === event.attackerId) === true &&
    teams?.some((team) => team.id === event.victimId) === true &&
    tasks?.some((task) => task.id === event.taskId) === true &&
    (!focusedTeam || event.attackerId === focusedTeam.id || event.victimId === focusedTeam.id)) : undefined;

  const format = classifyFormat(width, height);
  const artOnly = standalone || (format === "widescreen" && !!teams?.length);
  const artLabel = focusedTeam ? `${title}: ${focusedTeam.name}` : title;
  const artProps = {
    scene,
    generation: game.generation,
    source: artSource,
    label: artLabel,
    capture,
    focusedTeamId: focusedTeam?.id,
    onSelectTeam: selectTeam,
    onAdvance: filmRotation ? nextFilm : undefined,
  } as const;

  const ultrawideCols = Math.min(6, Math.max(1, Math.ceil((teams?.length ?? 0) / 2)));

  const renderStandingsRows = (list: readonly ScoreboardTeam[], style?: CSSProperties) => (
    <ol
      className="screen-standings-list"
      aria-label={t("screens.standings")}
      style={{
        "--standings-count": list.length,
        "--standings-rows": Math.max(1, Math.ceil(list.length / 2)),
        ...style,
      } as CSSProperties}
    >
      {list.map((team, index) => {
        const rank = index + 1;
        return (
          <li key={team.id}>
            <button type="button" className="screen-board__row" data-podium={rank === 1}
              aria-label={t("screens.openTeam", {
                team: team.name
              })}
              onClick={() => selectTeam(team.id)}>
              <span className="screen-board__rank">{String(rank).padStart(2, "0")}</span>
              <TeamFlag team={team} />
              <strong title={team.name}>{team.name}</strong>
              <Points score={team.score ?? 0} generation={game.generation} />
            </button>
          </li>
        );
      })}
    </ol>
  );

  const renderRecentFeed = (limit: number) => {
    const items = recentCaptures.slice(0, limit);
    return (
      <div className="screen-feed">
        <div className="screen-panel__head">
          <span>{t("screens.liveFeed")}</span>
          <span>{items.length ? `${items.length}` : "–"}</span>
        </div>
        {items.length ? (
          <ul className="screen-feed__list">
            {items.map((ev) => (
              <li key={ev.id} className="screen-feed__item">
                <strong title={ev.attackerName}>{ev.attackerName}</strong>
                <span className="screen-feed__arrow" aria-hidden="true">←</span>
                <span className="screen-feed__victim" title={ev.victimName}>{ev.victimName}</span>
                <span className="screen-feed__task">{ev.taskName}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="screen-panel__muted">{t("liveScoreboard.quietTitle")}</p>
        )}
      </div>
    );
  };

  const renderTeamProfile = (compact: boolean) => {
    if (!focusedTeam || !teams) {
      return null;
    }

    const rank = teams.findIndex((team) => team.id === focusedTeam.id) + 1;
    const stolenTotal = teamServices.reduce((total, cell) => total + cell.stolen, 0);
    const lostTotal = teamServices.reduce((total, cell) => total + cell.lost, 0);

    return (
      <div key={focusedTeam.id} className="screen-profile" data-compact={compact}>
        <div className="screen-profile__team">
          <TeamFlag team={focusedTeam} />
          <h2 title={focusedTeam.name}>{focusedTeam.name}</h2>
          <span className="screen-profile__rank">#{rank}</span>
        </div>
        <dl className="screen-profile__metrics">
          <div>
            <dt>{t("screens.totalPoints")}</dt>
            <dd><Points score={focusedTeam.score ?? 0} generation={game.generation} /></dd>
          </div>
          <div>
            <dt>SLA</dt>
            <dd>{observedSla === null ? "–" : `${formatScore(observedSla)}%`}</dd>
          </div>
          <div>
            <dt>{compact ? "FLAGS" : t("screens.flags")}</dt>
            <dd>
              {teamServices.length ? (
                <>
                  +{formatScore(stolenTotal)}{" "}
                  <span className="screen-profile__lost">−{formatScore(lostTotal)}</span>
                </>
              ) : "–"}
            </dd>
          </div>
        </dl>
        <ul className="screen-service-grid" aria-label={t("screens.services")}>
          {(tasks ?? []).map((task) => {
            const cell = teamServiceById.get(task.id);
            const meta = cell && STATUS_META_BY_CODE[cell.status];
            const label = cell?.status === 110 ? CHECKER_FAILED_LABEL : meta?.label ?? "NO DATA";
            const slaPct = cell && cell.checks > 0 ? cell.sla : null;
            return (
              <li key={task.id} className="screen-service-card" data-status={statusKey(label)}>
                <div className="screen-service-card__top">
                  <strong title={task.name}>{task.name}</strong>
                  <span className="screen-status-pill" data-status={statusKey(label)}>{label}</span>
                </div>
                <div className="screen-service-card__bar">
                  <span style={{
                    width: `${slaPct ?? 0}%`
                  }} />
                </div>
                <div className="screen-service-card__meta">
                  <span>{slaPct === null ? "–" : `${formatScore(slaPct)}% SLA`}</span>
                  <span>
                    +{cell?.stolen ?? 0}
                    <em className="screen-profile__lost"> −{cell?.lost ?? 0}</em>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  return (
    <main
      ref={ref}
      className="live-screen"
      id="main-content"
      data-screen={String(screen)}
      data-scene={scene}
      data-format={format}
      data-art-only={artOnly}
    >
      <header className={artOnly || format === "ultrawide" ? "sr-only" : "screen-header"}>
        <div className="screen-brand" title={brand.subtitle}>
          <img src={brand.logo} alt="" />
          <span>{brand.name}</span>
        </div>
        <div className="screen-header__name">
          <span>{t("screens.number", {
            screen: String(screen)
          })}</span>
          <h1>{title}</h1>
        </div>
        <div className="screen-header__match">
          <span className="screen-health" data-connected={game.connected} title={status}>{connection}</span>
          <span className="screen-round">{t("screens.round")} <b>{round}</b></span>
          <time className="screen-clock" title={status} aria-label={t("screens.roundRemaining", {
            clock
          })}>{clock}</time>
        </div>
      </header>

      <section className="screen-scene" aria-label={title}>
        {!teams?.length ? (
          <p className="screen-empty">{teams ? t("scoreboard.table.noTeamsTitle") : t("scoreboard.loading")}</p>
        ) : scene === "carousel" && !tasks?.length ? (
          <p className="screen-empty">{t("screens.waitingForServices")}</p>
        ) : artOnly ? (
          <ScreenArt {...artProps} mode="full" />
        ) : format === "ultrawide" ? (
          <div className="screen-ultrawide">
            <aside className="screen-rail">
              <div className="screen-rail__brand">
                <img src={brand.logo} alt="" />
                <div>
                  <strong>{brand.name}</strong>
                  <span>{t("screens.number", {
                    screen: String(screen)
                  })} / {title}</span>
                </div>
              </div>
              <div className="screen-rail__clock">
                <time title={status} aria-label={t("screens.roundRemaining", {
                  clock
                })}>{clock}</time>
                <div>
                  <span className="screen-round">{t("screens.round")} <b>{round}</b></span>
                  <span className="screen-health" data-connected={game.connected}>{connection}</span>
                </div>
              </div>
            </aside>

            <div className="screen-ultrawide__art">
              <ScreenArt {...artProps} mode={scene === "services" ? "stage" : "radar"} />
            </div>

            <div className="screen-ultrawide__deck">
              {scene === "nations" ? (
                <div
                  className="screen-panel screen-panel--ultrawide-board"
                  data-dense-cols={ultrawideCols >= 6}
                >
                  <div className="screen-panel__head">
                    <span>{t("screens.standings")}</span>
                    <span>{teams.length}</span>
                  </div>
                  {renderStandingsRows(teams, {
                    "--ultrawide-cols": ultrawideCols,
                  } as CSSProperties)}
                </div>
              ) : (
                renderTeamProfile(true)
              )}
            </div>
          </div>
        ) : format === "totem" ? (
          <div className="screen-totem">
            <div className="screen-totem__art">
              <ScreenArt {...artProps} mode={scene === "services" ? "stage" : "radar"} />
            </div>
            <div className="screen-totem__deck">
              {scene === "nations" ? (
                <>
                  <div className="screen-panel">
                    <div className="screen-panel__head">
                      <span>{t("screens.standings")}</span>
                      <span>{t("screens.totalPoints")}</span>
                    </div>
                    {renderStandingsRows(teams)}
                  </div>
                  {renderRecentFeed(5)}
                </>
              ) : (
                <>
                  {renderTeamProfile(true)}
                  {scene === "spotlight" && renderRecentFeed(4)}
                  {scene === "spotlight" && <div className="screen-panel">
                    <div className="screen-panel__head">
                      <span>{t("screens.topStandings")}</span>
                      <span>{t("screens.totalPoints")}</span>
                    </div>
                    {renderStandingsRows(teams.slice(0, 8))}
                  </div>}
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="screen-portrait">
            <div className="screen-portrait__art">
              <ScreenArt {...artProps} mode="stage" />
            </div>
            <div className="screen-portrait__deck">
              {scene === "nations" ? (
                <div className="screen-portrait__stack">
                  <div className="screen-panel screen-panel--portrait-board">
                    <div className="screen-panel__head">
                      <span>{t("screens.standings")}</span>
                      <span>{t("screens.totalPoints")}</span>
                    </div>
                    {renderStandingsRows(teams)}
                  </div>
                  {renderRecentFeed(4)}
                </div>
              ) : (
                <div className="screen-portrait__stack">
                  {renderTeamProfile(false)}
                  {scene === "spotlight" && renderRecentFeed(5)}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {artOnly && !game.connected && !DEMO_MODE && (
        <span className="screen-offline" role="status">{connection}</span>
      )}
    </main>
  );
}

export function LiveScreenPage() {
  const { t } = useTranslation("public");
  const { screenId } = useParams();
  const screen = parseScreenId(screenId);

  if (screen === null) {
    return (
      <main className="live-screen live-screen--invalid" id="main-content">
        <h1>{t("screens.invalid")}</h1>
        <Link to="/live/screen/1">{t("screens.openMain")}</Link>
      </main>
    );
  }

  return <LiveScreen key={String(screen)} screen={screen} />;
}
