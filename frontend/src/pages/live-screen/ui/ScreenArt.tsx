import { ServiceFilm } from "../renderer/serviceFilm";
import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { FlagLiveEvent } from "@/entities/live-scoreboard/model/events";
import { isMotionAllowed } from "@/shared/lib/motionPreference";
import type { ScreenScene } from "../model/screenCycle";
import { FirstBloodQueue } from "../model/firstBloodQueue";
import {
  prepareScreenFrame,
  updateScreenScores,
  type ScreenFrame,
  type ScreenFrameSource,
} from "../model/screenFrame";
import { useScreenLayout } from "../model/useScreenLayout";
import {
  drawFlagsRing,
  drawNations,
  drawServices,
  drawServicesRing,
  drawSpotlight,
  nationsStandingsLayout,
  type RenderPart,
  type SceneTransition,
  type TeamChange,
} from "../renderer/index.js";

export type ScreenArtMode = "full" | "stage" | "radar";

type Bounds = readonly [number, number, number, number];

const FULL_BOUNDS: Bounds = [0, 0, 1920, 1080];
const NATIONS_MAP_BOUNDS: Bounds = [135, 118, 1010, 886];
const SPOTLIGHT_MAP_BOUNDS: Bounds = [865, 98, 1010, 926];
const SERVICES_CAROUSEL_BOUNDS: Bounds = [612, 130, 1264, 916];

const FLAGS_RING_BOUNDS: Bounds = [455, 98, 1010, 884];
const SERVICES_RING_BOUNDS: Bounds = [200, 74, 1520, 750];
const SERVICES_RING_PORTRAIT_BOUNDS: Bounds = [460, 32, 1000, 1120];

const FONTS = [
  '300 20px "Barlow Condensed"',
  '600 20px "Barlow Condensed"',
  '700 20px "Barlow Condensed"',
  '800 20px "Barlow Condensed"',
  '400 20px "IBM Plex Mono"',
  '500 20px "IBM Plex Mono"',
  '600 20px "IBM Plex Mono"',
  '400 20px "Space Grotesk"',
  '500 20px "Space Grotesk"',
  '700 20px "Space Grotesk"',
];

function resolveSceneVisual(
  scene: ScreenScene,
  mode: ScreenArtMode,
  portrait: boolean,
): {
  drawScene: ScreenScene;
  part: RenderPart;
  bounds: Bounds
} {
  if (scene === "flags" || scene === "carousel") {
    return {
      drawScene: scene,
      part: "full",
      bounds: scene === "flags" ? FLAGS_RING_BOUNDS
        : portrait ? SERVICES_RING_PORTRAIT_BOUNDS : SERVICES_RING_BOUNDS,
    };
  }

  if (mode === "full") {
    return {
      drawScene: scene,
      part: "full",
      bounds: FULL_BOUNDS,
    };
  }

  if (mode === "radar") {
    if (scene === "spotlight") {
      return {
        drawScene: "spotlight",
        part: "map",
        bounds: SPOTLIGHT_MAP_BOUNDS,
      };
    }

    return {
      drawScene: "nations",
      part: "map",
      bounds: NATIONS_MAP_BOUNDS,
    };
  }

  if (scene === "services") {
    return {
      drawScene: "services",
      part: "carousel",
      bounds: SERVICES_CAROUSEL_BOUNDS,
    };
  }

  if (scene === "spotlight") {
    return {
      drawScene: "spotlight",
      part: "map",
      bounds: SPOTLIGHT_MAP_BOUNDS,
    };
  }

  return {
    drawScene: "nations",
    part: "map",
    bounds: NATIONS_MAP_BOUNDS,
  };
}

