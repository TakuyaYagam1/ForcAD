package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/TakuyaYagam1/ForcAD/internal/port/outbound"
)

type boardRepository struct {
	outbound.GameRepository

	board domain.BoardData
}

type stateErrorRepository struct {
	outbound.GameRepository

	err error
}

type hardResetRepository struct {
	outbound.GameRepository

	life       domain.Lifecycle
	board      domain.BoardData
	resetErr   error
	resetCalls int
}

func (r *hardResetRepository) Lifecycle(context.Context) (domain.Lifecycle, error) {
	return r.life, nil
}

func (r *hardResetRepository) ResetGameState(context.Context) error {
	r.resetCalls++
	return r.resetErr
}

func (r *hardResetRepository) Board(context.Context) (domain.BoardData, error) {
	return r.board, nil
}

type hardResetPublisher struct {
	events     []string
	payloads   []any
	resetCalls int
	resetErr   error
	publishErr error
}

func (p *hardResetPublisher) Publish(_ context.Context, event string, payload any) error {
	p.events = append(p.events, event)
	p.payloads = append(p.payloads, payload)
	return p.publishErr
}

func (p *hardResetPublisher) ResetLiveScoreboard(context.Context) error {
	p.resetCalls++
	return p.resetErr
}

type attackDataRepository struct {
	outbound.GameRepository

	lifecycle domain.Lifecycle
	tasks     []domain.Task
}

type saveVersionRepository struct {
	outbound.GameRepository

	teamVersion     string
	taskVersion     string
	teamCreateCalls int
	taskCreateCalls int
	teamErr         error
	taskErr         error
}

func (r *saveVersionRepository) CreateTeam(_ context.Context, team domain.Team) (domain.Team, error) {
	r.teamCreateCalls++
	return team, nil
}

func (r *saveVersionRepository) UpdateTeam(_ context.Context, team domain.Team, expectedVersion string) (domain.Team, error) {
	r.teamVersion = expectedVersion
	return team, r.teamErr
}

func (r *saveVersionRepository) CreateTask(_ context.Context, task domain.Task) (domain.Task, error) {
	r.taskCreateCalls++
	return task, nil
}

func (r *saveVersionRepository) UpdateTask(_ context.Context, task domain.Task, expectedVersion string) (domain.Task, error) {
	r.taskVersion = expectedVersion
	return task, r.taskErr
}

func (r *attackDataRepository) Lifecycle(context.Context) (domain.Lifecycle, error) {
	return r.lifecycle, nil
}

func (r *attackDataRepository) Tasks(context.Context, bool) ([]domain.Task, error) {
	return r.tasks, nil
}

type attackDataFlags struct {
	outbound.FlagRepository

	requested []uuid.UUID
	rows      []domain.AttackDatum
}

func (f *attackDataFlags) AttackData(_ context.Context, _ int32, taskIDs []uuid.UUID) ([]domain.AttackDatum, error) {
	f.requested = append([]uuid.UUID(nil), taskIDs...)
	selected := make(map[uuid.UUID]struct{}, len(taskIDs))

	for _, id := range taskIDs {
		selected[id] = struct{}{}
	}

	rows := make([]domain.AttackDatum, 0, len(f.rows))

	for _, row := range f.rows {
		if _, ok := selected[row.TaskID]; ok {
			rows = append(rows, row)
		}
	}

	return rows, nil
}

func (r *stateErrorRepository) ChangeState(
	context.Context,
	string,
	*int64,
	time.Time,
) error {
	return r.err
}

func (r *boardRepository) Board(context.Context) (domain.BoardData, error) {
	return r.board, nil
}

