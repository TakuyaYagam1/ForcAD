import { Component, lazy, Suspense, type ReactNode } from "react";
import { Routes, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import { RequireAdmin } from "./providers/RequireAdmin";
import { useTranslation } from "react-i18next";
import { AdminNotificationProvider } from "@/shared/ui/admin-notification/AdminNotification";
import { StatusesBar } from "@/features/view-scoreboard/ui/StatusesBar";
import { AppShell } from "@/shared/ui/layout/AppShell";
import { LoadingScreen } from "@/shared/ui/loading/LoadingScreen";

const ScoreboardPage = lazy(() => {
  return import("@/pages/scoreboard/ui/ScoreboardPage")
    .then(({ ScoreboardPage }) => {
      return {
        default: ScoreboardPage
      }
    })
});
const LiveScoreboardPage = lazy(() => {
  return import("@/pages/live-scoreboard/ui/LiveScoreboardPage")
    .then(({ LiveScoreboardPage }) => {
      return {
        default: LiveScoreboardPage
      }
    })
});
const LiveScreenPage = lazy(() => import("@/pages/live-screen/ui/LiveScreenPage").then(({ LiveScreenPage }) => ({
  default: LiveScreenPage,
})));
const TeamScoreboardPage = lazy(() => {
  return import("@/pages/team-scoreboard/ui/TeamScoreboardPage")
    .then(({ TeamScoreboardPage }) => {
      return {
        default: TeamScoreboardPage
      }
    })
});
const TeamsPage = lazy(() => {
  return import("@/pages/teams/ui/TeamsPage")
    .then(({ TeamsPage }) => {
      return {
        default: TeamsPage
      }
    })
});
const RulesPage = lazy(() => {
  return import("@/pages/rules/ui/RulesPage")
    .then(({ RulesPage }) => {
      return {
        default: RulesPage
      }
    })
});
const AdminLoginPage = lazy(() => {
  return import("@/pages/admin-login/ui/AdminLoginPage")
    .then(({ AdminLoginPage }) => {
      return {
        default: AdminLoginPage
      }
    })
});
const AdminScoreboardPage = lazy(() => {
  return import("@/pages/admin-scoreboard/ui/AdminScoreboardPage")
    .then(({ AdminScoreboardPage }) => {
      return {
        default: AdminScoreboardPage
      }
    })
});
const AdminEntitiesPage = lazy(() => {
  return import("@/pages/admin-entities/ui/AdminEntitiesPage")
    .then(({ AdminEntitiesPage }) => {
      return {
        default: AdminEntitiesPage
      }
    })
});
const TeamAdminPage = lazy(() => {
  return import("@/pages/admin-team/ui/TeamAdminPage")
    .then(({ TeamAdminPage }) => {
      return {
        default: TeamAdminPage
      }
    })
});
const TaskAdminPage = lazy(() => {
  return import("@/pages/admin-task/ui/TaskAdminPage")
    .then(({ TaskAdminPage }) => {
      return {
        default: TaskAdminPage
      }
    })
});
const AdminTeamTaskLogPage = lazy(() => {
  return import("@/pages/admin-team-task-log/ui/AdminTeamTaskLogPage")
    .then(({ AdminTeamTaskLogPage }) => {
      return {
        default: AdminTeamTaskLogPage
      }
    })
});

function RouteFallback({ failed = false, standalone }: {
  failed?: boolean;
  standalone: boolean;
}) {
  const { t } = useTranslation("shell");
  const message = failed ? (
    <section className="empty-state" role="alert">
      <h2>{t("loadFailed")}</h2>
      <p>{t("loadHelp")}</p>
      <button
        className="rounded-md border border-white/15 px-4 py-2 text-sm text-slate-100 hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
        type="button"
        onClick={() => {
          window.location.reload();
        }}
      >
        {t("reload")}
      </button>
    </section>
  ) : (
    <LoadingScreen label={t("loading")} fullscreen={standalone} />
  );
  return standalone ? (
    <main id="main-content" className={failed ? "site-main" : undefined}>{message}</main>
  ) : message;
}

class RouteErrorBoundary extends Component<
  {
    children: ReactNode;
    standalone: boolean;
  },
  {
    hasError: boolean
  }
> {
  state = {
    hasError: false
  };

  static getDerivedStateFromError() {
    return {
      hasError: true
    };
  }

  render() {
    if (this.state.hasError) {
      return <RouteFallback failed standalone={this.props.standalone} />;
    }

    return this.props.children;
  }
}

function RouteContent({ standalone = false, preserveSearch = false }: {
  standalone?: boolean;
  preserveSearch?: boolean;
}) {
  const { key, pathname } = useLocation();

  return (
    <RouteErrorBoundary key={preserveSearch ? pathname : key} standalone={standalone}>
      <Suspense fallback={<RouteFallback standalone={standalone} />}>
        <Outlet />
      </Suspense>
    </RouteErrorBoundary>
  );
}

interface AppProps {
  demoControls?: ReactNode;
}

function AppRoutes({ demoControls }: AppProps) {
  return (
    <Routes>
      <Route
        element={
          <AppShell headerProgress={<StatusesBar />}>
            <RouteContent />
          </AppShell>
        }
      >
        <Route index element={<ScoreboardPage toolbarActions={demoControls} />} />
        <Route path="/live" element={<LiveScoreboardPage />} />
        <Route path="/teams" element={<TeamsPage />} />
        <Route path="/team/:teamId" element={<TeamScoreboardPage />} />
        <Route path="/rules" element={<RulesPage />} />
      </Route>
      <Route element={<RouteContent standalone preserveSearch />}>
        <Route path="/live/screen/:screenId?" element={<LiveScreenPage />} />
      </Route>
      <Route element={<RouteContent standalone />}>
        <Route path="/admin/login" element={<AdminLoginPage />} />
        <Route
          path="/admin/scoreboard"
          element={
            <RequireAdmin>
              <AdminScoreboardPage toolbarActions={demoControls} />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/teams"
          element={
            <RequireAdmin>
              <AdminEntitiesPage kind="teams" />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/services"
          element={
            <RequireAdmin>
              <AdminEntitiesPage kind="services" />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/task/:taskId"
          element={
            <RequireAdmin>
              <TaskAdminPage />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/teamtask_log/team/:teamId/task/:taskId"
          element={
            <RequireAdmin>
              <AdminTeamTaskLogPage />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/team/create"
          element={
            <RequireAdmin>
              <TeamAdminPage mode="create" />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/task/create"
          element={
            <RequireAdmin>
              <TaskAdminPage mode="create" />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/team/:teamId"
          element={
            <RequireAdmin>
              <TeamAdminPage mode="edit" />
            </RequireAdmin>
          }
        />
        <Route path="/admin" element={<Navigate to="/admin/scoreboard" replace />} />
        <Route path="/admin/create_task" element={<Navigate to="/admin/task/create" replace />} />
        <Route path="/admin/create_team" element={<Navigate to="/admin/team/create" replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App({ demoControls }: AppProps) {
  return (
    <AdminNotificationProvider>
      <AppRoutes demoControls={demoControls} />
    </AdminNotificationProvider>
  );
}
