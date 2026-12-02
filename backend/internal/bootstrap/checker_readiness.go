package bootstrap

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/TakuyaYagam1/ForcAD/config"
	processchecker "github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/checker"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

const checkerReadinessTimeout = 10 * time.Second

type checkerReadinessOptions struct {
	taskName string
	npcName  string
}

// RunCheckerReadinessCommand checks one configured task against one active NPC
// from the current practice session, without running a checker or changing state.
func RunCheckerReadinessCommand(ctx context.Context, args []string, out io.Writer) error {
	const location = "bootstrap.RunCheckerReadinessCommand"

	if ctx == nil {
		return fmt.Errorf("%s - context must not be nil", location)
	}

	if out == nil {
		out = os.Stdout
	}

	options, err := parseCheckerReadinessOptions(args, out)

	if err != nil {
		return fmt.Errorf("%s - parse arguments: %w", location, err)
	}

	if err := ctx.Err(); err != nil {
		return fmt.Errorf("%s - command canceled: %w", location, err)
	}

	cfg, err := config.New()

	if err != nil {
		return fmt.Errorf("%s - load worker configuration: %w", location, err)
	}

	if cfg.Role != "worker" {
		return fmt.Errorf("%s - run this command inside a worker container (FORCAD_ROLE=worker)", location)
	}

	bounded, cancel := context.WithTimeout(ctx, checkerReadinessTimeout)

	defer cancel()

	pool, closePool, err := newPostgresPool(bounded, cfg)

	if err != nil {
		return fmt.Errorf("%s - connect to PostgreSQL: %w", location, err)
	}

	defer closePool()

	evidence, err := postgres.NewGameStore(pool).ReadCheckerReadiness(bounded, options.npcName, options.taskName)

	if err != nil {
		return fmt.Errorf("%s - read practice evidence: %w", location, err)
	}

	checkerPath, err := processchecker.CheckExecutable(evidence.Task.Checker, evidence.Task.EnvPath)

	if err != nil {
		return fmt.Errorf("%s - checker %q is unavailable or not executable in this worker: %w", location, evidence.Task.Name, err)
	}

	if err := requireCheckerReadinessActions(evidence.Mode, evidence.Team.Name, evidence.Task, evidence.ActionCounts); err != nil {
		return fmt.Errorf("%s - %w", location, err)
	}

	worker, err := os.Hostname()

	if err != nil {
		return fmt.Errorf("%s - identify worker replica: %w", location, err)
	}

	if worker == "" {
		return fmt.Errorf("%s - identify worker replica: hostname is empty", location)
	}

	if _, err := fmt.Fprintf(out,
		"READY worker=%s npc=%q task=%q checker=%s evidence_rounds=%v successful_actions=check:%d/1,put:%d/%d,get:%d/%d attempts=check:%d,put:%d,get:%d\n",
		worker,
		evidence.Team.Name,
		evidence.Task.Name,
		checkerPath,
		evidence.Rounds,
		evidence.ActionCounts["check"].Successful,
		evidence.ActionCounts["put"].Successful, evidence.Task.Puts,
		evidence.ActionCounts["get"].Successful, evidence.Task.Gets,
		evidence.ActionCounts["check"].Attempts,
		evidence.ActionCounts["put"].Attempts,
		evidence.ActionCounts["get"].Attempts,
	); err != nil {
		return fmt.Errorf("%s - write readiness result: %w", location, err)
	}

	return nil
}