func TestScoreboardUsesPersistedFrozenProjection(t *testing.T) {
	teamID := uuid.MustParse("00000000-0000-7000-8000-000000000001")
	taskID := uuid.MustParse("00000000-0000-7000-8000-000000000002")
	snapshot, err := json.Marshal(domain.Scoreboard{
		State: domain.GameState{
			Round: 4,
			TeamTasks: []domain.PublicCell{{
				TeamID: teamID,
				TaskID: taskID,
				Score:  123,
			}},
		},
	})

	if err != nil {
		t.Fatal(err)
	}

	repo := &boardRepository{
		board: domain.BoardData{
			Lifecycle: domain.Lifecycle{
				Config: domain.GameConfig{
					GameRunning: true,
					RealRound:   5,
				},
				Session: domain.Session{
					PublicBoardFrozen:   true,
					PublicBoardSnapshot: snapshot,
				},
			},
			Teams: []domain.Team{{
				ID: teamID,
			}},
			Tasks: []domain.Task{{
				ID: taskID,
			}},
			Cells: []domain.Cell{{
				TeamID: teamID,
				TaskID: taskID,
				Score:  999,
			}},
		},
	}
	service := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	board, err := service.Scoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if board.State.Round != 4 || len(board.State.TeamTasks) != 1 || board.State.TeamTasks[0].Score != 123 {
		t.Fatalf("scoreboard leaked live cells: %+v", board)
	}
}

func TestScoreboardShowsFirstRoundChecks(t *testing.T) {
	teamID := uuid.MustParse("00000000-0000-7000-8000-000000000001")
	taskID := uuid.MustParse("00000000-0000-7000-8000-000000000002")
	snapshot, err := json.Marshal(domain.GameState{
		Round: 0,
		TeamTasks: []domain.PublicCell{
			{
				TeamID: teamID,
				TaskID: taskID,
				Status: -1,
			},
		},
	})

	if err != nil {
		t.Fatal(err)
	}

	repo := &boardRepository{
		board: domain.BoardData{
			Lifecycle: domain.Lifecycle{
				Config: domain.GameConfig{
					RealRound:   1,
					GameRunning: true,
				},
				Session: domain.Session{
					Snapshot: snapshot,
				},
			},
			Teams: []domain.Team{{
				ID: teamID,
			}},
			Tasks: []domain.Task{{
				ID: taskID,
			}},
			Cells: []domain.Cell{{
				TeamID: teamID,
				TaskID: taskID,
				Status: 102,
				Checks: 1,
			}},
		},
	}
	service := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	board, err := service.Scoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if board.Runtime.Round != 1 || len(board.State.TeamTasks) != 1 || board.State.TeamTasks[0].Status != 102 {
		t.Fatalf("first round CHECK hidden by round zero snapshot: %+v", board)
	}
}

