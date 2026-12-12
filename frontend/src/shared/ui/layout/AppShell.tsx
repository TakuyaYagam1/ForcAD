import { useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { usePageEntrance } from "@/shared/lib/usePageEntrance";
import { gameStatusLabel } from "@/shared/lib/gameStatus";
import { brand } from "@/app/config/brand";
import { LiveBroadcastLink } from "./LiveBroadcastLink";

export function AppShell({ children, headerActions, headerProgress, headerNavigation, showNavigation = true }: {
  children: ReactNode;
  headerActions?: ReactNode;
  headerProgress?: ReactNode;
  headerNavigation?: ReactNode;
  showNavigation?: boolean
}) {
  const { t } = useTranslation("shell");
  const location = useLocation();
  const mainRef = usePageEntrance(location.pathname, location.key);
  const showPublicNavigation = showNavigation && headerNavigation == null;
  const navigation = showPublicNavigation ? (
    <nav className="main-nav" aria-label={t("navigation")}>
      <NavLink to="/live">{t("events")}</NavLink>
      <NavLink to="/" end className="main-nav__scoreboard">{t("scoreboard")}</NavLink>
      <NavLink to="/teams">{t("teams")}</NavLink>
    </nav>
  ) : headerNavigation;

  const round = useScoreboardStore(
    (state) => {
      return state.runtimeRound ?? state.round
    },
  );
  const roundLimit = useScoreboardStore((state) => {
    return state.roundLimit;
  });
  const teams = useScoreboardStore((state) => {
    return state.teams
  });
  const error = useScoreboardStore((state) => {
    return state.error
  });
  const connected = useScoreboardStore((state) => {
    return state.connected
  });
  const phase = useScoreboardStore((state) => {
    return state.phase
  });
  const resultsPending = useScoreboardStore((state) => {
    return state.resultsPending
  });
  const disconnected = Boolean(error) || (!connected && teams !== null);
  const indicatorState = disconnected ? "disconnected" : teams ? phase : "connecting";
  const gameStatus = phase === "finished" && resultsPending ? t("pending") : gameStatusLabel(phase);
  const showRound = Boolean(teams && !error && round > 0);

  return (
    <div className="brand-app">
      <a href="#main-content" className="skip-link">
        {t("skip")}
      </a>

      <header className="site-header">
        <div className="header-inner">
          <div className="header-brand">
            <Link
              to="/"
              className="brand-lockup"
              aria-label={t("home", {
                brand: brand.name
              })}
            >
              <BrandLogo />
              <span className="brand-lockup__text">
                <span className="brand-lockup__name">{brand.name}</span>
                {brand.subtitle && (
                  <small className="brand-lockup__sub">{brand.subtitle}</small>
                )}
              </span>
            </Link>
            {headerProgress && <div className="header-progress">{headerProgress}</div>}
          </div>

          {navigation}

          <div className="header-tools">
            <div className="header-status">
              {(showRound || showPublicNavigation) && (
                <div className="header-round-group">
                  {showRound && (
                    <span className="header-round" aria-live="polite" aria-atomic="true">
                      {t("round", {
                        round: roundLimit === null ? round : `${round}/${roundLimit}`,
                      })}
                    </span>
                  )}
                  {showPublicNavigation && <LiveBroadcastLink />}
                </div>
              )}
              <span className="connection-dot" data-state={indicatorState} aria-hidden="true" />
              <span role="status">
                {disconnected
                  ? t("disconnected")
                  : teams
                    ? gameStatus
                    : t("connecting")}
              </span>
            </div>
            {showPublicNavigation && (
              <NavLink className="header-rules" to="/rules" end>{t("rules")}</NavLink>
            )}
            {headerActions}
          </div>
        </div>
      </header>

      <main ref={mainRef} id="main-content" className="site-main">
        {phase === "paused" && (
          <div
            className="mx-auto my-3 max-w-screen-xl rounded border border-amber-300/20 bg-amber-300/5 px-4 py-3 text-sm text-amber-100"
            role="status"
          >
            {t("paused")}
          </div>
        )}
        {children}
      </main>
    </div>
  );
}

function BrandLogo() {
  const [imageFailed, setImageFailed] = useState(false);

  if (imageFailed) {
    return null;
  }

  return <img src={brand.logo} alt="" onError={() => {
    return setImageFailed(true)
  }} />;
}
