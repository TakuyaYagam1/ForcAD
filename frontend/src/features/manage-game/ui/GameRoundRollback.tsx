import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { LoaderCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import {
  getGetAdminRoundRollbackQueryKey,
  postAdminRoundRollback,
  useGetAdminRoundRollback,
} from "@/shared/api/generated/endpoints";
import type { AdminRoundRollbackRequest } from "@/shared/api/generated/schemas";
import { apiErrorMessage } from "@/shared/lib/apiError";
import { downloadGameBackup } from "./downloadGameBackup";
import {
  queryClient,
  refreshGameQueries,
  setQuerySnapshot,
} from "@/shared/lib/queryClient";
import { useTranslation } from "react-i18next";

const staleState = "stale-state";
const unexpectedPhase = "unexpected-phase";


export function GameRoundRollback() {
  const { t } = useTranslation("admin");
  const labelId = useId();
  const phase = useScoreboardStore((state) => {
    return state.phase
  });
  const generation = useScoreboardStore((state) => {
    return state.generation
  });
  const round = useScoreboardStore((state) => {
    return state.runtimeRound ?? state.round
  });
  const resetPending = useScoreboardStore((state) => {
    return state.resetPending
  });
  const [open, setOpen] = useState(false);
  const [selectedRound, setSelectedRound] = useState<number | null>(null);
  const [backupRequested, setBackupRequested] = useState(false);
  const [backupAcknowledged, setBackupAcknowledged] = useState(false);
  const [backupPending, setBackupPending] = useState(false);
  const [backupError, setBackupError] = useState(false);
  const [rollbackError, setRollbackError] = useState<unknown | null>(null);
  const previewQuery = useGetAdminRoundRollback({
    query: {
      enabled: open && phase === "paused",
      staleTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
    },
  });
  const preview = previewQuery.data;
  const availableRounds = preview?.available_rounds ?? [];
  const targetRound = selectedRound !== null && availableRounds.includes(selectedRound)
    ? selectedRound
    : availableRounds[0] ?? null;
  const stalePreview = preview !== undefined
    && (phase !== "paused"
      || generation !== preview.generation
      || (round > 0 && round !== preview.current_round));
  const loadError = previewQuery.error === null
    ? null
    : apiErrorMessage(
      previewQuery.error,
      isAxiosError(previewQuery.error) && previewQuery.error.response?.status === 409
        ? t("gameRollback.errors.stateChanged")
        : t("gameRollback.errors.loadFailed"),
    );
  const rollbackErrorMessage = rollbackError === null
    ? null
    : rollbackError === staleState
      ? t("gameRollback.errors.stateChanged")
      : rollbackError === unexpectedPhase
        ? t("gameRollback.errors.unexpectedPhase")
        : apiErrorMessage(
          rollbackError,
          isAxiosError(rollbackError) && rollbackError.response?.status === 409
            ? t("gameRollback.errors.stateChanged")
            : t("gameRollback.errors.rollbackFailed"),
        );

  const mutation = useMutation({
    mutationFn: (request: AdminRoundRollbackRequest) => {
      return postAdminRoundRollback(request)
    },
    onMutate: async () => {
      setRollbackError(null);
      await queryClient.cancelQueries({
        queryKey: ["game-runtime"],
        exact: true,
      });
    },
    onSuccess: (runtime) => {
      setQuerySnapshot(queryClient, ["game-runtime"], runtime);
      useScoreboardStore.getState().setRuntime(runtime);
      if (runtime.phase !== "paused") {
        resetDialog(false, unexpectedPhase);
        return;
      }

      resetDialog();
    },
    onError: (error) => {
      resetDialog(false, error);
      void previewQuery.refetch();
      void queryClient.refetchQueries({
        queryKey: ["game-runtime"],
        exact: true,
      });
    },
    onSettled: () => {
      void queryClient.refetchQueries({
        queryKey: ["game-runtime"],
        exact: true,
      });
      void queryClient.refetchQueries({
        queryKey: ["scoreboardInit"],
        exact: true,
      });
      void queryClient.invalidateQueries({
        queryKey: getGetAdminRoundRollbackQueryKey(),
      });
      refreshGameQueries(queryClient);
    },
    retry: false,
  });
  const busy = backupPending || mutation.isPending;

  function resetDialog(close = true, error: unknown | null = null) {
    if (close) {
      setOpen(false);
    }

    setSelectedRound(null);
    setBackupRequested(false);
    setBackupAcknowledged(false);
    setBackupError(false);
    setRollbackError(error);
    mutation.reset();
  }

  function closeDialog() {
    resetDialog();
  }

  async function requestBackup() {
    setBackupPending(true);
    setBackupError(false);

    try {
      await downloadGameBackup("pre-rollback");
      setBackupRequested(true);
      setBackupAcknowledged(false);
    } catch {
      setBackupError(true);
    } finally {
      setBackupPending(false);
    }
  }

  function refreshPreview() {
    resetDialog(false);
    void previewQuery.refetch();
    void queryClient.refetchQueries({
      queryKey: ["game-runtime"],
      exact: true,
    });
  }

  function confirmRollback() {
    if (!preview || targetRound === null || !availableRounds.includes(targetRound)) {
      return;
    }

    const current = useScoreboardStore.getState();
    if (
      current.phase !== "paused"
      || current.generation !== preview.generation
      || (current.runtimeRound !== null && current.runtimeRound !== preview.current_round)
    ) {
      resetDialog(false, staleState);
      void previewQuery.refetch();
      void queryClient.refetchQueries({
        queryKey: ["game-runtime"],
        exact: true,
      });
      return;
    }

    mutation.mutate({
      generation: preview.generation,
      current_round: preview.current_round,
      round: targetRound,
      confirm: true,
    });
  }

  return (
    <>
      {phase === "paused" && !resetPending && (
        <Button
          type="button"
          variant="outline"
          className="admin-game-controls__full-row"
          disabled={busy}
          onClick={() => {
            resetDialog(false);
            setOpen(true);
          }}
        >
          <RotateCcw />
          {t("gameRollback.open")}
        </Button>
      )}
      <Dialog open={open} onOpenChange={(nextOpen) => {
        if (!busy && !nextOpen) {
          resetDialog();
        }
      }}>
        <DialogContent className="max-h-[92dvh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("gameRollback.title")}</DialogTitle>
            <DialogDescription>{t("gameRollback.description")}</DialogDescription>
          </DialogHeader>

          {previewQuery.isPending && (
            <div className="space-y-3 py-6 text-sm text-muted-foreground" role="status">
              <div className="flex items-center gap-2">
                <LoaderCircle className="animate-spin" />
                {t("gameRollback.loading")}
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeDialog}>
                  {t("common.cancel")}
                </Button>
              </DialogFooter>
            </div>
          )}
          {loadError && (
            <div className="space-y-3" role="alert">
              <p className="text-sm text-red-300">{loadError}</p>
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={closeDialog}>
                  {t("common.cancel")}
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={refreshPreview}>
                  {t("gameRollback.retry")}
                </Button>
              </DialogFooter>
            </div>
          )}
          {stalePreview && (
            <div className="space-y-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100" role="alert">
              <p>{t("gameRollback.errors.stateChanged")}</p>
              <Button type="button" variant="outline" disabled={busy} onClick={refreshPreview}>
                {t("gameRollback.refresh")}
              </Button>
            </div>
          )}
          {!previewQuery.isPending && !previewQuery.isError && preview && availableRounds.length === 0 && (
            <>
              <p className="rounded-md border p-3 text-sm text-muted-foreground" role="status">
                {t("gameRollback.noRounds")}
              </p>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeDialog}>
                  {t("common.cancel")}
                </Button>
              </DialogFooter>
            </>
          )}
          {!previewQuery.isPending && !previewQuery.isError && preview && availableRounds.length > 0 && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor={labelId}>{t("gameRollback.target")}</Label>
                <select
                  id={labelId}
                  className="admin-round-rollback__select flex h-9 w-full rounded-md border border-input px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                  value={targetRound ?? ""}
                  disabled={busy || previewQuery.isFetching || stalePreview}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    setSelectedRound(next);
                    setBackupRequested(false);
                    setBackupAcknowledged(false);
                    setBackupError(false);
                    setRollbackError(null);
                  }}
                >
                  {availableRounds.map((availableRound) => {
                    return <option key={availableRound} value={availableRound}>
                      {t("gameRollback.roundOption", {
                        round: availableRound
                      })}
                    </option>
                  })}
                </select>
              </div>

              <section className="space-y-3 rounded-md border p-3" aria-label={t("gameRollback.backupTitle")}>
                <div>
                  <h3 className="font-medium">{t("gameRollback.backupTitle")}</h3>
                  <p className="text-sm text-muted-foreground">{t("gameRollback.backupDescription")}</p>
                </div>
                <Button type="button" variant="outline" disabled={busy || previewQuery.isFetching || stalePreview} onClick={() => {
                  void requestBackup();
                }}>
                  {backupPending && <LoaderCircle className="animate-spin" />}
                  {t("gameRollback.downloadBackup")}
                </Button>
                {backupError && <p className="text-sm text-red-300" role="alert">
                  {t("gameRollback.errors.backupFailed")}
                </p>}
                {backupRequested && (
                  <>
                    <p className="text-sm text-muted-foreground" role="status">
                      {t("gameRollback.downloadStarted")}
                    </p>
                    <div className="flex items-start gap-3">
                      <Checkbox
                        id={`${labelId}-saved`}
                        checked={backupAcknowledged}
                        disabled={busy || previewQuery.isFetching}
                        onCheckedChange={(checked) => {
                          setBackupAcknowledged(checked === true);
                        }}
                      />
                      <Label htmlFor={`${labelId}-saved`} className="leading-5">
                        {t("gameRollback.backupSaved")}
                      </Label>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {t("gameRollback.backupBeforeContinue")}
                    </p>
                  </>
                )}
              </section>

              <div className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-100">
                <p>{t("gameRollback.warning", {
                  round: targetRound
                })}</p>
                <p className="mt-2">{t("gameRollback.externalServices")}</p>
                <p className="mt-2">{t("gameRollback.pausedNote")}</p>
              </div>
              {rollbackErrorMessage && <p className="text-sm text-red-300" role="alert">
                {rollbackErrorMessage}
              </p>}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={closeDialog}>
                  {t("common.cancel")}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={busy || previewQuery.isFetching || stalePreview || !backupRequested || !backupAcknowledged}
                  onClick={confirmRollback}
                >
                  {mutation.isPending && <LoaderCircle className="animate-spin" />}
                  {mutation.isPending ? t("gameRollback.pending") : t("gameRollback.confirm")}
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
