import { useQuery } from "@tanstack/react-query";
import { getGameRules } from "@/shared/api/generated/endpoints";
import { getLocale } from "@/shared/i18n";
import { useTranslation } from "react-i18next";
import "./RulesPage.css";

const RULES_POLL_INTERVAL_MS = 30_000;

export function RulesPage() {
  const { t } = useTranslation("public");
  const locale = getLocale();
  const numberFormat = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 2,
  });
  const integerFormat = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
  });
  const rulesQuery = useQuery({
    queryKey: ["game-rules"],
    queryFn: ({ signal }) => {
      return getGameRules(signal)
    },
    refetchInterval: RULES_POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
  });

  if (!rulesQuery.data) {
    return (
      <section className="rules-page rules-page--state" aria-labelledby="rules-title">
        <h1 id="rules-title">{t("rules.title")}</h1>
        {rulesQuery.isError ? (
          <div className="rules-error" role="alert">
            <p>{t("rules.loadFailed")}</p>
            <button type="button" onClick={() => {
              return void rulesQuery.refetch()
            }}>
              {t("rules.retry")}
            </button>
          </div>
        ) : (
          <p role="status" aria-live="polite">{t("rules.loading")}</p>
        )}
      </section>
    );
  }

  const { config, runtime, limits } = rulesQuery.data;
  const roundDuration = runtime.phase === "waiting" ? config.round_time : runtime.round_time;
  const hasPendingRoundDuration = (
    (runtime.phase === "running" || runtime.phase === "paused") &&
    runtime.round_time !== config.round_time
  );
  const gameMode = config.mode === "classic"
    ? t("rules.current.classic")
    : config.mode === "blitz"
      ? t("rules.current.blitz")
      : config.mode;
  // At equal FP the exponent is zero, so the flag costs half the scoring scale.
  const equalBalancePrice = 50 * Math.sqrt(config.game_hardness) / 2;
  const facts = [
    {
      label: t("rules.current.format"),
      value: gameMode,
    },
    {
      label: t(hasPendingRoundDuration
        ? "rules.current.currentRoundDuration"
        : "rules.current.roundDuration"),
      value: integerFormat.format(roundDuration),
    },
    ...(hasPendingRoundDuration
      ? [{
        label: t("rules.current.nextRoundDuration"),
        value: integerFormat.format(config.round_time),
      }]
      : []),
    {
      label: t("rules.current.roundLimit"),
      value: config.rounds === null
        ? t("rules.current.unlimited")
        : integerFormat.format(config.rounds),
    },
    {
      label: t("rules.current.publicBoardFreeze"),
      value: config.public_scoreboard_freeze_rounds > 0 && config.rounds !== null
        ? t("rules.current.publicBoardFreezeValue", {
          value: integerFormat.format(config.public_scoreboard_freeze_rounds),
        })
        : t("rules.current.publicBoardFreezeDisabled"),
    },
    {
      label: t("rules.current.publicBoardState"),
      value: runtime.public_board_frozen
        ? t("rules.current.publicBoardFrozen")
        : t("rules.current.publicBoardLive"),
    },
    {
      label: t("rules.current.flagLifetime"),
      value: integerFormat.format(config.flag_lifetime),
    },
    {
      label: t("rules.current.hardness"),
      value: numberFormat.format(config.game_hardness),
    },
    {
      label: t("rules.current.extraChecks"),
      value: config.mode === "classic" && rulesQuery.data.extra_checks > 0
        ? t("rules.current.extraChecksValue", {
          value: integerFormat.format(rulesQuery.data.extra_checks),
        })
        : t("rules.current.noExtraChecks"),
    },
    {
      label: t("rules.current.inflation"),
      value: config.inflation ? t("rules.current.enabled") : t("rules.current.disabled"),
    },
    {
      label: t("rules.current.volga"),
      value: config.volga_attacks_mode ? t("rules.current.enabled") : t("rules.current.disabled"),
    },
  ];

  return (
    <article className="rules-page">
      <h1 id="rules-title">{t("rules.title")}</h1>

      <section className="rules-section" aria-labelledby="rules-current-heading">
        <h2 id="rules-current-heading">{t("rules.current.heading")}</h2>
        <dl className="rules-facts">
          {facts.map(({ label, value }) => {
            return (
              <div className="rules-fact" key={label}>
                <dt>{label}</dt>
                {value && <dd>{value}</dd>}
              </div>
            )
          })}
        </dl>
        {hasPendingRoundDuration && (
          <p className="rules-detail">{t("rules.current.roundDurationNote")}</p>
        )}
        <p className="rules-detail">{t("rules.current.publicBoardFreezeNote")}</p>
        {config.mode === "blitz" && <p className="rules-detail">{t("rules.current.blitzDescription")}</p>}
      </section>

      <section className="rules-section" aria-labelledby="rules-scoring-heading">
        <h2 id="rules-scoring-heading">{t("rules.scoring.heading")}</h2>
        <div className="rules-score-grid">
          <div className="rules-card">
            <h3>{t("rules.scoring.scoreTitle")}</h3>
            <p>{t("rules.scoring.scoreDescription")}</p>
            <p>{t("rules.scoring.startingSla")}</p>
            <p>{t("rules.scoring.inflationExample", {
              gain: numberFormat.format(equalBalancePrice),
            })}</p>
          </div>
          <div className="rules-card">
            <h3>{t("rules.scoring.formulaTitle")}</h3>
            <p>{t("rules.scoring.formulaLead")}</p>
            <code className="rules-formula">{t("rules.scoring.priceFormula")}</code>
            <code className="rules-formula">{t("rules.scoring.lossFormula")}</code>
            <code className="rules-formula">{config.inflation
              ? t("rules.scoring.inflationGainFormula")
              : t("rules.scoring.standardGainFormula")}</code>
            <p>{config.inflation
              ? t("rules.scoring.inflationDescription")
              : t("rules.scoring.standardDescription")}</p>
          </div>
        </div>
      </section>

      <section className="rules-section" aria-labelledby="rules-flags-heading">
        <h2 id="rules-flags-heading">{t("rules.flags.heading")}</h2>
        <dl className="rules-protocol">
          <div>
            <dt>{t("rules.flags.method")}</dt>
            <dd><code>PUT /flags</code></dd>
          </div>
          <div>
            <dt>{t("rules.flags.teamToken")}</dt>
            <dd><code>X-Team-Token: &lt;team token&gt;</code></dd>
          </div>
          <div>
            <dt>{t("rules.flags.contentType")}</dt>
            <dd><code>application/json</code></dd>
          </div>
          <div>
            <dt>{t("rules.flags.body")}</dt>
            <dd><pre><code>{t("rules.flags.bodyExample")}</code></pre></dd>
          </div>
        </dl>
        <h3 className="rules-subheading">{t("rules.flags.response")}</h3>
        <p>{t("rules.flags.responseShape")}</p>
        <p>{t("rules.flags.verdicts")}</p>
        <ul className="rules-plain-list">
          <li>{t("rules.flags.batchSize", {
            value: integerFormat.format(limits.max_batch_size),
          })}</li>
          <li>{t("rules.flags.expiry", {
            value: integerFormat.format(config.flag_lifetime),
          })}</li>
          <li>{t("rules.flags.duplicates")}</li>
        </ul>
      </section>

      <section className="rules-section" aria-labelledby="rules-limits-heading">
        <h2 id="rules-limits-heading">{t("rules.limits.heading")}</h2>
        <dl className="rules-limit-list">
          <div>
            <dt>{t("rules.limits.teamRate")}</dt>
            <dd>{t("rules.limits.flagsPerSecond", {
              value: integerFormat.format(limits.team_flag_rate),
            })}</dd>
          </div>
          <div>
            <dt>{t("rules.limits.teamBurst")}</dt>
            <dd>{t("rules.limits.burst", {
              value: integerFormat.format(limits.team_flag_burst),
            })}</dd>
          </div>
          <div>
            <dt>{t("rules.limits.ipRate")}</dt>
            <dd>{limits.ip_request_rate === null
              ? t("rules.limits.notReported")
              : t("rules.limits.requestsPerSecond", {
                value: integerFormat.format(limits.ip_request_rate),
              })}</dd>
          </div>
          <div>
            <dt>{t("rules.limits.publicReads")}</dt>
            <dd>{t("rules.limits.publicReadRate")}</dd>
          </div>
        </dl>
        <p>{t("rules.limits.explanation")}</p>
      </section>
    </article>
  );
}
