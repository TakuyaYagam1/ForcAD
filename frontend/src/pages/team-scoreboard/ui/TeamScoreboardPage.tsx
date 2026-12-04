import { useLayoutEffect } from "react";
import { useLocation, useNavigationType, useParams } from "react-router-dom";
import { TeamScoreboardWidget } from "@/widgets/team-scoreboard/ui/TeamScoreboardWidget";
import { normalizeUuid } from "@/shared/lib/uuid";
import { useTranslation } from "react-i18next";

export function TeamScoreboardPage() {
  const { t } = useTranslation("public");
  const { teamId: rawTeamId } = useParams();
  const isInvalid = !normalizeUuid(rawTeamId);
  const { hash, key } = useLocation();
  const navigationType = useNavigationType();

  useLayoutEffect(() => {
    if (hash) {
      return;
    }

    const scrollToTop = () => {
      window.scrollTo({
        top: 0,
        left: 0,
        behavior: "instant",
      });
    };
    scrollToTop();

    if (navigationType === "POP") {
      // The browser can restore the history entry's scroll position after popstate.
      const frame = window.requestAnimationFrame(scrollToTop);
      return () => window.cancelAnimationFrame(frame);
    }
  }, [hash, key, navigationType]);

  if (isInvalid) {
    return (
      <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-100">
        {t("teamScoreboard.invalidIdWithValue", {
          id: rawTeamId ?? ""
        })}
      </div>
    );
  }

  return <TeamScoreboardWidget />;
}
