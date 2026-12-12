import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { STATUS_META_BY_CODE } from "@/shared/config/statuses";
import { SCOREBOARD_UPDATE_DURATION_MS } from "@/shared/config/scoreboardMotion";
import { formatScore } from "@/shared/lib/formatScore";
import { useTranslation } from "react-i18next";
import { Droplet } from "lucide-react";
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { isMotionAllowed, watchMotionDisable } from "@/shared/lib/motionPreference";
import { useAnimatedScore } from "./useAnimatedScore";

interface ServiceValue {
  status: number;
  score: number;
  checks: number;
  checksPassed: number;
  sla: number | null;
  stolen: number;
  lost: number;
}

export function ServiceCell({
  value,
  name,
  teamName,
  children,
  firstBlood = false,
  motionEpoch = null,
  mutedStatus = false,
}: {
  value?: ServiceValue;
  name: string;
  teamName?: string;
  children?: ReactNode;
  firstBlood?: boolean;
  motionEpoch?: number | null;
  mutedStatus?: boolean;
}) {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const meta = value ? STATUS_META_BY_CODE[value.status] : undefined;
  const slaValue = value && (
    value.checks > 0 ||
    (value.checks === 0 && value.checksPassed === 0 && value.sla === 100)
  )
    ? value.sla
    : null;
  const sla = slaValue === null ? "-" : `${formatScore(slaValue)}%`;
  const score = value ? formatScore(value.score) : "-";
  const flags = `+${formatScore(value?.stolen ?? 0)}/-${formatScore(value?.lost ?? 0)}`;
  const cellRef = useRef<HTMLButtonElement>(null);
  const slaRef = useRef<HTMLElement>(null);
  const flagsRef = useRef<HTMLElement>(null);
  const scoreRef = useAnimatedScore<HTMLElement>(value?.score ?? null, 100, motionEpoch);
  const color = meta?.color;
  const slaPoints = slaValue === null ? undefined : Math.round(slaValue * 100);
  const stolen = value?.stolen;
  const lost = value?.lost;
  const previous = useRef({
    motionEpoch,
    color,
    slaPoints,
    stolen,
    lost,
  });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = {
      motionEpoch,
      color,
      slaPoints,
      stolen,
      lost,
    };
    if (motionEpoch === null || before.motionEpoch !== motionEpoch) {
      return;
    }

    const colorChanged = before.color !== undefined && color !== undefined && before.color !== color;
    const slaChanged = before.slaPoints !== undefined && slaPoints !== undefined && before.slaPoints !== slaPoints;
    const flagsChanged = before.stolen !== undefined && stolen !== undefined &&
      (before.stolen !== stolen || before.lost !== lost);
    if (!colorChanged && !slaChanged && !flagsChanged) {
      return;
    }

    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!isMotionAllowed(preference) || document.documentElement.dataset.motion === "off") {
      return;
    }

    const animations: Animation[] = [];
    if (colorChanged && !mutedStatus && cellRef.current) {
      animations.push(cellRef.current.animate(
        [{
          backgroundColor: before.color
        }, {
          backgroundColor: color
        }],
        {
          duration: SCOREBOARD_UPDATE_DURATION_MS,
          easing: "ease-out"
        },
      ));
    }

    const pulse = (element: HTMLElement | null) => {
      if (element) {
        animations.push(element.animate(
          [{
            transform: "scale(1.08)",
          }, {
            transform: "scale(1)"
          }],
          {
            duration: SCOREBOARD_UPDATE_DURATION_MS,
            easing: "ease-out"
          },
        ));
      }
    };
    if (slaChanged) {
      pulse(slaRef.current);
    }

    if (flagsChanged) {
      pulse(flagsRef.current);
    }

    const stop = () => {
      stopWatching();
      for (const animation of animations) {
        animation.cancel();
      }
    };
    const stopWatching = watchMotionDisable(preference, stop);
    void Promise.allSettled(animations.map((animation) => {
      return animation.finished
    })).then(stopWatching);
    return stop;
  }, [motionEpoch, color, slaPoints, stolen, lost, mutedStatus]);
  const wideFlags = (value?.stolen ?? 0) >= 1000 || (value?.lost ?? 0) >= 1000;
  const wideValues = (value?.score ?? 0) >= 10000 || wideFlags;
  const cellLabel = t("service.ariaLabel", {
    name: teamName ? `${teamName}, ${name}` : name,
    description: meta?.description ?? t("service.waitingData"),
  });
  const firstBloodLabel = firstBlood ? t("service.firstBlood") : null;
  const trigger = (
    <button
      type="button"
      ref={cellRef}
      data-status={meta?.code}
      data-wide-flags={wideFlags || undefined}
      className={`service-cell${meta ? " service-cell--active" : ""}${wideValues ? " service-cell--wide-values" : ""}`}
      style={meta && (mutedStatus ? {
        "--service-status-color": meta.color,
      } as CSSProperties : {
        backgroundColor: meta.color,
        color: meta.foreground,
      })}
      aria-label={firstBloodLabel ? `${cellLabel}. ${firstBloodLabel}` : cellLabel}
    >
      {firstBloodLabel && (
        <span className="service-first-blood" title={firstBloodLabel}>
          <Droplet fill="currentColor" aria-hidden="true" />
        </span>
      )}
      {mutedStatus && meta && (
        <span className="service-cell-status" aria-hidden="true">{meta.label}</span>
      )}
      <span className="service-metrics">
        <span className="service-metric service-metric--sla">
          <span>SLA</span>
          <strong ref={slaRef}>{sla}</strong>
        </span>
        <span className="service-metric">
          <span>FP</span>
          <strong ref={scoreRef}>{score}</strong>
        </span>
        <span className="service-metric">
          <span>FLAGS</span>
          <strong ref={flagsRef}>{flags}</strong>
        </span>
      </span>
    </button>
  );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="brand-dialog service-dialog">
        <DialogHeader className="service-dialog-header">
          {teamName && <span className="service-dialog-team">{teamName}</span>}
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription className="sr-only">
            {meta?.description ?? t("service.noData")}
          </DialogDescription>
        </DialogHeader>
        <div className="service-detail-grid">
          <div>
            <span>{t("service.score")}</span>
            <strong>{formatScore(value?.score ?? 0)}</strong>
          </div>
          <div>
            <span>SLA</span>
            <strong>{sla}</strong>
          </div>
          <div>
            <span>{t("service.capturedFlags")}</span>
            <strong>+{formatScore(value?.stolen ?? 0)}</strong>
          </div>
          <div>
            <span>{t("service.lostFlags")}</span>
            <strong>-{formatScore(value?.lost ?? 0)}</strong>
          </div>
        </div>
        {open && children}
      </DialogContent>
    </Dialog>
  );
}
