import type { ScreenFrame } from "../model/screenFrame";

export type RenderPart = "full" | "map" | "panel";

export interface SceneTransition {
  mode: "enter" | "steady" | "exit";
  progress: number;
}

export interface DrawOptions {
  part?: RenderPart;
  motion?: boolean;
  skipBg?: boolean;
  transition?: SceneTransition;
  phase?: number;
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
  options?: DrawOptions,
): void;
