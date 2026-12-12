import type { ScreenFrame } from "../model/screenFrame";

export type RenderPart = "full" | "map" | "panel" | "carousel" | "left";

export interface SceneTransition {
  mode: "enter" | "steady" | "exit";
  progress: number;
}

export interface DrawOptions {
  part?: RenderPart;
  motion?: boolean;
  skipBg?: boolean;
  film?: import("./serviceFilm").ServiceFilm;
  transition?: SceneTransition;
}

export function drawNations(
  context: CanvasRenderingContext2D,
  frame: ScreenFrame,
  options?: DrawOptions,
): void;

export function nationsStandingsLayout(teamCount: number): {
  x: number;
  y: number;
  w: number;
  rowH: number;
  top: number;
};

export function drawSpotlight(
  context: CanvasRenderingContext2D,
  frame: ScreenFrame,
  focusIndex: number,
  options?: DrawOptions & {
    phase?: number;
  },
): void;

export interface TeamChange {
  from: number;
  elapsed: number;
}

export function drawServices(
  context: CanvasRenderingContext2D,
  frame: ScreenFrame,
  focusIndex: number,
  options?: DrawOptions & {
    carouselElapsed?: number;
    teamChange?: TeamChange;
  },
): void;

export function drawOverview(
  context: CanvasRenderingContext2D,
  frame: ScreenFrame,
  options?: DrawOptions,
): void;

export function drawFlagsRing(
  context: CanvasRenderingContext2D,
  frame: ScreenFrame,
  options?: DrawOptions,
): void;

export function drawServicesRing(
  context: CanvasRenderingContext2D,
  frame: ScreenFrame,
  options?: DrawOptions & {
    carouselElapsed?: number;
    portrait?: boolean;
  },
): void;
