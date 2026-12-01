import { useLayoutEffect, useRef } from "react";
import { SCOREBOARD_UPDATE_DURATION_MS } from "@/shared/config/scoreboardMotion";
import { formatScore } from "@/shared/lib/formatScore";
import { isMotionAllowed, watchMotionDisable } from "@/shared/lib/motionPreference";

export function useAnimatedScore<T extends HTMLElement>(
  target: number | null,
  precision: 1 | 100,
  epoch: number | null,
) {
  const ref = useRef<T>(null);
  const previousEpoch = useRef(epoch);
  const displayed = useRef(target);

  useLayoutEffect(() => {
    const element = ref.current;
    const from = displayed.current;
    const sameSnapshot = epoch !== null && epoch === previousEpoch.current;
    previousEpoch.current = epoch;
    if (!element) {
      return;
    }

    if (from === target) {
      return;
    }

    const render = (value: number | null) => {
      displayed.current = value;
      element.textContent = value === null ? "-" : formatScore(value);
    };
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (
      !sameSnapshot || from === null || target === null || !isMotionAllowed(preference) ||
      document.documentElement.dataset.motion === "off" || formatScore(from) === formatScore(target)
    ) {
      render(target);
      return;
    }

    render(from);
    const start = performance.now();
    let frame: number;
    const stopWatching = watchMotionDisable(preference, () => {
      cancelAnimationFrame(frame);
      stopWatching();
      render(target);
    });
    const tick = (now: number) => {
      const progress = Math.min((now - start) / SCOREBOARD_UPDATE_DURATION_MS, 1);
      if (progress >= 1) {
        stopWatching();
        render(target);
        return;
      }

      const eased = 1 - (1 - progress) ** 3;
      const value = Math.round((from + (target - from) * eased) * precision) / precision;
      if (value !== displayed.current) {
        render(value);
      }

      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      stopWatching();
    };
  }, [epoch, precision, target]);

  return ref;
}