func TestScoreboardRetainsCompletedResultsDuringNextRound(t *testing.T) {
	firstID := uuid.MustParse("00000000-0000-7000-8000-000000000001")
	secondID := uuid.MustParse("00000000-0000-7000-8000-000000000002")
	inactiveID := uuid.MustParse("00000000-0000-7000-8000-000000000003")
	taskID := uuid.MustParse("00000000-0000-7000-8000-000000000004")
	snapshot, err := json.Marshal(domain.GameState{
		Round:      4,
		RoundStart: 1700000000,
		TeamTasks: []domain.PublicCell{
			{
				TeamID:       firstID,
				TaskID:       taskID,
				Score:        100,
				Status:       101,
				Checks:       4,
				ChecksPassed: 3,
			},
			{
				TeamID:       secondID,
				TaskID:       taskID,
				Score:        100,
				Status:       101,
				Checks:       4,
				ChecksPassed: 4,
			},
			{
				TeamID:       inactiveID,
				TaskID:       taskID,
				Score:        9000,
				Status:       101,
				Checks:       4,
				ChecksPassed: 4,
			},
		},
	})

	if err != nil {
		t.Fatal(err)
	}

	repo := &boardRepository{
		board: domain.BoardData{
			Lifecycle: domain.Lifecycle{
				Config: domain.GameConfig{
					RealRound:   5,
					GameRunning: true,
				},
				Session: domain.Session{
					Snapshot: snapshot,
				},
			},
			Teams: []domain.Team{{
				ID:    firstID,
				Name:  "first",
				Token: "private-one",
			}, {
				ID:    secondID,
				Name:  "second",
				Token: "private-two",
			}},
			Tasks: []domain.Task{{
				ID:      taskID,
				Name:    "service",
				Checker: "private/checker",
			}},
			Cells: []domain.Cell{{
				TeamID:         firstID,
				TaskID:         taskID,
				Score:          1000,
				Status:         104,
				PrivateMessage: "private-message",
			}, {
				TeamID: secondID,
				TaskID: taskID,
				Score:  1000,
				Status: 104,
			}},
		},
	}
	service := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	board, err := service.Scoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if board.State.Round != 4 || board.Runtime.Round != 5 || len(board.State.TeamTasks) != 2 || board.State.TeamTasks[0].Score != 100 {
		t.Fatalf("partial round leaked: %+v", board)
	}

	standings, err := service.Standings(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if len(standings) != 2 || standings[0].Team != "second" || standings[0].Score != 100 || standings[1].Score != 75 {
		t.Fatalf("SLA standings: %+v", standings)
	}

	encoded, err := json.Marshal(board)

	if err != nil {
		t.Fatal(err)
	}

	var raw map[string]any

	if err = json.Unmarshal(encoded, &raw); err != nil {
		t.Fatal(err)
	}

	for _, team := range raw["teams"].([]any) {
		if _, ok := team.(map[string]any)["token"]; ok {
			t.Fatal("team token in public scoreboard")
		}
	}

	for _, task := range raw["tasks"].([]any) {
		if _, ok := task.(map[string]any)["checker"]; ok {
			t.Fatal("checker command in public scoreboard")
		}
	}
}

func TestInvalidSnapshotDoesNotFallBackToLiveScores(t *testing.T) {
	repo := &boardRepository{
		board: domain.BoardData{
			Lifecycle: domain.Lifecycle{
				Session: domain.Session{
					Snapshot: []byte(`{invalid`),
				},
			},
		},
	}
	service := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))

	if _, err := service.Scoreboard(t.Context()); err == nil {
		t.Fatal("corrupt completed snapshot silently replaced")
	}
}

func TestStandingsUseFullScoreForUnobservedServiceCells(t *testing.T) {
	unobservedID := uuid.MustParse("00000000-0000-7000-8000-000000000001")
	upID := uuid.MustParse("00000000-0000-7000-8000-000000000002")
	downID := uuid.MustParse("00000000-0000-7000-8000-000000000003")
	missingID := uuid.MustParse("00000000-0000-7000-8000-000000000004")
	taskID := uuid.MustParse("00000000-0000-7000-8000-000000000010")
	repo := &boardRepository{
		board: domain.BoardData{
			Teams: []domain.Team{
				{
					ID:   unobservedID,
					Name: "unobserved",
				},
				{
					ID:   upID,
					Name: "up",
				},
				{
					ID:   downID,
					Name: "down",
				},
				{
					ID:   missingID,
					Name: "missing",
				},
			},
			Tasks: []domain.Task{{
				ID: taskID,
			}},
			Cells: []domain.Cell{
				{
					TeamID:       unobservedID,
					TaskID:       taskID,
					Status:       -1,
					Score:        2500,
					Checks:       0,
					ChecksPassed: 0,
				},
				{
					TeamID:       upID,
					TaskID:       taskID,
					Status:       102,
					Score:        2500,
					Checks:       1,
					ChecksPassed: 1,
				},
				{
					TeamID:       downID,
					TaskID:       taskID,
					Status:       104,
					Score:        2500,
					Checks:       1,
					ChecksPassed: 0,
				},
			},
		},
	}
	service := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))

	board, err := service.Scoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if len(board.State.TeamTasks) != 3 {
		t.Fatalf("scoreboard invented or dropped service cells: %+v", board.State.TeamTasks)
	}

	unobserved := board.State.TeamTasks[0]

	if unobserved.TeamID != unobservedID || unobserved.Status != -1 || unobserved.Checks != 0 || unobserved.ChecksPassed != 0 {
		t.Fatalf("unobserved cell state was changed: %+v", unobserved)
	}

	standings, err := service.Standings(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	want := []Standing{
		{
			Pos:   1,
			Team:  "unobserved",
			Score: 2500,
		},
		{
			Pos:   2,
			Team:  "up",
			Score: 2500,
		},
		{
			Pos:   3,
			Team:  "down",
			Score: 0,
		},
		{
			Pos:   4,
			Team:  "missing",
			Score: 0,
		},
	}

	if len(standings) != len(want) {
		t.Fatalf("standings = %+v, want %+v", standings, want)
	}

	for i := range want {
		if standings[i] != want[i] {
			t.Errorf("standing %d = %+v, want %+v", i, standings[i], want[i])
		}
	}
}

