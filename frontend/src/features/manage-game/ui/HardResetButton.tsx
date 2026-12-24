import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Archive, LoaderCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { changeAdminGameState } from "@/shared/api/generated/endpoints";
import { useScoreboardStore } from "@/entities/scoreboard/model/store";
import { apiErrorMessage } from "@/shared/lib/apiError";
import {
  queryClient,
  refreshGameQueries,
  setQuerySnapshot,
} from "@/shared/lib/queryClient";
import { downloadGameBackup } from "./downloadGameBackup";
import { useTranslation } from "react-i18next";

export function HardResetButton() {
  const { t } = useTranslation("admin");
  const phase = useScoreboardStore((state) => state.phase);
  const practice = useScoreboardStore((state) => state.practice);
  const resultsPending = useScoreboardStore((state) => state.resultsPending);
  const generation = useScoreboardStore((state) => state.generation);
  const resetPending = useScoreboardStore((state) => state.resetPending);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const available = phase === "finished" && !practice && !resultsPending;

  const mutation = useMutation({
    mutationFn: async (currentGeneration: number) => {
      await downloadGameBackup("hard-reset");
      return changeAdminGameState("hard_reset", {
        confirm: true,
        generation: currentGeneration,
      });
    },
    onMutate: () => {
      setError(null);
    },
    onSuccess: (runtime) => {
      setQuerySnapshot(queryClient, ["game-runtime"], runtime);
      useScoreboardStore.getState().setRuntime(runtime);
      setOpen(false);
    },
    onError: (cause) => {
      setError(cause);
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
      void refreshGameQueries(queryClient);
    },
    retry: false,
  });

  if (!available) {
    return null;
  }

  const disabled = mutation.isPending || resetPending;
  const errorMessage = error === null
    ? null
    : isAxiosError(error) && error.response?.status === 409
      ? t("game.errors.stateChanged")
      : apiErrorMessage(error, t("game.errors.hardResetFailed"));

  return (
    <>
      <Button
        variant="destructive"
        disabled={disabled}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {mutation.isPending ? <LoaderCircle className="animate-spin" /> : <RotateCcw />}
        {t("game.hardReset")}
      </Button>
      <Dialog open={open} onOpenChange={(next) => {
        if (!mutation.isPending) {
          setOpen(next);
        }
      }}>
        <DialogContent onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}>
          <DialogHeader>
            <DialogTitle>{t("game.hardResetConfirmTitle")}</DialogTitle>
            <DialogDescription>{t("game.hardResetConfirmation")}</DialogDescription>
          </DialogHeader>
          {errorMessage && <p className="text-sm text-red-300" role="alert">{errorMessage}</p>}
          <DialogFooter>
            <Button
              ref={cancelRef}
              variant="outline"
              disabled={mutation.isPending}
              onClick={() => {
                setOpen(false);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={disabled}
              onClick={() => {
                mutation.mutate(generation);
              }}
            >
              {mutation.isPending
                ? <LoaderCircle className="animate-spin" />
                : <Archive />}
              {t("game.hardResetConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