func parseCheckerReadinessOptions(args []string, out io.Writer) (checkerReadinessOptions, error) {
	const location = "bootstrap.parseCheckerReadinessOptions"

	options := checkerReadinessOptions{}
	flags := flag.NewFlagSet("checker-readiness", flag.ContinueOnError)
	flags.SetOutput(out)
	flags.StringVar(&options.taskName, "task", "", "exact active task name")
	flags.StringVar(&options.npcName, "npc", "", "exact active NPC team name")

	var usageErr error

	flags.Usage = func() {
		_, usageErr = fmt.Fprintln(out, "Usage: forcad checker-readiness --task NAME --npc NPC")
	}

	if err := flags.Parse(args); err != nil {
		if usageErr != nil {
			return checkerReadinessOptions{}, fmt.Errorf("%s - write usage: %w", location, usageErr)
		}

		return checkerReadinessOptions{}, err
	}

	if flags.NArg() != 0 {
		return checkerReadinessOptions{}, fmt.Errorf("%s - unexpected positional arguments: %s", location, strings.Join(flags.Args(), " "))
	}

	if options.taskName == "" || options.npcName == "" {
		return checkerReadinessOptions{}, fmt.Errorf("%s - --task and --npc are required", location)
	}

	return options, nil
}

func requireCheckerReadinessActions(
	mode, npcName string,
	task domain.Task,
	counts map[string]postgres.CheckerActionEvidence,
) error {
	const location = "bootstrap.requireCheckerReadinessActions"

	if mode == "blitz" && task.GetPeriod < 0 {
		return fmt.Errorf("%s - not ready: Blitz CHECK/GET dispatch is disabled for task %q (get_period < 0)", location, task.Name)
	}

	if mode == "blitz" && task.GetPeriod == 0 {
		return fmt.Errorf("%s - not ready: Blitz CHECK/GET dispatch for task %q requires a positive get_period", location, task.Name)
	}

	requirements := []struct {
		action   string
		required int64
	}{
		{
			action:   "check",
			required: 1,
		},
		{
			action:   "put",
			required: int64(task.Puts),
		},
		{
			action:   "get",
			required: int64(task.Gets),
		},
	}

	for _, requirement := range requirements {
		evidence := counts[requirement.action]

		if evidence.Successful >= requirement.required {
			continue
		}

		if requirement.action == "get" {
			return checkerGetReadinessIssue(location, mode, npcName, task, counts, evidence, requirement.required)
		}

		if evidence.Attempts == 0 {
			if requirement.action == "check" && mode == "blitz" {
				return fmt.Errorf("%s - not ready: no successful CHECK evidence for NPC %q and task %q; no completed Blitz CHECK/GET dispatch is recorded yet (get_period=%d seconds)",
					location, npcName, task.Name, task.GetPeriod)
			}

			if requirement.action == "check" {
				return fmt.Errorf("%s - not ready: no completed practice CHECK dispatch is recorded for NPC %q and task %q",
					location, npcName, task.Name)
			}

			return fmt.Errorf("%s - not ready: no completed practice PUT evidence is recorded for NPC %q and task %q (need %d successful PUTs)",
				location, npcName, task.Name, requirement.required)
		}

		return fmt.Errorf("%s - not ready: successful %s evidence for NPC %q and task %q is %d/%d (%d attempts) in completed current-practice dispatches",
			location, requirement.action, npcName, task.Name, evidence.Successful, requirement.required, evidence.Attempts)
	}

	return nil
}

func checkerGetReadinessIssue(
	location, mode, npcName string,
	task domain.Task,
	counts map[string]postgres.CheckerActionEvidence,
	evidence postgres.CheckerActionEvidence,
	required int64,
) error {
	if evidence.Attempts > 0 {
		return fmt.Errorf("%s - not ready: only %d/%d successful GETs for NPC %q and task %q (%d attempts); inspect checker results for failed GET actions",
			location, evidence.Successful, required, npcName, task.Name, evidence.Attempts)
	}

	if task.Puts == 0 {
		return fmt.Errorf("%s - not ready: GET requires existing flags, but task %q has no configured PUTs", location, task.Name)
	}

	if mode == "blitz" {
		return fmt.Errorf("%s - not ready: no successful GET evidence for NPC %q and task %q is recorded yet (%d/%d successful PUTs); wait for the next Blitz CHECK/GET dispatch",
			location, npcName, task.Name, counts["put"].Successful, task.Puts)
	}

	return fmt.Errorf("%s - not ready: no successful GET evidence for NPC %q and task %q is recorded yet (%d/%d successful PUTs); wait for a later practice round",
		location, npcName, task.Name, counts["put"].Successful, task.Puts)
}
