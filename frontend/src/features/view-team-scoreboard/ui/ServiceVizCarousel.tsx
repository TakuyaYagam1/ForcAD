import { assets } from "../lib/serviceMedia";
import { DEMO_MODE } from "@/app/demo/mode";
import { serviceClipKey } from "../lib/serviceClips";
import { CheckerFailed, ServiceScene } from "./ServiceScene";
import type { TeamTask } from "@/entities/team-task/model/types";
import {
  renderServiceVizFrame,
  resolveVizStatus,
} from "@/features/view-team-scoreboard/lib/serviceVizRenderer";
import { getLocale } from "@/shared/i18n";
import { formatScore } from "@/shared/lib/formatScore";
import { WavingFlagAvatar } from "@/shared/ui/brand/WavingFlagAvatar";
import {
  ChevronLeft,
  ChevronRight,
  X,
} from "lucide-react";
import type {
  CSSProperties,
  KeyboardEvent,
  PointerEvent,
} from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

export interface ServiceVizTask {
  id?: string | null;
  name: string;
}

interface ServiceVizCarouselProps {
  tasks: ServiceVizTask[];
  values: TeamTask[];
  teamName?: string;
  teamIp?: string;
  teamFlagUrl?: string | null;
}

const CANVAS_W = 736;
const CANVAS_H = 414;
const AUTO_INTERVAL_MS = 5200;
const MANUAL_COOLDOWN_MS = 10000;
const IDLE_HIDE_MS = 2200;

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  if (document.documentElement.dataset.motion === "off") {
    return true;
  }

  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function normalizeIndex(index: number, length: number): number {
  if (length <= 0) {
    return 0;
  }

  return ((index % length) + length) % length;
}

function shortestDelta(from: number, to: number, length: number): number {
  if (length <= 1) {
    return 0;
  }

  let diff = ((to - from) % length + length) % length;

  if (diff > length / 2) {
    diff -= length;
  }

  return diff;
}

function smoothstep01(value: number): number {
  const t = Math.max(0, Math.min(1, value));

  return t * t * (3 - 2 * t);
}

