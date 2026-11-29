import { useTranslation } from "react-i18next";

import { formatScore } from "@/shared/lib/formatScore";
import { useAnimatedScore } from "./useAnimatedScore";

export function ScoreValue({ value, motionEpoch = 0 }: {
  value: number;
  motionEpoch?: number;
}) {
  const { t } = useTranslation("common");
  const score = Number.isFinite(value) ? Math.round(value) : 0;
  const ref = useAnimatedScore<HTMLSpanElement>(score, 1, motionEpoch);

  return (
    <span
      className="score-value"
      ref={ref}
      aria-label={t("score.ariaLabel", {
        value: formatScore(score)
      })}
    >
      {formatScore(score)}
    </span>
  );
}
