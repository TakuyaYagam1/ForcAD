import { useLayoutEffect, useRef } from "react";
import { isMotionAllowed } from "@/shared/lib/motionPreference";
import {
  drawNations,
  drawSpotlight,
  nationsStandingsLayout,
  type SceneTransition,
} from "../renderer/index.js";
import {
  prepareScreenFrame,
  updateScreenScores,
  type ScoreMotion,
  type ScreenFrame,
  type ScreenFrameSource,
} from "../model/screenFrame";
import { useScreenLayout } from "../model/useScreenLayout";

const FULL_WIDTH = 1920;
const FULL_HEIGHT = 1080;
const FONTS = [
  '400 20px "Inter Tight"',
  '500 20px "Inter Tight"',
  '700 20px "Inter Tight"',
  '400 20px monospace',
  '500 20px monospace',
  '600 20px monospace',
];

type Scene = "nations" | "spotlight";

interface ScreenFrameModel {
  frame: (time: number, motion: boolean) => ScreenFrame;
  teamIndices: Map<string, number>;
}

function drawScene(
  context: CanvasRenderingContext2D,
  frame: ScreenFrame,
  scene: Scene,
  focusIndex: number,
  pixelWidth: number,
  pixelHeight: number,
  motion: boolean,
  transition?: SceneTransition,
) {
  const scale = Math.min(pixelWidth / FULL_WIDTH, pixelHeight / FULL_HEIGHT);
  const offsetX = (pixelWidth - FULL_WIDTH * scale) / 2;
  const offsetY = (pixelHeight - FULL_HEIGHT * scale) / 2;
  context.save();
  context.setTransform(scale, 0, 0, scale, offsetX, offsetY);
  context.beginPath();
  context.rect(0, 0, FULL_WIDTH, FULL_HEIGHT);
  context.clip();
  const options = {
    part: "full" as const,
    motion,
    skipBg: true,
    transition,
  };
  if (scene === "spotlight") {
    drawSpotlight(context, frame, focusIndex, options);
  } else {
    drawNations(context, frame, options);
  }

  context.restore();
}

export function ScreenArt({
  source,
  scene,
  generation,
  label,
  focusedTeamId,
  onSelectTeam,
}: {
  source: ScreenFrameSource;
  scene: Scene;
  generation: number;
  label: string;
  focusedTeamId?: string;
  onSelectTeam: (id: string) => void;
}) {
  const { ref, width, height } = useScreenLayout<HTMLElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const rowOverlay = useRef<HTMLDivElement>(null);
  const modelRef = useRef<ScreenFrameModel | null>(null);
  const scores = useRef<Map<string, ScoreMotion>>(new Map());
  const previousGeneration = useRef(generation);
  const previousScene = useRef(scene);
  const previousSource = useRef(source);
  const focusRef = useRef(focusedTeamId);
  const transitionRef = useRef<{
    started: number;
    scene: Scene
  } | null>(null);
  const drawRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const previous = previousSource.current;
    const roster = modelRef.current?.teamIndices;
    const rosterChanged = roster && previous.teams !== source.teams &&
      (roster.size !== source.teams.length || source.teams.some((team) => !roster.has(team.id)));
    if (previousGeneration.current !== generation) {
      scores.current.clear();
      previousGeneration.current = generation;
    } else if (previousScene.current !== scene || rosterChanged || focusRef.current !== focusedTeamId) {
      const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
      if (isMotionAllowed(preference) && document.documentElement.dataset.motion !== "off") {
        transitionRef.current = {
          started: performance.now(),
          scene
        };
      } else {
        transitionRef.current = null;
      }
    }

    previousSource.current = source;
    previousScene.current = scene;
    focusRef.current = focusedTeamId;
    const now = Date.now() / 1000;
    scores.current = updateScreenScores(scores.current, source.teams, now);
    modelRef.current = prepareScreenFrame(source, scores.current, []);
    drawRef.current?.();
  }, [source, generation, focusedTeamId, scene]);

  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d", {
      alpha: false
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
    const overlayScale = Math.min(width / FULL_WIDTH, height / FULL_HEIGHT);
    const overlayX = (width - FULL_WIDTH * overlayScale) / 2;
    const overlayY = (height - FULL_HEIGHT * overlayScale) / 2;
    const draw = () => {
      const model = modelRef.current;
      if (!model) {
        return;
      }

      const now = Date.now();
      const motion = !preference.matches && document.documentElement.dataset.motion !== "off";
      const frame = model.frame(now / 1000, motion);
      const focusIndex = focusRef.current ? model.teamIndices.get(focusRef.current) ?? 0 : 0;
      let transition: SceneTransition | undefined;
      const activeTransition = transitionRef.current;
      if (activeTransition) {
        const elapsed = performance.now() - activeTransition.started;
        if (!motion || document.hidden || elapsed >= 650) {
          transitionRef.current = null;
        } else {
          transition = {
            mode: "enter",
            progress: elapsed / 650
          };
        }
      }

      context.setTransform(1, 0, 0, 1, 0, 0);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.fillStyle = "#07111B";
      context.fillRect(0, 0, pixelWidth, pixelHeight);
      drawScene(context, frame, scene, focusIndex, pixelWidth, pixelHeight, motion, transition);

      const overlay = rowOverlay.current;
      if (overlay) {
        overlay.hidden = scene !== "nations";
        if (!overlay.hidden) {
          const layout = nationsStandingsLayout(frame.N);
          const left = `${overlayX + (layout.x - 10) * overlayScale}px`;
          const top = `${overlayY + layout.top * overlayScale}px`;
          const overlayWidth = `${(layout.w + 20) * overlayScale}px`;
          const hitRow = `${layout.rowH * overlayScale}px`;
          if (overlay.style.left !== left) {
            overlay.style.left = left;
          }

          if (overlay.style.top !== top) {
            overlay.style.top = top;
          }

          if (overlay.style.width !== overlayWidth) {
            overlay.style.width = overlayWidth;
          }

          if (overlay.style.getPropertyValue("--screen-hit-row") !== hitRow) {
            overlay.style.setProperty("--screen-hit-row", hitRow);
          }

          for (const row of overlay.querySelectorAll<HTMLButtonElement>("button[data-team-id]")) {
            const index = model.teamIndices.get(row.dataset.teamId ?? "");
            if (index !== undefined) {
              const transform = `translateY(${frame.scoreRank[index] * layout.rowH * overlayScale}px)`;
              if (row.style.transform !== transform) {
                row.style.transform = transform;
              }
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
  }, [height, scene, width]);

  return (
    <figure className="live-circle-art" ref={ref}>
      <canvas data-screen-art={scene} ref={canvas} role="img" aria-label={label} />
      <div className="live-circle-art__rows" role="group" aria-label="Standings" ref={rowOverlay} hidden>
        {source.teams.map((team) => (
          <button
            type="button"
            key={team.id}
            data-team-id={team.id}
            aria-label={`Open team ${team.name}`}
            title={team.name}
            onClick={() => onSelectTeam(team.id)}
          />
        ))}
      </div>
    </figure>
  );
}