export function ServiceVizCarousel({
  tasks,
  values,
  teamName,
  teamIp,
  teamFlagUrl,
}: ServiceVizCarouselProps) {
  const { t } = useTranslation("public");
  const locale = getLocale();
  const formatNumber = useMemo(() => {
    return new Intl.NumberFormat(locale).format;
  }, [locale]);

  const count = tasks.length;
  const [activeIndex, setActiveIndex] = useState(0);
  const [fullscreenTaskKey, setFullscreenTaskKey] = useState<string | null>(null);
  const [controlsIdle, setControlsIdle] = useState(false);

  const anchorRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const canvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  const fsCanvasRef = useRef<HTMLCanvasElement>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const fsHost = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(prefersReducedMotion);

  const targetPosRef = useRef(0);
  const displayPosRef = useRef(0);
  const targetExpandRef = useRef(0);
  const displayExpandRef = useRef(0);
  const autoElapsedRef = useRef(0);
  const nextAutoDelayRef = useRef(AUTO_INTERVAL_MS);
  const dragStartXRef = useRef<number | null>(null);
  const wasDraggedRef = useRef(false);
  const fsDragStartXRef = useRef<number | null>(null);
  const startTimeRef = useRef<number | null>(null);
  const controlsIdleRef = useRef(false);
  const idleTimerRef = useRef<number | null>(null);

  const items = useMemo(() => {
    return tasks.map((task, idx) => {
      const value = values.find((item) => item.taskId === task.id);
      const statusStyle = resolveVizStatus(value?.status);
      const clip = serviceClipKey(task.name, statusStyle.key, DEMO_MODE);

      return {
        task,
        key: task.id ?? `name:${task.name}`,
        idx,
        value,
        statusStyle,
        src: clip ? assets[`../media/${clip}.mp4`] : undefined,
        poster: clip ? assets[`../media/${clip}.webp`] : undefined,
      };
    });
  }, [tasks, values]);

  const itemsRef = useRef(items);
  const fsItem = items.find((item) => item.key === fullscreenTaskKey) ?? null;
  const fullscreenItemRef = useRef(fsItem);
  const fullscreenIndex = fsItem?.idx ?? null;
  const isFullscreen = fsItem !== null;
  const safeActiveIndex = fullscreenIndex ?? normalizeIndex(activeIndex, count);

  const activeItem = items[safeActiveIndex];
  const hasVideo = Boolean(activeItem?.src);
  const hasNoise = activeItem?.statusStyle.key === "CHECK_FAILED";
  const playing = visible && !reduced;

  useEffect(() => {
    const screen = isFullscreen ? fsHost.current ?? fsCanvasRef.current
      : cardRefs.current[safeActiveIndex]?.querySelector(".service-viz-screen");
    if (!screen) {
      return;
    }

    let inView = false;
    const update = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.intersectionRatio >= 0.35;
      update();
    }, {
      threshold: [0, 0.35]
    });
    observer.observe(screen);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [safeActiveIndex, activeItem?.key, activeItem?.src, hasNoise, isFullscreen]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(prefersReducedMotion());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-motion"]
    });
    media.addEventListener("change", update);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", update);
    };
  }, []);

  if (fullscreenTaskKey !== null && !fsItem) {
    setFullscreenTaskKey(null);
  }

  if (fullscreenIndex !== null && activeIndex !== fullscreenIndex) {
    setActiveIndex(fullscreenIndex);
  }

  useLayoutEffect(() => {
    const previous = fullscreenItemRef.current;
    const countChanged = itemsRef.current.length !== items.length;
    itemsRef.current = items;
    fullscreenItemRef.current = fsItem;
    if (previous && !fsItem) {
      autoElapsedRef.current = 0;
      nextAutoDelayRef.current = MANUAL_COOLDOWN_MS;
    }

    if (countChanged || (fsItem && previous?.idx !== fsItem.idx)) {
      targetPosRef.current = safeActiveIndex;
      displayPosRef.current = safeActiveIndex;
    }

    const focused = document.activeElement;
    if (!fsItem && focused?.matches('.service-viz-card[tabindex="-1"]') && stageRef.current?.contains(focused)) {
      cardRefs.current[safeActiveIndex]?.focus({
        preventScroll: true,
      });
    }
  }, [items, fsItem, safeActiveIndex]);

  const selectIndex = useCallback(
    (nextIndex: number) => {
      if (count <= 0) {
        return;
      }

      const wrapped = normalizeIndex(nextIndex, count);
      const delta = shortestDelta(targetPosRef.current, wrapped, count);
      targetPosRef.current += delta;
      autoElapsedRef.current = 0;
      nextAutoDelayRef.current = MANUAL_COOLDOWN_MS;
      setActiveIndex(wrapped);
    },
    [count],
  );

  const stepBy = useCallback(
    (step: number) => {
      if (count <= 1) {
        return;
      }

      targetPosRef.current += step;
      autoElapsedRef.current = 0;
      nextAutoDelayRef.current = MANUAL_COOLDOWN_MS;
      setActiveIndex((prev) => normalizeIndex(prev + step, count));
    },
    [count],
  );

  const stepFullscreen = useCallback(
    (step: number) => {
      const currentItems = itemsRef.current;
      const current = fullscreenItemRef.current;
      if (!current || currentItems.length <= 1) {
        return;
      }

      const next = currentItems[normalizeIndex(current.idx + step, currentItems.length)];
      autoElapsedRef.current = 0;
      nextAutoDelayRef.current = MANUAL_COOLDOWN_MS;
      setFullscreenTaskKey(next.key);
    },
    [],
  );

  const closeFullscreen = useCallback(() => {
    setFullscreenTaskKey(null);
  }, []);

  const openFullscreen = useCallback(
    (idx: number) => {
      if (count <= 0) {
        return;
      }

      const wrapped = normalizeIndex(idx, count);
      const delta = shortestDelta(targetPosRef.current, wrapped, count);
      targetPosRef.current += delta;
      autoElapsedRef.current = 0;
      nextAutoDelayRef.current = MANUAL_COOLDOWN_MS;
      setActiveIndex(wrapped);
      setFullscreenTaskKey(itemsRef.current[wrapped].key);
    },
    [count],
  );

  const computeTargetExpand = useCallback((): number => {
    const anchor = anchorRef.current;

    if (!anchor || window.scrollY <= 12) {
      return 0;
    }

    const rect = anchor.getBoundingClientRect();
    const vh = window.innerHeight || 900;
    const startY = Math.min(vh * 0.56, 540);
    const endY = Math.min(vh * 0.1, 84);
    const raw = (startY - rect.top) / Math.max(1, startY - endY);

    return smoothstep01(raw);
  }, []);

  const applyStageExpansion = useCallback((expand: number) => {
    const stage = stageRef.current;
    const anchor = anchorRef.current;

    if (!stage || !anchor) {
      return;
    }

    if (expand <= 0.002 && targetExpandRef.current <= 0.002) {
      stage.style.position = "";
      stage.style.left = "";
      stage.style.top = "";
      stage.style.width = "";
      stage.style.height = "";
      stage.style.zIndex = "";
      stage.style.setProperty("--viz-expand", "0");
      stage.style.setProperty("--viz-banner", "0");
      stage.dataset.expanded = "false";

      return;
    }

    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth || rect.width;
    const vh = window.innerHeight || rect.height;
    const clampedTop = Math.max(0, rect.top);

    const banner = smoothstep01((expand - 0.22) / 0.72);

    stage.style.position = "fixed";

    if (expand >= 0.995) {
      stage.style.left = "0px";
      stage.style.top = "0px";
      stage.style.width = "100vw";
      stage.style.height = "100dvh";
    } else {
      const left = rect.left * (1 - expand);
      const top = clampedTop * (1 - expand);
      const width = rect.width + (vw - rect.width) * expand;
      const height = rect.height + (vh - rect.height) * expand;

      stage.style.left = `${left.toFixed(2)}px`;
      stage.style.top = `${top.toFixed(2)}px`;
      stage.style.width = `${width.toFixed(2)}px`;
      stage.style.height = `${height.toFixed(2)}px`;
    }

    stage.style.zIndex = "180";
    stage.style.setProperty("--viz-expand", expand.toFixed(4));
    stage.style.setProperty("--viz-banner", banner.toFixed(4));
    stage.dataset.expanded = expand > 0.72 ? "true" : "false";
  }, []);

  const layoutCards = useCallback((displayPos: number, expand: number) => {
    const stage = stageRef.current;

    if (!stage || count <= 0) {
      return;
    }

    const stageW = stage.clientWidth || 1080;
    const stageH = stage.clientHeight || 460;
    const compact = stageW < 640;

    const inlineW = compact
      ? Math.min(236, stageW * 0.47)
      : stageW < 900
        ? Math.min(330, stageW * 0.39)
        : Math.min(490, stageW * 0.345);
    const fullMaxByHeight = Math.max(
      220,
      (stageH - (compact ? 190 : 240)) * (16 / 9),
    );
    const fullW = Math.min(
      stageW * (compact ? 0.52 : 0.37),
      fullMaxByHeight,
      680,
    );
    const cardW = inlineW + (fullW - inlineW) * expand;

    const scale1 = compact ? 0.72 : 0.75;
    const scale2 = compact ? 0.52 : 0.56;
    const scaleA = (scale2 - 2 * scale1 + 1) / 2;
    const scaleB = (4 * scale1 - scale2 - 3) / 2;

    const edgePad = compact ? 8 : 14 + 10 * expand;
    const maxStep2 = Math.max(
      cardW * 0.5,
      stageW / 2 - edgePad - (cardW * scale2) / 2,
    );
    const step2 =
      count <= 1
        ? 0
        : Math.min(maxStep2, cardW * (compact ? 0.96 : 1.18));
    const ratio1 = 0.585;
    const arcLift = compact ? 9 : 16 + 8 * expand;
    const expandedYOffset = expand * (compact ? 22 : 34);
    const half = count / 2;
    const seamEnd = Math.min(half, 2.5);
    const seamStart = Math.min(2.12, Math.max(1.12, seamEnd - 0.36));

    for (let i = 0; i < count; i += 1) {
      const card = cardRefs.current[i];

      if (!card) {
        continue;
      }

      const delta = shortestDelta(displayPos, i, count);
      const absD = Math.abs(delta);
      const sign = delta < 0 ? -1 : 1;

      const xFactor =
        absD <= 2
          ? (2 * ratio1 - 0.5) * absD + (0.5 - ratio1) * absD * absD
          : 1 + (1.5 - 2 * ratio1) * (absD - 2);
      const x = count <= 1 ? 0 : sign * xFactor * step2;
      const y =
        count <= 1
          ? expandedYOffset
          : -Math.min(absD, 2.5) * arcLift * 0.55 + expandedYOffset;
      const clampedD = Math.min(absD, 2.6);
      const scale =
        count <= 1
          ? 1
          : Math.max(0.38, 1 + scaleB * clampedD + scaleA * clampedD * clampedD);

      const seamFade =
        count >= 3 && absD > seamStart
          ? 1 -
            smoothstep01(
              (absD - seamStart) / Math.max(0.16, seamEnd - seamStart),
            )
          : 1;
      const opacity = count <= 1 ? 1 : seamFade;
      const brightness =
        count <= 1 ? 1 : Math.max(0.56, 1 - 0.2 * Math.min(absD, 2.2));
      const rotY =
        count <= 1
          ? 0
          : sign * Math.min(absD, 2.4) * (compact ? 11 : 9.5);
      const zIndex = Math.round(Math.max(0, 3 - absD) * 40) + 2;

      card.style.width = `${cardW.toFixed(1)}px`;
      card.style.transform = `translate3d(-50%, -50%, 0) translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) perspective(1200px) rotateY(${rotY.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
      card.style.opacity = opacity.toFixed(3);
      card.style.zIndex = String(zIndex);
      card.style.filter = `brightness(${brightness.toFixed(3)})`;
      card.style.pointerEvents = opacity < 0.08 ? "none" : "";
      card.dataset.front = absD < 0.28 ? "true" : "false";
    }
  }, [count]);

  const drawCanvases = useCallback(
    (elapsedSec: number, frameCounter: number, forceAll: boolean) => {
      const currentItems = itemsRef.current;

      for (let i = 0; i < currentItems.length; i += 1) {
        const canvas = canvasRefs.current[i];

        if (!canvas) {
          continue;
        }

        const delta = shortestDelta(
          displayPosRef.current,
          i,
          currentItems.length,
        );

        if (!forceAll && Math.abs(delta) > 2.2 && frameCounter % 2 !== i % 2) {
          continue;
        }

        const ctx = canvas.getContext("2d");

        if (!ctx) {
          continue;
        }

        const entry = currentItems[i];
        renderServiceVizFrame(
          ctx,
          CANVAS_W,
          CANVAS_H,
          entry.task.name,
          entry.idx,
          entry.value?.status,
          elapsedSec,
        );
      }

      const fullscreenEntry = fullscreenItemRef.current;
      const fsCanvas = fsCanvasRef.current;

      if (fullscreenEntry && fsCanvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssW = fsCanvas.clientWidth || window.innerWidth || 1280;
        const cssH = fsCanvas.clientHeight || window.innerHeight || 720;
        const targetW = Math.max(320, Math.min(1920, Math.round(cssW * dpr)));
        const targetH = Math.max(180, Math.min(1200, Math.round(cssH * dpr)));

        if (fsCanvas.width !== targetW || fsCanvas.height !== targetH) {
          fsCanvas.width = targetW;
          fsCanvas.height = targetH;
        }

        const fsCtx = fsCanvas.getContext("2d");

        if (fsCtx) {
          renderServiceVizFrame(
            fsCtx,
            targetW,
            targetH,
            fullscreenEntry.task.name,
            fullscreenEntry.idx,
            fullscreenEntry.value?.status,
            elapsedSec,
          );
        }
      }
    },
    [],
  );

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const current = fullscreenItemRef.current;
    if (!isFullscreen || !dialog || !current) {
      return;
    }

    const opener = cardRefs.current[current.idx];
    const stage = stageRef.current;
    dialog.querySelector("button")?.focus({
      preventScroll: true
    });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleGlobalKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Tab") {
        const buttons = dialog.querySelectorAll("button");
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        const focused = document.activeElement;
        if (!dialog.contains(focused) || focused === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus({
            preventScroll: true
          });
        }
      } else if (event.key === "Escape") {
        event.preventDefault();
        closeFullscreen();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepFullscreen(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stepFullscreen(1);
      }
    };

    window.addEventListener("keydown", handleGlobalKey);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleGlobalKey);
      const target = opener?.isConnected && opener.tabIndex >= 0
        ? opener
        : stage?.querySelector<HTMLElement>(".service-viz-card.is-front");
      target?.focus({
        preventScroll: true
      });
    };
  }, [isFullscreen, closeFullscreen, stepFullscreen]);

  useEffect(() => {
    if (count === 0) {
      return;
    }

    const scheduleIdle = () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }

      if (controlsIdleRef.current) {
        controlsIdleRef.current = false;
        setControlsIdle(false);
      }

      idleTimerRef.current = window.setTimeout(() => {
        controlsIdleRef.current = true;
        setControlsIdle(true);
      }, IDLE_HIDE_MS);
    };

    scheduleIdle();

    window.addEventListener("pointermove", scheduleIdle, {
      passive: true,
    });
    window.addEventListener("pointerdown", scheduleIdle, {
      passive: true,
    });
    window.addEventListener("touchstart", scheduleIdle, {
      passive: true,
    });
    window.addEventListener("keydown", scheduleIdle);
    window.addEventListener("wheel", scheduleIdle, {
      passive: true,
    });

    return () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }

      window.removeEventListener("pointermove", scheduleIdle);
      window.removeEventListener("pointerdown", scheduleIdle);
      window.removeEventListener("touchstart", scheduleIdle);
      window.removeEventListener("keydown", scheduleIdle);
      window.removeEventListener("wheel", scheduleIdle);
    };
  }, [count, fullscreenIndex]);

  useEffect(() => {
    if (count === 0) {
      return;
    }

    if (prefersReducedMotion()) {
      targetPosRef.current = safeActiveIndex;
      displayPosRef.current = safeActiveIndex;
      const expand = computeTargetExpand();
      targetExpandRef.current = expand;
      displayExpandRef.current = expand;
      applyStageExpansion(expand);
      layoutCards(displayPosRef.current, expand);
      drawCanvases(1.8, 0, true);
    }
  }, [
    count,
    safeActiveIndex,
    fullscreenIndex,
    reduced,
    items,
    computeTargetExpand,
    applyStageExpansion,
    layoutCards,
    drawCanvases,
  ]);

  useEffect(() => {
    if (count === 0) {
      return;
    }

    let rafId = 0;
    let lastTime = performance.now();
    let frameCounter = 0;
    let layoutDirty = true;

    if (startTimeRef.current === null) {
      startTimeRef.current = lastTime;
    }

    const updateScrollTarget = () => {
      layoutDirty = true;
      targetExpandRef.current = computeTargetExpand();

      if (prefersReducedMotion()) {
        displayExpandRef.current = targetExpandRef.current;
        applyStageExpansion(displayExpandRef.current);
        layoutCards(displayPosRef.current, displayExpandRef.current);
      }
    };

    const tick = (now: number) => {
      const rawDtMs = Math.max(0, now - lastTime);
      const dtMs = Math.min(64, rawDtMs);
      lastTime = now;
      frameCounter += 1;

      if (prefersReducedMotion()) {
        displayPosRef.current = targetPosRef.current;
        displayExpandRef.current = computeTargetExpand();
        applyStageExpansion(displayExpandRef.current);
        layoutCards(displayPosRef.current, displayExpandRef.current);
        drawCanvases(1.8, frameCounter, true);

        return;
      }

      // A playable clip advances exclusively on ended, including during buffering.
      if (playing && !hasVideo && count > 1 && fullscreenItemRef.current === null) {
        autoElapsedRef.current += dtMs;

        if (autoElapsedRef.current >= nextAutoDelayRef.current) {
          autoElapsedRef.current = 0;
          nextAutoDelayRef.current = AUTO_INTERVAL_MS;
          targetPosRef.current += 1;
          setActiveIndex((prev) => normalizeIndex(prev + 1, count));
        }
      }

      const posDiff = targetPosRef.current - displayPosRef.current;

      if (Math.abs(posDiff) < 0.0005) {
        displayPosRef.current = targetPosRef.current;
      } else {
        const posLerp = 1 - Math.exp(-dtMs * 0.0085);
        displayPosRef.current += posDiff * posLerp;
      }

      const expDiff = targetExpandRef.current - displayExpandRef.current;

      if (Math.abs(expDiff) < 0.008) {
        displayExpandRef.current = targetExpandRef.current;
      } else {
        const expLerp = 1 - Math.exp(-Math.min(220, rawDtMs) * 0.028);
        displayExpandRef.current += expDiff * expLerp;
      }

      if (layoutDirty || posDiff || expDiff) {
        applyStageExpansion(displayExpandRef.current);
        layoutCards(displayPosRef.current, displayExpandRef.current);
        layoutDirty = false;
      }

      const elapsedSec = (now - (startTimeRef.current ?? now)) / 1000;
      if (visible && frameCounter % 2 === 0) {
        drawCanvases(elapsedSec, frameCounter / 2, false);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    updateScrollTarget();
    applyStageExpansion(displayExpandRef.current);
    layoutCards(displayPosRef.current, displayExpandRef.current);
    drawCanvases(1.8, 0, true);

    if (!prefersReducedMotion()) {
      rafId = window.requestAnimationFrame(tick);
    }

    window.addEventListener("scroll", updateScrollTarget, {
      passive: true,
    });
    window.addEventListener("resize", updateScrollTarget);

    return () => {
      window.removeEventListener("scroll", updateScrollTarget);
      window.removeEventListener("resize", updateScrollTarget);

      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [
    count,
    playing,
    visible,
    reduced,
    hasVideo,
    safeActiveIndex,
    fullscreenIndex,
    computeTargetExpand,
    applyStageExpansion,
    layoutCards,
    drawCanvases,
  ]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepBy(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      stepBy(1);
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest(".service-viz-nav")) {
      return;
    }

    dragStartXRef.current = event.clientX;
    wasDraggedRef.current = false;
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (dragStartXRef.current === null) {
      return;
    }

    const dx = event.clientX - dragStartXRef.current;
    dragStartXRef.current = null;

    if (Math.abs(dx) >= 12) {
      wasDraggedRef.current = true;
    }

    if (Math.abs(dx) >= 42) {
      stepBy(dx < 0 ? 1 : -1);
    }
  };

  const handleFsPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) {
      return;
    }

    fsDragStartXRef.current = event.clientX;
  };

  const handleFsPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (fsDragStartXRef.current === null) {
      return;
    }

    const dx = event.clientX - fsDragStartXRef.current;
    fsDragStartXRef.current = null;

    if (Math.abs(dx) >= 42) {
      stepFullscreen(dx < 0 ? 1 : -1);
    }
  };

  if (count === 0) {
    return null;
  }

  return (
    <section
      className="service-viz-carousel"
      aria-label={t("teamScoreboard.serviceVizTitle")}
    >
      <div className="service-viz-runway" onKeyDown={handleKeyDown}>
        <div ref={anchorRef} className="service-viz-anchor">
          <div
            ref={stageRef}
            className="service-viz-stage"
            data-expanded="false"
            data-controls-idle={controlsIdle ? "true" : "false"}
            onPointerDown={handlePointerDown}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => {
              dragStartXRef.current = null;
            }}
          >
            <div className="service-viz-backdrop" aria-hidden="true" />

            {teamName && (
              <div className="service-viz-team-banner">
                {teamFlagUrl && <WavingFlagAvatar src={teamFlagUrl} />}

                <div className="service-viz-team-copy">
                  <span className="service-viz-team-name">{teamName}</span>
                  {teamIp && (
                    <span className="service-viz-team-meta">{teamIp}</span>
                  )}
                </div>
              </div>
            )}

            <div className="service-viz-orbit-floor" aria-hidden="true">
              <span
                className="service-viz-orbit-aura"
                style={{
                  "--viz-glow": activeItem.statusStyle.glow,
                } as CSSProperties}
              />
              <span className="service-viz-orbit-ring" />
              <span className="service-viz-orbit-ring service-viz-orbit-ring--inner" />
            </div>

            <div className="service-viz-track">
              {items.map((entry, idx) => {
                const isFront = idx === safeActiveIndex;
                const distance = Math.abs(shortestDelta(safeActiveIndex, idx, count));
                const hiddenBehind = count > 2 && distance >= Math.min(count / 2, 2.5);
                const slaText =
                  entry.value && entry.value.sla !== null
                    ? `${formatScore(entry.value.sla)}%`
                    : "-";
                const fpText = entry.value ? formatScore(entry.value.score) : "-";
                const stolenText = entry.value ? formatNumber(entry.value.stolen) : "0";
                const lostText = entry.value ? formatNumber(entry.value.lost) : "0";

                const cardStyle = {
                  "--viz-bg": entry.statusStyle.bg,
                  "--viz-fg": entry.statusStyle.fg,
                  "--viz-accent": entry.statusStyle.accent,
                  "--viz-glow": entry.statusStyle.glow,
                } as CSSProperties;

                return (
                  <div
                    key={entry.key}
                    ref={(el) => {
                      cardRefs.current[idx] = el;
                    }}
                    className={`service-viz-card service-viz-card--${entry.statusStyle.key.toLowerCase()}${isFront ? " is-front" : ""}`}
                    style={cardStyle}
                    role="button"
                    tabIndex={hiddenBehind ? -1 : 0}
                    aria-pressed={isFront}
                    aria-label={
                      isFront
                        ? t("teamScoreboard.serviceVizOpenFullscreen", {
                          service: entry.task.name,
                        })
                        : `${entry.task.name} — ${entry.statusStyle.label}`
                    }
                    onClick={() => {
                      if (wasDraggedRef.current) {
                        wasDraggedRef.current = false;

                        return;
                      }

                      if (isFront) {
                        openFullscreen(idx);
                      } else {
                        selectIndex(idx);
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();

                        if (isFront) {
                          openFullscreen(idx);
                        } else {
                          selectIndex(idx);
                        }
                      }
                    }}
                  >
                    <div className="service-viz-monitor">
                      <div className="service-viz-screen">
                        {entry.statusStyle.key === "CHECK_FAILED" ? (
                          <CheckerFailed playing={isFront && !isFullscreen && playing} />
                        ) : entry.src && entry.poster ? (
                          isFront ? (
                            <ServiceScene
                              key={entry.src}
                              src={entry.src}
                              poster={entry.poster}
                              playing={playing}
                              loop={isFullscreen || count === 1}
                              fullscreen={isFullscreen}
                              fullscreenHost={fsHost}
                              onEnded={() => stepBy(1)}
                            />
                          ) : <img loading="lazy" src={entry.poster} alt="" draggable={false} />
                        ) : (
                          <canvas
                            ref={(el) => {
                              canvasRefs.current[idx] = el;
                            }}
                            width={CANVAS_W}
                            height={CANVAS_H}
                            className="service-viz-canvas"
                          />
                        )}
                      </div>

                      <div className="service-viz-footer">
                        <div className="service-viz-footer-main">
                          <span className="service-viz-footer-name">
                            {entry.task.name}
                          </span>
                          <span className="service-viz-footer-status">
                            {entry.statusStyle.label}
                          </span>
                        </div>

                        <div className="service-viz-footer-metrics">
                          <span className="service-viz-metric">
                            <b>SLA</b> {slaText}
                          </span>
                          <span className="service-viz-metric">
                            <b>FP</b> {fpText}
                          </span>
                          <span className="service-viz-metric">
                            +{stolenText} / -{lostText}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {count > 1 && (
              <>
                <button
                  type="button"
                  className="service-viz-nav service-viz-nav--prev"
                  onClick={() => stepBy(-1)}
                  aria-label={t("teamScoreboard.serviceVizPrev")}
                >
                  <ChevronLeft size={26} />
                </button>

                <button
                  type="button"
                  className="service-viz-nav service-viz-nav--next"
                  onClick={() => stepBy(1)}
                  aria-label={t("teamScoreboard.serviceVizNext")}
                >
                  <ChevronRight size={26} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {fsItem && (
        <div
          ref={dialogRef}
          className={`service-viz-fullscreen service-viz-fullscreen--${fsItem.statusStyle.key.toLowerCase()}`}
          data-controls-idle={controlsIdle ? "true" : "false"}
          role="dialog"
          aria-modal="true"
          aria-label={`${fsItem.task.name} — ${fsItem.statusStyle.label}`}
          style={{
            "--viz-bg": fsItem.statusStyle.bg,
            "--viz-fg": fsItem.statusStyle.fg,
            "--viz-accent": fsItem.statusStyle.accent,
            "--viz-glow": fsItem.statusStyle.glow,
          } as CSSProperties}
          onPointerDown={handleFsPointerDown}
          onPointerUp={handleFsPointerUp}
          onPointerCancel={() => {
            fsDragStartXRef.current = null;
          }}
        >
          {fsItem.src || fsItem.statusStyle.key === "CHECK_FAILED" ? (
            <div className="service-viz-fs-slot" ref={fsHost}>
              {fsItem.statusStyle.key === "CHECK_FAILED" && <CheckerFailed playing={playing} />}
            </div>
          ) : (
            <canvas ref={fsCanvasRef} className="service-viz-fs-canvas" />
          )}

          {teamName && (
            <div className="service-viz-team-banner service-viz-team-banner--fs">
              {teamFlagUrl && <WavingFlagAvatar src={teamFlagUrl} />}

              <div className="service-viz-team-copy">
                <span className="service-viz-team-name">{teamName}</span>
                {teamIp && (
                  <span className="service-viz-team-meta">{teamIp}</span>
                )}
              </div>
            </div>
          )}

          <button
            type="button"
            className="service-viz-fs-close"
            onClick={closeFullscreen}
            aria-label={t("teamScoreboard.serviceVizClose")}
          >
            <X size={24} />
          </button>

          {count > 1 && (
            <>
              <button
                type="button"
                className="service-viz-nav service-viz-nav--prev service-viz-fs-nav"
                onClick={() => stepFullscreen(-1)}
                aria-label={t("teamScoreboard.serviceVizPrev")}
              >
                <ChevronLeft size={28} />
              </button>

              <button
                type="button"
                className="service-viz-nav service-viz-nav--next service-viz-fs-nav"
                onClick={() => stepFullscreen(1)}
                aria-label={t("teamScoreboard.serviceVizNext")}
              >
                <ChevronRight size={28} />
              </button>
            </>
          )}

          <div className="service-viz-fs-bar">
            <div className="service-viz-footer-main">
              <span className="service-viz-footer-name">
                {fsItem.task.name}
              </span>
              <span className="service-viz-footer-status">
                {fsItem.statusStyle.label}
              </span>
            </div>

            <div className="service-viz-footer-metrics">
              <span className="service-viz-metric">
                <b>SLA</b>{" "}
                {fsItem.value && fsItem.value.sla !== null
                  ? `${formatScore(fsItem.value.sla)}%`
                  : "-"}
              </span>
              <span className="service-viz-metric">
                <b>FP</b>{" "}
                {fsItem.value ? formatScore(fsItem.value.score) : "-"}
              </span>
              <span className="service-viz-metric">
                +{fsItem.value ? formatNumber(fsItem.value.stolen) : "0"} / -
                {fsItem.value ? formatNumber(fsItem.value.lost) : "0"}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
