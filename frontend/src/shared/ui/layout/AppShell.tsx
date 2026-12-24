import { useState, type ReactNode } from "react";
import { Radio } from "lucide-react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { usePageEntrance } from "@/shared/lib/usePageEntrance";
import { gameStatusLabel } from "@/shared/lib/gameStatus";
import { brand } from "@/app/config/brand";
import { LanguageSwitch } from "./LanguageSwitch";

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
  const publicBoardFrozen = useScoreboardStore((state) => {
    return state.publicBoardFrozen
  });
  const publicBoardFreezeRounds = useScoreboardStore((state) => {
    return state.publicScoreboardFreezeRounds
  });
  const disconnected = Boolean(error) || (!connected && teams !== null);
  const indicatorState = disconnected ? "disconnected" : teams ? phase : "connecting";
  const gameStatus = phase === "finished" && resultsPending ? t("pending") : gameStatusLabel(phase);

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
              <span>{brand.name}</span>
            </Link>
            {headerProgress && <div className="header-progress">{headerProgress}</div>}
          </div>

          {navigation}

          <div className={`header-tools${navigation ? "" : " header-tools--admin"}`}>
            <div className="header-status">
              {teams && !error && round > 0 && (
                <span className="header-round" aria-live="polite" aria-atomic="true">
                  {t("round", {
                    round: roundLimit === null ? round : `${round}/${roundLimit}`,
                  })}
                </span>
              )}
              {showPublicNavigation && (
                <NavLink
                  to="/circle"
                  className="header-live-screen"
                  aria-label={t("liveScreen")}
                  title={t("liveScreen")}
                >
                  <Radio aria-hidden="true" focusable="false" />
                </NavLink>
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
            {headerActions}
            <LanguageSwitch />
            {showPublicNavigation && (
              <NavLink className="header-rules" to="/rules" end>{t("rules")}</NavLink>
            )}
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
        {showPublicNavigation && publicBoardFrozen && phase !== "finished" && (
          <div
            className="mx-auto my-3 w-fit max-w-[calc(100%-2rem)] rounded border border-sky-300/20 bg-sky-300/5 px-4 py-3 text-center text-sm text-sky-100"
            role="status"
            data-testid="public-board-frozen"
          >
            {publicBoardFreezeRounds > 0
              ? t("frozenWithRounds", {
                count: Math.max(0, (roundLimit ?? round) - round + 1),
              })
              : t("frozen")}
          </div>
        )}
        {children}
      </main>
      <footer className="site-footer">
        Powered by <strong>o1d_bu7_go1d</strong>
      </footer>


    </div>
  );
}

function BrandLogo() {
  const [imageFailed, setImageFailed] = useState(false);

  if (imageFailed) {
    return (
      <svg
        className="brand-mark-fallback"
        viewBox="0 0 48 48"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        <rect
          x="4"
          y="4"
          width="40"
          height="40"
          rx="11"
          stroke="var(--brand-primary)"
          strokeOpacity=".42"
        />
        <path
          d="M17 34V14h16M17 23h12"
          stroke="var(--brand-primary)"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M31 29v5"
          stroke="var(--brand-accent)"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return <img src={brand.logo} alt="" onError={() => {
    return setImageFailed(true)
  }} />;
}
