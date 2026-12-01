import { ScoreboardWidget } from "@/widgets/scoreboard/ui/ScoreboardWidget";
import type { ReactNode } from "react";

export function ScoreboardPage({ toolbarActions }: {
  toolbarActions?: ReactNode
}) {
  return <ScoreboardWidget toolbarActions={toolbarActions} />;
}