func TestStandingsBreakScoreTiesByUUID(t *testing.T) {
	firstID := uuid.MustParse("01912345-6789-7000-8000-00000000000a")
	secondID := uuid.MustParse("01912345-6789-7000-8000-00000000000b")
	repo := &boardRepository{
		board: domain.BoardData{
			Teams: []domain.Team{{
				ID:   secondID,
				Name: "second",
			}, {
				ID:   firstID,
				Name: "first",
			}},
			Cells: []domain.Cell{
				{
					TeamID:       secondID,
					Score:        50,
					Checks:       1,
					ChecksPassed: 1,
				},
				{
					TeamID:       firstID,
					Score:        50,
					Checks:       1,
					ChecksPassed: 1,
				},
			},
		},
	}
	service := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	standings, err := service.Standings(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if len(standings) != 2 || standings[0].Team != "first" || standings[1].Team != "second" {
		t.Fatalf("equal-score ordering: %+v", standings)
	}
}

func TestStandingsExcludeNPCButScoreboardExposesIt(t *testing.T) {
	playerID := uuid.MustParse("01912345-6789-7000-8000-000000000001")
	npcID := uuid.MustParse("01912345-6789-7000-8000-000000000002")
	repo := &boardRepository{
		board: domain.BoardData{
			Teams: []domain.Team{
				{
					ID:   playerID,
					Name: "player",
					IP:   "192.0.2.1",
					Kind: domain.TeamKindPlayer,
				},
				{
					ID:   npcID,
					Name: "npc",
					IP:   "192.0.2.2",
					Kind: domain.TeamKindNPC,
				},
			},
			Cells: []domain.Cell{
				{
					TeamID:       playerID,
					Score:        50,
					Checks:       1,
					ChecksPassed: 1,
				},
				{
					TeamID:       npcID,
					Score:        100,
					Checks:       1,
					ChecksPassed: 1,
				},
			},
		},
	}
	service := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	board, err := service.Scoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if len(board.Teams) != 2 || board.Teams[1].Kind != domain.TeamKindNPC || board.Teams[1].IP != "192.0.2.2" {
		t.Fatalf("NPC target missing from public scoreboard: %+v", board.Teams)
	}

	standings, err := service.Standings(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if len(standings) != 1 || standings[0].Team != "player" || standings[0].Pos != 1 {
		t.Fatalf("NPC included in standings: %+v", standings)
	}
}

func TestSaveMethodsForwardOpaqueExpectedVersions(t *testing.T) {
	repo := &saveVersionRepository{}
	service := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	t.Cleanup(service.Close)
	teamVersion := ""
	taskVersion := ""

	if _, err := service.SaveTeam(t.Context(), domain.Team{
		Name:  "team",
		IP:    "192.0.2.1",
		Token: "0000000000000001",
		Kind:  domain.TeamKindPlayer,
	}, &teamVersion); err != nil {
		t.Fatal(err)
	}

	if _, err := service.SaveTask(t.Context(), domain.Task{
		Name:           "task",
		Checker:        "checker.py",
		Places:         1,
		CheckerTimeout: 10,
		GetPeriod:      60,
	}, &taskVersion); err != nil {
		t.Fatal(err)
	}

	if repo.teamVersion != teamVersion || repo.taskVersion != taskVersion ||
		repo.teamCreateCalls != 0 || repo.taskCreateCalls != 0 {
		t.Fatalf("save routing = team version %q (%d creates), task version %q (%d creates)",
			repo.teamVersion, repo.teamCreateCalls, repo.taskVersion, repo.taskCreateCalls)
	}
}

func TestSaveMethodsDoNotSignalRejectedUpdates(t *testing.T) {
	repo := &saveVersionRepository{
		teamErr: domain.ErrStaleVersion,
		taskErr: domain.ErrStaleVersion,
	}
	service := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	t.Cleanup(service.Close)
	expectedVersion := ""

	if _, err := service.SaveTeam(t.Context(), domain.Team{
		Name:  "team",
		IP:    "192.0.2.1",
		Token: "0000000000000001",
		Kind:  domain.TeamKindPlayer,
	}, &expectedVersion); !errors.Is(err, domain.ErrStaleVersion) {
		t.Fatalf("SaveTeam() error = %v, want ErrStaleVersion", err)
	}

	select {
	case <-service.changed:
		t.Fatal("rejected team update signaled a change")
	default:
	}

	if _, err := service.SaveTask(t.Context(), domain.Task{
		Name:           "task",
		Checker:        "checker.py",
		Places:         1,
		CheckerTimeout: 10,
		GetPeriod:      60,
	}, &expectedVersion); !errors.Is(err, domain.ErrStaleVersion) {
		t.Fatalf("SaveTask() error = %v, want ErrStaleVersion", err)
	}

	select {
	case <-service.changed:
		t.Fatal("rejected task update signaled a change")
	default:
	}
}

func TestSaveTeamRejectsInvalidKind(t *testing.T) {
	service := NewGame(nil, nil, nil, slog.New(slog.DiscardHandler))
	expectedVersion := ""
	_, err := service.SaveTeam(t.Context(), domain.Team{
		Name:  "team",
		IP:    "192.0.2.1",
		Token: "0000000000000001",
		Kind:  "observer",
	}, &expectedVersion)

	var validation *domain.ValidationError

	if !errors.As(err, &validation) || validation.Message != "Team kind must be player or npc" {
		t.Fatalf("SaveTeam() error = %v, want team kind validation error", err)
	}
}

func TestAttackDataFiltersByExactService(t *testing.T) {
	firstID := uuid.MustParse("01912345-6789-7000-8000-00000000000a")
	secondID := uuid.MustParse("01912345-6789-7000-8000-00000000000b")
	flags := &attackDataFlags{
		rows: []domain.AttackDatum{
			{
				TaskID:     firstID,
				TeamIP:     "192.0.2.1",
				PublicData: "first-flag",
			},
			{
				TaskID:     secondID,
				TeamIP:     "192.0.2.2",
				PublicData: "second-flag",
			},
		},
	}
	repo := &attackDataRepository{
		lifecycle: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound: 7,
			},
		},
		tasks: []domain.Task{
			{
				ID:          firstID,
				Name:        "service-one",
				CheckerType: "pfr",
			},
			{
				ID:          secondID,
				Name:        "service-two",
				CheckerType: "_pfr_tcp_",
			},
			{
				Name:        "ignored",
				CheckerType: "other",
			},
		},
	}
	service := NewGame(repo, flags, nil, slog.New(slog.DiscardHandler))
	name := "service-one"
	data, err := service.AttackData(t.Context(), &name)

	if err != nil {
		t.Fatal(err)
	}

	if len(data) != 1 || len(data[name]) != 1 || data[name]["192.0.2.1"][0] != "first-flag" {
		t.Fatalf("filtered attack data = %#v", data)
	}

	if len(flags.requested) != 1 || flags.requested[0] != firstID {
		t.Fatalf("requested flag task IDs = %v, want only %s", flags.requested, firstID)
	}
}

