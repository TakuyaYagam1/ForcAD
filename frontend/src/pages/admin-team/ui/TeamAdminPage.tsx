import { Button } from "@/components/ui/button";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import type { TeamDraft } from "@/entities/team/model/types";
import {
  createTeamAdmin,
  fetchTeamAdmin,
  updateTeamAdmin,
} from "@/entities/team/api/admin";
import { apiErrorMessage, isStaleVersionError } from "@/shared/lib/apiError";
import {
  formatTeamValidationIssue,
  getTeamValidationIssue,
} from "@/shared/lib/adminValidation";
import type { TeamValidationIssue } from "@/shared/lib/adminValidation";
import { queryClient } from "@/shared/lib/queryClient";
import { ArrowLeft } from "lucide-react";
import { TeamForm } from "./TeamForm";
import { normalizeUuid } from "@/shared/lib/uuid";
import { useTranslation } from "react-i18next";
import { AdminShell } from "@/widgets/admin-shell/ui/AdminShell";
import { useAdminNotification } from "@/shared/ui/admin-notification/useAdminNotification";

type TeamPageError =
  | {
    kind: "invalidId"
  }
  | {
    kind: "validation";
    issue: TeamValidationIssue
  }
  | {
    kind: "staleVersion"
  }
  | {
    kind: "request";
    operation: "load" | "save";
    cause: unknown
  };

interface TeamAdminPageProps {
  mode?: "create" | "edit";
}

