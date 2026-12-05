import { getClientCheckerLogs } from "@/shared/api/generated/endpoints";
import type { CheckerLog } from "@/shared/api/generated/schemas/client/checkerLog.zod";
import { STATUS_META_BY_CODE } from "@/shared/config/statuses";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

const actions = ["check", "put", "get"] as const;
const logPage = {
  limit: 100
};
const refreshIntervalMs = 1000;

export function CurrentRoundCheckerResults({ teamId, taskId, round, generation }: {
  teamId: string;
  taskId: string;
  round: number;
  generation: number;
}) {
  const { t, i18n } = useTranslation("common");
  const clock = useMemo(() => {
    return new Intl.DateTimeFormat(i18n.language, {
      timeStyle: "medium"
    });
  }, [i18n.language]);
  const query = useQuery({
    queryKey: ["current-checker-results", generation, round, teamId, taskId],
    queryFn: ({ signal }) => getClientCheckerLogs(teamId, taskId, logPage, signal),
    refetchInterval: refreshIntervalMs,
    retry: false,
  });
  const title = t("service.currentCheckerRound", {
    round
  });
  const results = new Map<string, CheckerLog[]>();
  for (const log of query.data?.logs ?? []) {
    if (log.round !== round) {
      continue;
    }

    const group = results.get(log.action);
    if (group) {
      group.push(log);
    } else {
      results.set(log.action, [log]);
    }
  }

  return (
    <section className="checker-live" aria-label={title}>
      <h3 className="eyebrow">{title}</h3>
      {query.isError && <p role="status">{t("service.currentCheckerError")}</p>}
      <dl className="checker-live-actions" aria-live="polite">
        {actions.map((action) => {
          const logs = results.get(action);
          return (
            <div key={action}>
              <dt>{action.toUpperCase()}{query.data && ` (${logs?.length ?? 0})`}</dt>
              <dd>
                {logs ? (
                  <ul>
                    {logs.map((log) => {
                      const status = STATUS_META_BY_CODE[log.status];
                      const time = clock.format(new Date(log.finished_at));
                      return (
                        <li key={log.id}>
                          <strong style={{
                            color: status?.color
                          }}>
                            {log.status} {status?.label ?? t("service.unknownStatus")}
                          </strong>
                          <time dateTime={log.finished_at}>{time}</time>
                          {log.public_message && <p>{log.public_message}</p>}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <span>{t(query.data ? "service.noCheckerResultYet" : "service.noStatusData")}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
