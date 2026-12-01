import { Button } from "@/components/ui/button";
import {
  AdminEntityLists,
  type AdminEntityKind,
} from "@/features/manage-entities/ui/AdminEntityLists";
import { CheckerStatusPanel } from "@/features/view-checker-status/ui/CheckerStatusPanel";
import { AdminShell } from "@/widgets/admin-shell/ui/AdminShell";
import { Plus } from "lucide-react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { TeamStatistics } from "./TeamStatistics";
import "./AdminEntitiesPage.css";

interface AdminEntitiesPageProps {
  kind: AdminEntityKind;
}

export function AdminEntitiesPage({ kind }: AdminEntitiesPageProps) {
  const { t } = useTranslation("admin");
  const isTeams = kind === "teams";

  return (
    <AdminShell>
      <div className={isTeams ? "admin-page" : "admin-page admin-page--services"}>
        <div className="admin-heading">
          <div>
            <p className="eyebrow">{t("common.organizerPanel")}</p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <h1>
                {isTeams
                  ? t("entities.teamsTitle")
                  : t("entities.servicesTitle")}
              </h1>
              <Button asChild variant="outline">
                <Link to={isTeams ? "/admin/team/create" : "/admin/task/create"}>
                  <Plus aria-hidden="true" />
                  {isTeams
                    ? t("scoreboard.addTeam")
                    : t("scoreboard.addService")}
                </Link>
              </Button>
            </div>
          </div>
        </div>
        <div className={`admin-entities-layout${isTeams ? " admin-entities-layout--teams" : ""}`}>
          <AdminEntityLists key={kind} kind={kind} />
          {isTeams ? <TeamStatistics /> : <CheckerStatusPanel />}
        </div>
      </div>
    </AdminShell>
  );
}
