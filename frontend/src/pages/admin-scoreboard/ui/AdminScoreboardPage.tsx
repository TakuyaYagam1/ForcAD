import { Button } from "@/components/ui/button";
import { StatusesBar } from "@/features/view-scoreboard/ui/StatusesBar";
import { GameControls } from "@/features/manage-game/ui/GameControls";
import { GameSettings } from "@/features/manage-game/ui/GameSettings";
import { AdminShell } from "@/widgets/admin-shell/ui/AdminShell";
import { ScoreboardWidget } from "@/widgets/scoreboard/ui/ScoreboardWidget";
import { Plus } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { AnnouncementComposer } from "./AnnouncementComposer";
import "./AdminScoreboardPage.css";

export function AdminScoreboardPage({ toolbarActions }: {
  toolbarActions?: ReactNode
}) {
  const { t } = useTranslation("admin");
  const navigate = useNavigate();
  return (
    <AdminShell headerProgress={<StatusesBar />}>
      <div className="admin-page admin-page--scoreboard">
        <h1 className="admin-dashboard-title">{t("scoreboard.title")}</h1>
        <div className="admin-dashboard-actions">
          <div className="admin-dashboard-group">
            <h2>{t("scoreboard.matchControls")}</h2>
            <GameControls />
          </div>
          <div className="admin-dashboard-group">
            <h2>{t("scoreboard.rosterControls")}</h2>
            <div className="admin-dashboard-buttons">
              <Button
                variant="outline"
                onClick={() => {
                  return navigate("/admin/team/create")
                }}
              >
                <Plus />
                {t("scoreboard.addTeam")}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  return navigate("/admin/task/create")
                }}
              >
                <Plus />
                {t("scoreboard.addService")}
              </Button>
            </div>
          </div>
          <div className="admin-dashboard-group">
            <h2>{t("scoreboard.settingsControls")}</h2>
            <div className="admin-dashboard-buttons">
              <AnnouncementComposer />
              <GameSettings />
            </div>
          </div>
        </div>
        <ScoreboardWidget
          admin
          toolbarActions={toolbarActions}
          onTeamClick={(teamId) => {
            return navigate(`/admin/team/${teamId}`)
          }}
          onTaskClick={(taskId) => {
            return navigate(`/admin/task/${taskId}`)
          }}
        />
      </div>
    </AdminShell>
  );
}
