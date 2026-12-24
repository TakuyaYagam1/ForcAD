import { useTranslation } from "react-i18next";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";

export function GameStatusBanners({ showPublicFreeze = true }: {
  showPublicFreeze?: boolean;
}) {
  const { t } = useTranslation("shell");
  const phase = useScoreboardStore((state) => state.phase);
  const round = useScoreboardStore((state) => state.runtimeRound ?? state.round);
  const roundLimit = useScoreboardStore((state) => state.roundLimit);
  const publicBoardFrozen = useScoreboardStore((state) => state.publicBoardFrozen);
  const publicBoardFreezeRounds = useScoreboardStore((state) => state.publicScoreboardFreezeRounds);
  const banners: {
    key: string;
    className: string;
    text: string;
  }[] = [];

  if (phase === "paused") {
    banners.push({
      key: "paused",
      className: "game-status-banner game-status-banner--paused",
      text: t("paused"),
    });
  }

  if (showPublicFreeze && publicBoardFrozen && phase !== "finished") {
    banners.push({
      key: "frozen",
      className: "game-status-banner game-status-banner--frozen",
      text: publicBoardFreezeRounds > 0
        ? t("frozenWithRounds", {
          count: Math.max(0, (roundLimit ?? round) - round + 1),
        })
        : t("frozen"),
    });
  }

  if (banners.length === 0) {
    return null;
  }

  return (
    <div className="game-status-banners" aria-live="polite">
      {banners.map((banner) => {
        return <p className={banner.className} key={banner.key} role="status">{banner.text}</p>;
      })}
    </div>
  );
}
