import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { useTranslation } from "react-i18next";
import { useLayoutEffect, useRef, useState } from "react";
import { roundPosition } from "../model/roundTimer";

export function StatusesBar() {
  const { t } = useTranslation("public");
  const roundTime = useScoreboardStore((state) => {
    return state.roundTime
  });
  const displayRound = useScoreboardStore((state) => {
    return state.runtimeRound ?? state.round
  });
  const currentRoundStart = useScoreboardStore(
    (state) => {
      return state.currentRoundStart
    },
  );
  const timerStart = useScoreboardStore((state) => {
    return state.currentRoundStart ?? state.roundStart
  });
  const phase = useScoreboardStore((state) => {
    return state.phase
  });
  const roundWaiting = useScoreboardStore((state) => {
    return state.roundWaiting
  });
  const pausedAt = useScoreboardStore((state) => {
    return state.pausedAt
  });
  const pausedSeconds = useScoreboardStore((state) => {
    return state.pausedSeconds
  });
  const [now, setNow] = useState(() => {
    return Date.now()
  });
  const progressRef = useRef<HTMLSpanElement>(null);
  const startMs = timerStart
    ? timerStart < 10_000_000_000
      ? timerStart * 1000
      : timerStart
    : null;
  const effectiveNow = phase === "paused" && pausedAt ? pausedAt * 1000 : now;
  const elapsedMilliseconds =
    phase === "unknown" ||
    phase === "waiting" ||
    phase === "finished" ||
    startMs === null ||
    !roundTime ||
    !displayRound
      ? null
      : roundPosition(
        effectiveNow,
        startMs,
        roundTime,
        currentRoundStart !== null,
        pausedSeconds,
      );
  const timerSeconds = elapsedMilliseconds === null ? null : Math.floor(elapsedMilliseconds / 1000);
  const progress = elapsedMilliseconds !== null && roundTime
    ? elapsedMilliseconds / (roundTime * 1000) * 100 : 0;
  const time =
    timerSeconds === null
      ? "-:-"
      : `${String(Math.floor(timerSeconds / 60)).padStart(2, "0")}:${String(timerSeconds % 60).padStart(2, "0")}`;
  const waitingForResults =
    phase === "running" &&
    (roundWaiting || (timerSeconds !== null && roundTime !== null && timerSeconds >= roundTime));
  useLayoutEffect(() => {
    const progressElement = progressRef.current;
    if (
      !progressElement ||
      startMs === null ||
      roundTime === null ||
      roundTime <= 0 ||
      !displayRound ||
      (phase !== "running" && phase !== "paused")
    ) {
      return;
    }

    const durationMs = roundTime * 1000;
    const timing: KeyframeAnimationOptions = {
      duration: durationMs,
      iterations: 1,
      fill: "forwards",
      easing: "linear",
    };
    const animation = progressElement.animate([{
      width: "0%"
    }, {
      width: "100%"
    }], timing);

    const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: number | undefined;
    const synchronize = () => {
      window.clearTimeout(timer);
      const atMs = phase === "paused" && pausedAt ? pausedAt * 1000 : Date.now();
      const positionMs = roundPosition(atMs, startMs, roundTime, currentRoundStart !== null, pausedSeconds);
      setNow(atMs);
      animation.currentTime = positionMs;
      if (phase === "paused" || motionPreference.matches || positionMs >= durationMs || document.hidden) {
        animation.pause();
      } else {
        animation.play();
      }

      // Tick on the next round second, independent of when this page was opened.
      if (!document.hidden && phase === "running" && positionMs < durationMs) {
        timer = window.setTimeout(synchronize, Math.ceil(1000 - positionMs % 1000));
      }
    };

    synchronize();
    document.addEventListener("visibilitychange", synchronize);
    motionPreference.addEventListener("change", synchronize);
    return () => {
      document.removeEventListener("visibilitychange", synchronize);
      motionPreference.removeEventListener("change", synchronize);
      animation.cancel();
      window.clearTimeout(timer);
    };
  }, [
    currentRoundStart,
    displayRound,
    pausedAt,
    pausedSeconds,
    phase,
    roundTime,
    startMs,
  ]);
  return (
    <section className="round-line" aria-label={t("scoreboard.round.current")}>
      <div
        className="round-track"
        role="progressbar"
        aria-label={t("scoreboard.round.time")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={timerSeconds === null ? undefined : Math.floor(progress)}
      >
        {timerSeconds !== null && (
          <span ref={progressRef} className="round-track-progress" aria-hidden="true">
            <span className="round-head" />
          </span>
        )}
      </div>
      <div className="round-timer">
        <div>
          <strong>{time}</strong>
          <small
            className={
              waitingForResults
                ? "round-waiting-label"
                : undefined
            }
            aria-live="polite"
          >
            {phase === "finished"
              ? t("scoreboard.round.finished")
              : phase === "paused"
                ? t("scoreboard.round.paused")
                : waitingForResults
                  ? t("scoreboard.round.waitingResults")
                  : phase === "unknown"
                    ? t("scoreboard.round.unavailable")
                    : t("scoreboard.round.sinceStart")}
          </small>
        </div>
      </div>
    </section>
  );
}
