import { Button } from "@/components/ui/button";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import type { TaskDraft } from "@/entities/task/model/types";
import {
  createTaskAdmin,
  fetchTaskAdmin,
  updateTaskAdmin,
} from "@/entities/task/api/admin";
import { apiErrorMessage, isStaleVersionError } from "@/shared/lib/apiError";
import {
  formatTaskValidationIssue,
  getTaskValidationIssue,
} from "@/shared/lib/adminValidation";
import type { TaskValidationIssue } from "@/shared/lib/adminValidation";
import { queryClient } from "@/shared/lib/queryClient";
import { ArrowLeft } from "lucide-react";
import { TaskForm } from "./TaskForm";
import { normalizeUuid } from "@/shared/lib/uuid";
import { useTranslation } from "react-i18next";
import { AdminShell } from "@/widgets/admin-shell/ui/AdminShell";
import { useAdminNotification } from "@/shared/ui/admin-notification/useAdminNotification";

type TaskPageError =
  | {
    kind: "invalidId"
  }
  | {
    kind: "validation";
    issue: TaskValidationIssue
  }
  | {
    kind: "staleVersion"
  }
  | {
    kind: "request";
    operation: "load" | "save";
    cause: unknown
  };

interface TaskAdminPageProps {
  mode?: "create" | "edit";
}

export function TaskAdminPage({ mode }: TaskAdminPageProps) {
  const { t } = useTranslation("admin");
  const notify = useAdminNotification();
  const { taskId: taskIdParam } = useParams<{
    taskId?: string
  }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [task, setTask] = useState<TaskDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<TaskPageError | null>(null);
  const [loadErrorKey, setLoadErrorKey] = useState<string | null>(null);
  const persistedActive = useRef<boolean | null>(null);
  const [savedVersion, setSavedVersion] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);

  const isCreate = mode === "create" || !taskIdParam;
  const taskId = !isCreate ? (normalizeUuid(taskIdParam) ?? null) : null;
  const routeKey = useRef(location.key);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const canSave =
    loadedKey === location.key && !!task && (isCreate || task.id === taskId);
  const isStaleVersion = error?.kind === "staleVersion";

  useLayoutEffect(() => {
    routeKey.current = location.key;
  }, [location.key]);

  useEffect(() => {
    let cancelled = false;

    async function loadTask() {
      setLoading(true);
      setTask(null);
      setLoadedKey(null);
      setSaving(false);
      setError(null);
      setLoadErrorKey(null);
      setSavedVersion(null);
      setReloading(false);
      setReloadFailed(false);
      persistedActive.current = null;

      try {
        if (isCreate) {
          const emptyTask: TaskDraft = {
            id: null,
            name: "",
            checker: "",
            gets: 1,
            puts: 1,
            places: 1,
            checker_timeout: 20,
            checker_type: "hackerdom",
            env_path: "",
            get_period: 10,
            default_score: 2500,
            active: true,
          };
          if (!cancelled) {
            setTask(emptyTask);
            setLoadedKey(location.key);
          }
        } else if (taskId !== null) {
          const loadedTask = await fetchTaskAdmin(taskId);
          if (!cancelled) {
            const { version, ...taskDraft } = loadedTask;
            setSavedVersion(version);
            persistedActive.current = loadedTask.active;
            setTask({
              ...taskDraft,
              env_path: loadedTask.env_path ?? ""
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

    void loadTask();

    return () => {
      cancelled = true;
    };
  }, [isCreate, taskId, location.key]);

  const handleChange = <Field extends keyof TaskDraft,>(
    field: Field,
    value: TaskDraft[Field],
  ) => {
    setTask((currentTask) => {
      return currentTask ? {
        ...currentTask,
        [field]: value
      } : currentTask
    },
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!task || !canSave || saving || isStaleVersion) {
      return;
    }

    const validationError = getTaskValidationIssue(task);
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
      const payload: Omit<TaskDraft, "id"> & {
        id?: TaskDraft["id"]
      } = {
        ...task
      };
      delete payload.id;
      if (isCreate) {
        const createdTask = await createTaskAdmin(payload);
        if (routeKey.current === submittedRouteKey) {
          notify(t("task.created"));
          navigate(`/admin/task/${createdTask.id}`, {
            replace: true
          });
        }
      } else if (taskId != null) {
        const version = savedVersion;
        if (version === null) {
          return;
        }

        const updatedTask = await updateTaskAdmin(taskId, {
          ...payload,
          version
        });
        if (routeKey.current === submittedRouteKey) {
          const activeChanged = persistedActive.current !== null
            && persistedActive.current !== updatedTask.active;
          persistedActive.current = updatedTask.active;
          const { version: updatedVersion, ...updatedDraft } = updatedTask;
          setSavedVersion(updatedVersion);
          setTask({
            ...updatedDraft,
            env_path: updatedTask.env_path ?? ""
          });
          notify(activeChanged
            ? t(updatedTask.active ? "task.activated" : "task.deactivated")
            : t("task.saved"));
        }
      }

      await queryClient.invalidateQueries({
        queryKey: ["admin-tasks"]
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
    if (!isStaleVersion || taskId === null || reloading) {
      return;
    }

    const submittedRouteKey = location.key;
    const submittedTaskId = taskId;
    setReloading(true);
    setReloadFailed(false);

    try {
      const latestTask = await fetchTaskAdmin(submittedTaskId);
      if (routeKey.current !== submittedRouteKey) {
        return;
      }

      if (latestTask.id !== submittedTaskId) {
        setReloadFailed(true);
        return;
      }

      const { version, ...latestDraft } = latestTask;
      setSavedVersion(version);
      persistedActive.current = latestTask.active;
      setTask({
        ...latestDraft,
        env_path: latestTask.env_path ?? ""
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
      ? t("task.invalidId")
      : error.kind === "validation"
        ? formatTaskValidationIssue(error.issue)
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
            <h1>{isCreate ? t("task.createTitle") : t("task.editTitle")}</h1>
            <p className="text-xs text-slate-400">{t("task.pageDescription")}</p>
          </div>
        </div>

        {isCurrentRouteLoading ? (
          <div className="text-sm text-slate-400">{t("common.loadingData")}</div>
        ) : !task || !canSave ? (
          <div className="text-sm text-red-300">
            {errorMessage ?? t("task.notFound")}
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
            <TaskForm
              task={task}
              isCreate={isCreate}
              saving={saving}
              key={`${location.key}:${savedVersion ?? "new"}`}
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