function drawSceneLayer(
  context: CanvasRenderingContext2D,
  frame: ScreenFrame,
  pixelWidth: number,
  pixelHeight: number,
  scene: ScreenScene,
  mode: ScreenArtMode,
  focusIndex: number,
  carouselElapsed: number,
  motion: boolean,
  film?: ServiceFilm,
  transition?: SceneTransition,
  teamChange?: TeamChange,
) {
  const portrait = pixelWidth < pixelHeight;
  const { drawScene, part, bounds } = resolveSceneVisual(scene, mode, portrait);
  const [x, y, sourceWidth, sourceHeight] = bounds;
  const scale = Math.min(pixelWidth / sourceWidth, pixelHeight / sourceHeight);
  const horizontalInset = (pixelWidth - sourceWidth * scale) / 2;
  const verticalInset = (pixelHeight - sourceHeight * scale) / 2;

  context.save();
  context.setTransform(scale, 0, 0, scale, horizontalInset - x * scale, verticalInset - y * scale);
  context.beginPath();
  context.rect(x, y, sourceWidth, sourceHeight);
  context.clip();

  const options = {
    part,
    motion,
    transition,
    film,
    skipBg: true
  };
  if (drawScene === "nations") {
    drawNations(context, frame, options);
  } else if (drawScene === "spotlight") {
    drawSpotlight(context, frame, focusIndex, options);
  } else if (drawScene === "services") {
    drawServices(context, frame, focusIndex, {
      ...options,
      teamChange,
      carouselElapsed
    });
  } else if (drawScene === "carousel") {
    drawServicesRing(context, frame, {
      ...options,
      carouselElapsed,
      portrait
    });
  } else {
    drawFlagsRing(context, frame, options);
  }

  context.restore();
}