func TestAttackDataWithoutServicePreservesFullShape(t *testing.T) {
	firstID := uuid.MustParse("01912345-6789-7000-8000-00000000000a")
	secondID := uuid.MustParse("01912345-6789-7000-8000-00000000000b")
	flags := &attackDataFlags{
		rows: []domain.AttackDatum{{
			TaskID:     firstID,
			TeamIP:     "192.0.2.1",
			PublicData: "flag",
		}},
	}
	repo := &attackDataRepository{
		lifecycle: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound: 7,
			},
		},
		tasks: []domain.Task{
			{
				ID:          firstID,
				Name:        "service-one",
				CheckerType: "pfr",
			},
			{
				ID:          secondID,
				Name:        "service-two",
				CheckerType: "_pfr_tcp_",
			},
			{
				Name:        "ignored",
				CheckerType: "other",
			},
		},
	}
	service := NewGame(repo, flags, nil, slog.New(slog.DiscardHandler))
	data, err := service.AttackData(t.Context(), nil)

	if err != nil {
		t.Fatal(err)
	}

	if len(data) != 2 || len(data["service-one"]) != 1 || data["service-one"]["192.0.2.1"][0] != "flag" || data["service-two"] == nil || len(data["service-two"]) != 0 {
		t.Fatalf("full attack data = %#v", data)
	}

	if len(flags.requested) != 2 || flags.requested[0] != firstID || flags.requested[1] != secondID {
		t.Fatalf("requested flag task IDs = %v, want [%s %s]", flags.requested, firstID, secondID)
	}

	flags.requested = nil
	name := "service-two"
	filtered, err := service.AttackData(t.Context(), &name)

	if err != nil {
		t.Fatal(err)
	}

	if len(filtered) != 1 || filtered[name] == nil || len(filtered[name]) != 0 {
		t.Fatalf("service without flags = %#v, want an empty team map", filtered)
	}

	if len(flags.requested) != 1 || flags.requested[0] != secondID {
		t.Fatalf("requested flag task IDs = %v, want only %s", flags.requested, secondID)
	}
}

