// src/shared/config/statuses.ts

import { i18n } from "../i18n/index.ts";

export const STATUS_OK = 101 as const;

export type ScoreboardStatusCode = typeof STATUS_OK | 102 | 103 | 104 | 110;

export interface ScoreboardStatusMeta {
  code: ScoreboardStatusCode;
  label: string;
  description?: string;
  color: string; // Hex color for the cell background
  foreground: string; // High-contrast ink color for text on the cell background
  badgeClassName?: string; // Tailwind classes for the badge
}

type StatusDefinition = Omit<ScoreboardStatusMeta, "description">;

const statusDescriptionKeys = {
  [STATUS_OK]: "status.ok.description",
  102: "status.corrupt.description",
  103: "status.mumble.description",
  104: "status.down.description",
  110: "status.checkerError.description",
} as const satisfies Record<ScoreboardStatusCode, string>;

const statusDefinitions: StatusDefinition[] = [
  {
    code: STATUS_OK,
    label: "UP",
    color: "#E4FA48",
    foreground: "#0D0A33",
    badgeClassName: "bg-[#E4FA48]/20 text-[#E4FA48] border-[#E4FA48]/45",
  },
  {
    code: 102,
    label: "CORRUPT",
    color: "#F59E0B",
    foreground: "#0D0A33",
    badgeClassName: "bg-amber-500/20 text-amber-300 border-amber-500/45",
  },
  {
    code: 103,
    label: "MUMBLE",
    color: "#697EF6",
    foreground: "#FFFFFF",
    badgeClassName: "bg-[#697EF6]/25 text-[#C7D2FF] border-[#697EF6]/50",
  },
  {
    code: 104,
    label: "DOWN",
    color: "#FF3355",
    foreground: "#FFFFFF",
    badgeClassName: "bg-[#FF3355]/20 text-[#FF8CA0] border-[#FF3355]/45",
  },
  {
    code: 110,
    label: "CHECK FAILED",
    color: "#433F78",
    foreground: "#EDF2F6",
    badgeClassName: "bg-indigo-400/20 text-indigo-200 border-indigo-400/40",
  },
];

function createStatusMeta(definition: StatusDefinition): ScoreboardStatusMeta {
  const descriptionKey = statusDescriptionKeys[definition.code];

  return {
    ...definition,
    get description() {
      return String(i18n.t(descriptionKey, {
        ns: "common"
      }));
    },
  };
}

export const SCOREBOARD_STATUSES: ScoreboardStatusMeta[] =
  statusDefinitions.map(createStatusMeta);

export const STATUS_COLOR_BY_CODE: Record<number, string> = Object.fromEntries(
  SCOREBOARD_STATUSES.map((s) => {
    return [s.code, s.color]
  }),
);

export const STATUS_META_BY_CODE: Record<number, ScoreboardStatusMeta> =
  Object.fromEntries(SCOREBOARD_STATUSES.map((s) => {
    return [s.code, s]
  }));