export function ScreenArt({
  source,
  mode,
  scene,
  generation,
  capture,
  label,
  focusedTeamId,
  onSelectTeam,
  onAdvance,
}: {
  source: ScreenFrameSource;
  mode: ScreenArtMode;
  scene: ScreenScene;
  generation: number;
  capture?: FlagLiveEvent;
  label: string;
  focusedTeamId?: string;
  onSelectTeam: (id: string) => void;
  onAdvance?: () => void;
}) {
  const { t } = useTranslation("public");
  const { ref, width, height } = useScreenLayout<HTMLElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const film = useRef<ServiceFilm | undefined>(undefined);
  useLayoutEffect(() => {
    if (scene !== "services" && scene !== "carousel") {
      return;
    }

    const player = new ServiceFilm(onAdvance);
    film.current = player;
    return () => {
      player.dispose();
      film.current = undefined;
    };
  }, [scene, generation, onAdvance]);
  const rowOverlay = useRef<HTMLDivElement>(null);
  const scores = useRef<ReturnType<typeof updateScreenScores>>(new Map());
  const previousGeneration = useRef(generation);
  const firstBlood = useRef(new FirstBloodQueue());
  const focusRef = useRef(focusedTeamId);
  const previousScene = useRef(scene);
  const previousSource = useRef(source);
  const change = useRef<{
    started: number;
    fromId?: string
  } | null>(null);
  const modelRef = useRef<ReturnType<typeof prepareScreenFrame> | null>(null);
  const drawRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const previous = previousSource.current;
    const roster = modelRef.current?.teamIndices;
    // Ranks change frequently, while flag positions are keyed by stable team IDs.
    const rosterChanged = roster && previous.teams !== source.teams &&
      (roster.size !== source.teams.length || source.teams.some((team) => !roster.has(team.id)));
    const servicesChanged = (scene === "services" || scene === "carousel") &&
      previous.tasks !== source.tasks && (previous.tasks.length !== source.tasks.length ||
        source.tasks.some((task, index) => previous.tasks[index]?.id !== task.id));
    const newLayout = previousScene.current !== scene || rosterChanged || servicesChanged;
    if (previousGeneration.current !== generation) {
      change.current = null;
      scores.current.clear();
      previousGeneration.current = generation;
    } else if (newLayout || focusRef.current !== focusedTeamId) {
      const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
      change.current = isMotionAllowed(preference) && document.documentElement.dataset.motion !== "off"
        ? {
          started: performance.now(),
          fromId: !newLayout && scene === "services" ? focusRef.current : undefined,
        }
        : null;
    }

    previousSource.current = source;
    previousScene.current = scene;
    focusRef.current = focusedTeamId;

    const now = Date.now() / 1000;
    scores.current = updateScreenScores(scores.current, source.teams, now);
    const announcements = firstBlood.current.update(generation, source.firstBlood, now);
    modelRef.current = prepareScreenFrame(source, scores.current, announcements);
    drawRef.current?.();
  }, [source, generation, focusedTeamId, scene]);

  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d", {
      alpha: false,
    });
    if (!element || !context || !width || !height) {
      return;
    }

    const maxAxis = 7_680;
    const maxPixels = 16_600_000;
    const rawDpr = Math.min(2, window.devicePixelRatio || 1);
    const areaCap = Math.sqrt(maxPixels / Math.max(1, width * height));
    const axisCap = maxAxis / Math.max(width, height);
    const dpr = Math.max(0.5, Math.min(rawDpr, axisCap, areaCap));
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (element.width !== pixelWidth || element.height !== pixelHeight) {
      element.width = pixelWidth;
      element.height = pixelHeight;
    }

    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const overlayScale = Math.min(width / FULL_BOUNDS[2], height / FULL_BOUNDS[3]);
    const overlayX = (width - FULL_BOUNDS[2] * overlayScale) / 2;
    const overlayY = (height - FULL_BOUNDS[3] * overlayScale) / 2;

    const draw = () => {
      const model = modelRef.current;
      if (!model) {
        return;
      }

      const now = Date.now();
      const motion = !preference.matches && document.documentElement.dataset.motion !== "off";
      const frame = model.frame(now / 1000, motion);
      const focusedId = focusRef.current;
      const focusIndex = focusedId ? model.teamIndices.get(focusedId) ?? 0 : 0;

      let transition: SceneTransition | undefined;
      let teamChange: TeamChange | undefined;
      if (change.current) {
        const { started, fromId } = change.current;
        const elapsed = performance.now() - started;
        const from = fromId ? model.teamIndices.get(fromId) : undefined;
        if (!motion || document.hidden || elapsed >= (from === undefined ? 500 : 750)) {
          change.current = null;
        } else if (from !== undefined) {
          teamChange = {
            from,
            elapsed
          };
        } else {
          transition = {
            mode: "enter",
            progress: elapsed / 500
          };
        }
      }

      // The scene renderers skip their own background, including in the letterbox margins.
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.fillStyle = "#0d0a33";
      context.fillRect(0, 0, pixelWidth, pixelHeight);

      drawSceneLayer(
        context,
        frame,
        pixelWidth,
        pixelHeight,
        scene,
        mode,
        focusIndex,
        now / 1000,
        motion,
        film.current,
        transition,
        teamChange,
      );

      const overlay = rowOverlay.current;
      if (overlay) {
        overlay.hidden = scene !== "nations";
        if (!overlay.hidden) {
          const { x, w, top, rowH } = nationsStandingsLayout(frame.N);
          overlay.style.left = `${overlayX + (x - 10) * overlayScale}px`;
          overlay.style.top = `${overlayY + top * overlayScale}px`;
          overlay.style.width = `${(w + 20) * overlayScale}px`;
          overlay.style.setProperty("--screen-hit-row", `${rowH * overlayScale}px`);
          for (const row of overlay.querySelectorAll<HTMLButtonElement>("button[data-team-id]")) {
            const index = model.teamIndices.get(row.dataset.teamId ?? "");
            if (index !== undefined) {
              row.style.transform = `translateY(${frame.scoreRank[index] * rowH * overlayScale}px)`;
            }
          }
        }
      }
    };

    drawRef.current = draw;

    let animation = 0;
    let last = -Infinity;
    const tick = (timestamp: number) => {
      const lowMotion = preference.matches || document.documentElement.dataset.motion === "off";
      // A nominal 60 Hz display can report 16 ms between frames. Allow for
      // timestamp rounding so it doesn't drop every second animation frame.
      if (timestamp - last >= (lowMotion ? 250 : 1000 / 60 - 1)) {
        draw();
        last = timestamp;
      }

      animation = window.requestAnimationFrame(tick);
    };

    let disposed = false;
    draw();
    void Promise.allSettled(FONTS.map((font) => document.fonts.load(font))).then(() => {
      if (!disposed) {
        draw();
      }
    });
    animation = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      drawRef.current = null;
      window.cancelAnimationFrame(animation);
    };
  }, [height, mode, scene, width]);

  return (
    <figure className="screen-art" ref={ref}>
      <canvas data-screen-art={scene} data-part={mode} ref={canvas} role="img" aria-label={label} />
      {mode === "full" && scene === "nations" && (
        <div className="screen-art__rows" role="group" aria-label={t("screens.standings")} ref={rowOverlay} hidden>
          {source.teams.map((team) => (
            <button type="button" key={team.id} data-team-id={team.id}
              aria-label={t("screens.openTeam", {
                team: team.name
              })} title={team.name}
              onClick={() => onSelectTeam(team.id)} />
          ))}
        </div>
      )}
      {capture && (
        <figcaption
          className="screen-art__description sr-only"
          data-capture={capture.id}
          data-from={capture.victimId}
          data-to={capture.attackerId}
        >
          {t("screens.captureSummary", {
            victim: capture.victimName,
            attacker: capture.attackerName,
            service: capture.taskName,
          })}
        </figcaption>
      )}
    </figure>
  );
}