func TestAttackDataMissingServiceReturnsEmptyObject(t *testing.T) {
	repo := &attackDataRepository{
		lifecycle: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound: 7,
			},
		},
		tasks: []domain.Task{{
			Name:        "service-one",
			CheckerType: "pfr",
		}},
	}
	flags := &attackDataFlags{}
	service := NewGame(repo, flags, nil, slog.New(slog.DiscardHandler))

	for _, name := range []string{"missing", ""} {
		data, err := service.AttackData(t.Context(), &name)

		if err != nil {
			t.Fatal(err)
		}

		if data == nil || len(data) != 0 {
			t.Fatalf("service %q attack data = %#v, want empty object", name, data)
		}

		if len(flags.requested) != 0 {
			t.Fatalf("service %q queried flags for task IDs %v", name, flags.requested)
		}
	}
}

func TestMutationErrorsKeepContextAndTypedMessage(t *testing.T) {
	stateErr := &domain.StateError{
		Message: "Game has already finished",
	}
	service := NewGame(&stateErrorRepository{
		err: stateErr,
	}, nil, nil, slog.New(slog.DiscardHandler))

	if err := service.ChangeState(context.Background(), "finish", nil); !errors.Is(err, stateErr) {
		t.Fatalf("ChangeState() error = %v, want wrapped state error", err)
	} else if !strings.HasPrefix(err.Error(), "usecase.Game.ChangeState - ") {
		t.Fatalf("ChangeState() error has no location: %v", err)
	}

	service = NewGame(nil, nil, nil, slog.New(slog.DiscardHandler))
	_, err := service.SaveTask(context.Background(), domain.Task{
		Puts: 1025,
	}, nil)

	var validation *domain.ValidationError

	if !errors.As(err, &validation) || validation.Message != "Total PUT and GET count must not exceed 1024" {
		t.Fatalf("SaveTask() error lost validation details: %v", err)
	}

	if !strings.HasPrefix(err.Error(), "usecase.Game.SaveTask - ") {
		t.Fatalf("SaveTask() error has no location: %v", err)
	}
}