export function TeamAdminPage({ mode }: TeamAdminPageProps) {
  const { t } = useTranslation("admin");
  const notify = useAdminNotification();
  const { teamId: teamIdParam } = useParams<{
    teamId?: string
  }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [team, setTeam] = useState<TeamDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<TeamPageError | null>(null);
  const [loadErrorKey, setLoadErrorKey] = useState<string | null>(null);
  const playerDraft = useRef<TeamDraft | null>(null);
  const persistedActive = useRef<boolean | null>(null);
  const savedVersion = useRef<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);

  const isCreate = mode === "create" || !teamIdParam;
  const teamId = !isCreate ? (normalizeUuid(teamIdParam) ?? null) : null;
  const routeKey = useRef(location.key);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const canSave =
    loadedKey === location.key && !!team && (isCreate || team.id === teamId);
  const isStaleVersion = error?.kind === "staleVersion";

  useLayoutEffect(() => {
    routeKey.current = location.key;
  }, [location.key]);

  useEffect(() => {
    let cancelled = false;

    async function loadTeam() {
      setLoading(true);
      setTeam(null);
      setLoadedKey(null);
      setSaving(false);
      setError(null);
      setLoadErrorKey(null);
      savedVersion.current = null;
      setReloading(false);
      setReloadFailed(false);
      playerDraft.current = null;
      persistedActive.current = null;

      try {
        if (isCreate) {
          const emptyTeam: TeamDraft = {
            id: null,
            name: "",
            ip: "",
            token: "",
            kind: "player",
            logo_path: "",
            highlighted: false,
            active: true,
          };
          playerDraft.current = emptyTeam;
          if (!cancelled) {
            setTeam(emptyTeam);
            setLoadedKey(location.key);
          }
        } else if (teamId !== null) {
          const loadedTeam = await fetchTeamAdmin(teamId);
          if (!cancelled) {
            const { version, ...teamDraft } = loadedTeam;
            savedVersion.current = version;
            persistedActive.current = loadedTeam.active;
            setTeam({
              ...teamDraft,
              logo_path: loadedTeam.logo_path ?? ""
            });
            setLoadedKey(location.key);
          }
        } else if (!cancelled) {
          setLoadErrorKey(location.key);
          setError({
            kind: "invalidId"
          });
        }
      } catch (loadError: unknown) {
        console.error(loadError);
        if (!cancelled) {
          setLoadErrorKey(location.key);
          setError({
            kind: "request",
            operation: "load",
            cause: loadError
          });
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadTeam();

    return () => {
      cancelled = true;
    };
  }, [isCreate, teamId, location.key]);

  const handleChange = <Field extends keyof TeamDraft,>(
    field: Field,
    value: TeamDraft[Field],
  ) => {
    setTeam((currentTeam) => {
      if (!currentTeam) {
        return currentTeam;
      }

      if (field === "kind") {
        if (!isCreate || currentTeam.kind === value) {
          return currentTeam;
        }

        if (value === "npc") {
          playerDraft.current = currentTeam;
          return {
            ...currentTeam,
            name: "NPC",
            token: "",
            kind: "npc",
            logo_path: "",
            highlighted: false,
            active: true
          };
        }

        if (value === "player") {
          return playerDraft.current ?? {
            ...currentTeam,
            kind: "player"
          };
        }

        return currentTeam;
      }

      return {
        ...currentTeam,
        [field]: value
      };
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!team || !canSave || saving || isStaleVersion) {
      return;
    }

    const validationError = getTeamValidationIssue(team, isCreate);
    if (validationError) {
      setError({
        kind: "validation",
        issue: validationError
      });
      return;
    }

    const submittedRouteKey = location.key;
    setSaving(true);
    setError(null);

    try {
      const payload: Omit<TeamDraft, "id"> & {
        id?: TeamDraft["id"]
      } = {
        ...team
      };
      delete payload.id;
      if (isCreate) {
        const createdTeam = await createTeamAdmin(payload);
        if (routeKey.current === submittedRouteKey) {
          notify(t("team.created"));
          navigate(`/admin/team/${createdTeam.id}`, {
            replace: true
          });
        }
      } else if (teamId != null) {
        const version = savedVersion.current;
        if (version === null) {
          return;
        }

        const updatedTeam = await updateTeamAdmin(teamId, {
          ...payload,
          version
        });
        if (routeKey.current === submittedRouteKey) {
          const activeChanged = persistedActive.current !== null
            && persistedActive.current !== updatedTeam.active;
          persistedActive.current = updatedTeam.active;
          const { version: updatedVersion, ...updatedDraft } = updatedTeam;
          savedVersion.current = updatedVersion;
          setTeam({
            ...updatedDraft,
            logo_path: updatedTeam.logo_path ?? ""
          });
          notify(activeChanged
            ? t(updatedTeam.active ? "team.activated" : "team.deactivated")
            : t("team.saved"));
        }
      }

      await queryClient.invalidateQueries({
        queryKey: ["admin-teams"]
      });
    } catch (saveError: unknown) {
      if (routeKey.current === submittedRouteKey) {
        if (isStaleVersionError(saveError)) {
          setError({
            kind: "staleVersion"
          });
        } else {
          setError({
            kind: "request",
            operation: "save",
            cause: saveError
          });
        }
      }
    } finally {
      if (routeKey.current === submittedRouteKey) {
        setSaving(false);
      }
    }
  };

  const handleReloadLatest = async () => {
    if (!isStaleVersion || teamId === null || reloading) {
      return;
    }

    const submittedRouteKey = location.key;
    const submittedTeamId = teamId;
    setReloading(true);
    setReloadFailed(false);

    try {
      const latestTeam = await fetchTeamAdmin(submittedTeamId);
      if (routeKey.current !== submittedRouteKey) {
        return;
      }

      if (latestTeam.id !== submittedTeamId) {
        setReloadFailed(true);
        return;
      }

      const { version, ...latestDraft } = latestTeam;
      savedVersion.current = version;
      persistedActive.current = latestTeam.active;
      setTeam({
        ...latestDraft,
        logo_path: latestTeam.logo_path ?? ""
      });
      setError(null);
    } catch (reloadError: unknown) {
      console.error(reloadError);
      if (routeKey.current === submittedRouteKey) {
        setReloadFailed(true);
      }
    } finally {
      if (routeKey.current === submittedRouteKey) {
        setReloading(false);
      }
    }
  };

  const isCurrentRouteLoading =
    loading || (loadedKey !== location.key && loadErrorKey !== location.key);

  const errorMessage = error === null
    ? null
    : error.kind === "invalidId"
      ? t("team.invalidId")
      : error.kind === "validation"
        ? formatTeamValidationIssue(error.issue)
        : error.kind === "staleVersion"
          ? t("errors.staleVersion")
          : error.operation === "load"
            ? apiErrorMessage(error.cause, t("errors.loadData"))
            : apiErrorMessage(error.cause, t("errors.saveData"));

  return (
    <AdminShell>
      <div className="admin-page">
        <Link to="/admin/scoreboard" className="back-link admin-back-link">
          <ArrowLeft size={18} aria-hidden="true" />
          {t("common.backToDashboard")}
        </Link>
        <div className="admin-heading">
          <div>
            <p className="eyebrow">{t("common.organizerPanel")}</p>
            <h1>{isCreate ? t("team.createTitle") : t("team.editTitle")}</h1>
            <p className="text-xs text-slate-400">{t("team.pageDescription")}</p>
          </div>
        </div>

        {isCurrentRouteLoading ? (
          <div className="text-sm text-slate-400">{t("common.loadingData")}</div>
        ) : !team || !canSave ? (
          <div className="text-sm text-red-300">
            {errorMessage ?? t("team.notFound")}
          </div>
        ) : (
          <>
            {errorMessage && (
              <div className="notice mb-4" role="alert">
                <p>{errorMessage}</p>
                {isStaleVersion && reloadFailed && (
                  <p>{t("errors.staleReloadFailed")}</p>
                )}
                {isStaleVersion && (
                  <Button
                    className="mt-3"
                    type="button"
                    variant="outline"
                    disabled={reloading}
                    onClick={() => {
                      void handleReloadLatest();
                    }}
                  >
                    {reloading
                      ? t("errors.staleReloading")
                      : t("errors.staleReload")}
                  </Button>
                )}
              </div>
            )}
            <TeamForm
              team={team}
              isCreate={isCreate}
              saving={saving}
              reloading={reloading}
              staleVersion={isStaleVersion}
              canSave={canSave}
              onChange={handleChange}
              onSubmit={handleSubmit}
              onCancel={() => {
                return navigate("/admin/scoreboard")
              }}
            />
          </>
        )}
      </div>
    </AdminShell>
  );
}