func TestHardResetRejectsInvalidLifecycle(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	tests := []struct {
		name string
		life domain.Lifecycle
	}{
		{
			name: "running",
			life: domain.Lifecycle{
				Config: domain.GameConfig{
					GameRunning: true,
					RealRound:   1,
				},
				Session: domain.Session{
					FinalStart: &now,
					Generation: 3,
				},
			},
		},
		{
			name: "practice",
			life: domain.Lifecycle{
				Config: domain.GameConfig{
					RealRound: 1,
				},
				Session: domain.Session{
					PracticeStart: &now,
					Generation:    3,
				},
			},
		},
		{
			name: "results pending",
			life: domain.Lifecycle{
				Config: domain.GameConfig{
					RealRound: 1,
				},
				Session: domain.Session{
					FinalStart: &now,
					Generation: 3,
				},
				Pending: true,
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			repo := &hardResetRepository{
				life: test.life,
			}
			service := NewGame(repo, nil, &hardResetPublisher{}, slog.New(slog.DiscardHandler))

			if err := service.HardReset(t.Context(), new(int64(3))); err == nil {
				t.Fatal("HardReset() accepted invalid lifecycle")
			}

			if repo.resetCalls != 0 {
				t.Fatalf("ResetGameState() calls = %d, want 0", repo.resetCalls)
			}
		})
	}
}

func TestHardResetRejectsStaleGeneration(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	repo := &hardResetRepository{
		life: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound: 1,
			},
			Session: domain.Session{
				FinalStart: &now,
				Generation: 3,
			},
		},
	}
	service := NewGame(repo, nil, &hardResetPublisher{}, slog.New(slog.DiscardHandler))

	if err := service.HardReset(t.Context(), new(int64(2))); err == nil {
		t.Fatal("HardReset() accepted stale generation")
	}

	if repo.resetCalls != 0 {
		t.Fatalf("ResetGameState() calls = %d, want 0", repo.resetCalls)
	}
}

func TestHardResetResetsCacheAndPublishesNewScoreboard(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	repo := &hardResetRepository{
		life: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound: 1,
			},
			Session: domain.Session{
				FinalStart: &now,
				Generation: 3,
			},
		},
		board: domain.BoardData{
			Lifecycle: domain.Lifecycle{
				Config: domain.GameConfig{
					StartTime: now,
				},
				Session: domain.Session{
					Generation: 4,
				},
			},
		},
	}
	publisher := &hardResetPublisher{}
	service := NewGame(repo, nil, publisher, slog.New(slog.DiscardHandler))

	if err := service.HardReset(t.Context(), new(int64(3))); err != nil {
		t.Fatal(err)
	}

	if repo.resetCalls != 1 {
		t.Fatalf("ResetGameState() calls = %d, want 1", repo.resetCalls)
	}

	if publisher.resetCalls != 1 {
		t.Fatalf("ResetLiveScoreboard() calls = %d, want 1", publisher.resetCalls)
	}

	if len(publisher.events) != 1 || publisher.events[0] != "init_scoreboard" {
		t.Fatalf("published events = %v, want [init_scoreboard]", publisher.events)
	}

	payload, ok := publisher.payloads[0].(map[string]any)

	if !ok {
		t.Fatalf("published payload type = %T, want map", publisher.payloads[0])
	}

	board, ok := payload["data"].(domain.Scoreboard)

	if !ok || board.Runtime.Generation != 4 {
		t.Fatalf("published board = %#v, want generation 4", payload["data"])
	}
}

func TestHardResetReportsCacheFailureAfterDatabaseReset(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	repo := &hardResetRepository{
		life: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound: 1,
			},
			Session: domain.Session{
				FinalStart: &now,
				Generation: 3,
			},
		},
		board: domain.BoardData{
			Lifecycle: domain.Lifecycle{
				Config: domain.GameConfig{
					StartTime: now,
				},
				Session: domain.Session{
					Generation: 4,
				},
			},
		},
	}
	publisher := &hardResetPublisher{
		resetErr: errors.New("redis unavailable"),
	}
	service := NewGame(repo, nil, publisher, slog.New(slog.DiscardHandler))

	if err := service.HardReset(t.Context(), new(int64(3))); err == nil {
		t.Fatal("HardReset() concealed cache reset failure")
	}

	if repo.resetCalls != 1 || publisher.resetCalls != 1 {
		t.Fatalf("reset calls: database=%d cache=%d", repo.resetCalls, publisher.resetCalls)
	}
}
