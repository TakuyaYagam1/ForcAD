package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"reflect"
	"testing"
	"testing/synctest"
	"time"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/TakuyaYagam1/ForcAD/internal/port/outbound"
)

type liveScoreboardTestRepository struct {
	outbound.GameRepository

	board domain.BoardData
	reads int
	order chan<- string
}

func (r *liveScoreboardTestRepository) Board(context.Context) (domain.BoardData, error) {
	r.reads++

	if r.order != nil {
		r.order <- "board"
	}

	return r.board, nil
}

func TestLiveScoreboardFrameUsesCurrentActivePlayerCells(t *testing.T) {
	playerID := uuid.MustParse("00000000-0000-7000-8000-000000000001")
	npcID := uuid.MustParse("00000000-0000-7000-8000-000000000002")
	inactiveID := uuid.MustParse("00000000-0000-7000-8000-000000000003")
	taskID := uuid.MustParse("00000000-0000-7000-8000-000000000004")
	inactiveTaskID := uuid.MustParse("00000000-0000-7000-8000-000000000005")
	data := domain.BoardData{
		Lifecycle: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound:   3,
				GameRunning: true,
			},
			Session: domain.Session{
				Generation: 7,
				Snapshot:   json.RawMessage(`{"round":2,"team_tasks":[{"score":99}]}`),
			},
		},
		Teams: []domain.Team{
			{
				ID:     playerID,
				Kind:   domain.TeamKindPlayer,
				Active: true,
			},
			{
				ID:     npcID,
				Kind:   domain.TeamKindNPC,
				Active: true,
			},
			{
				ID:   inactiveID,
				Kind: domain.TeamKindPlayer,
			},
		},
		Tasks: []domain.Task{
			{
				ID:     taskID,
				Active: true,
			},
			{
				ID: inactiveTaskID,
			},
		},
		Cells: []domain.Cell{
			{
				TeamID:        playerID,
				TaskID:        taskID,
				Score:         12.5,
				Checks:        4,
				ChecksPassed:  3,
				Stolen:        6,
				Lost:          7,
				Status:        101,
				PublicMessage: "not part of this frame",
			},
			{
				TeamID: playerID,
				TaskID: inactiveTaskID,
				Score:  20,
			},
			{
				TeamID: npcID,
				TaskID: taskID,
				Score:  30,
			},
			{
				TeamID: inactiveID,
				TaskID: taskID,
				Score:  40,
			},
		},
	}

	got, active := liveScoreboardFrame(data, time.Unix(1_800_000_000, 0))

	if !active {
		t.Fatal("running final game was treated as inactive")
	}

	want := domain.LiveScoreboardFrame{
		Generation: 7,
		Round:      3,
		TeamTasks: []domain.LiveScoreboardCell{{
			TeamID:       playerID,
			TaskID:       taskID,
			Score:        12.5,
			Checks:       4,
			ChecksPassed: 3,
			Stolen:       6,
			Lost:         7,
			Status:       101,
		}},
	}

	if !reflect.DeepEqual(got, want) {
		t.Fatalf("live frame = %+v, want %+v", got, want)
	}

	encoded, err := json.Marshal(got)

	if err != nil {
		t.Fatal(err)
	}

	wantJSON := `{"generation":7,"round":3,"revision":0,"team_tasks":[{"team_id":"00000000-0000-7000-8000-000000000001","task_id":"00000000-0000-7000-8000-000000000004","score":12.5,"checks":4,"checks_passed":3,"stolen":6,"lost":7,"status":101}]}`

	if string(encoded) != wantJSON {
		t.Fatalf("live frame JSON = %s, want %s", encoded, wantJSON)
	}
}

func TestLiveScoreboardFrameKeepsEmptyMatrixAndRejectsInactiveStates(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	base := domain.BoardData{
		Lifecycle: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound:   1,
				GameRunning: true,
			},
			Session: domain.Session{
				Generation: 1,
			},
		},
	}
	frame, active := liveScoreboardFrame(base, now)

	if !active {
		t.Fatal("active game with no cells was treated as inactive")
	}

	if frame.TeamTasks == nil || len(frame.TeamTasks) != 0 {
		t.Fatalf("empty active matrix = %#v, want a non-nil empty slice", frame.TeamTasks)
	}

	cases := []struct {
		name string
		edit func(*domain.BoardData)
	}{
		{
			name: "waiting",
			edit: func(data *domain.BoardData) {
				data.Lifecycle.Config.GameRunning = false
				data.Lifecycle.Config.RealRound = 0
			},
		},
		{
			name: "reset pending",
			edit: func(data *domain.BoardData) {
				data.Lifecycle.Session.ResetPending = true
			},
		},
		{
			name: "finished",
			edit: func(data *domain.BoardData) {
				data.Lifecycle.Config.GameRunning = false
				data.Lifecycle.Config.RealRound = 1
			},
		},
		{
			name: "nonpositive round",
			edit: func(data *domain.BoardData) {
				data.Lifecycle.Config.RealRound = 0
			},
		},
		{
			name: "negative generation",
			edit: func(data *domain.BoardData) {
				data.Lifecycle.Session.Generation = -1
			},
		},
		{
			name: "unsafe generation",
			edit: func(data *domain.BoardData) {
				data.Lifecycle.Session.Generation = 1 << 53
			},
		},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			data := base
			test.edit(&data)

			if _, active := liveScoreboardFrame(data, now); active {
				t.Fatal("inactive lifecycle produced a live frame")
			}
		})
	}
}

func TestLiveScoreboardFrameIncludesPausedAndRehearsalRounds(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	pausedAt := now.Add(-time.Minute)
	practiceAt := now.Add(-time.Minute)
	base := domain.BoardData{
		Lifecycle: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound:   1,
				GameRunning: true,
			},
			Session: domain.Session{
				Generation: 1,
			},
		},
	}
	cases := []struct {
		name string
		edit func(*domain.BoardData)
	}{
		{
			name: "paused",
			edit: func(data *domain.BoardData) {
				data.Lifecycle.Session.PausedAt = &pausedAt
			},
		},
		{
			name: "rehearsal",
			edit: func(data *domain.BoardData) {
				data.Lifecycle.Session.PracticeStart = &practiceAt
			},
		},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			data := base
			test.edit(&data)
			frame, active := liveScoreboardFrame(data, now)

			if !active {
				t.Fatal("active round was treated as inactive")
			}

			if frame.Generation != 1 || frame.Round != 1 {
				t.Fatalf("active frame metadata = generation %d round %d", frame.Generation, frame.Round)
			}
		})
	}
}

func TestLiveScoreboardSampleDoesNotPublishInactiveState(t *testing.T) {
	activeBoard := domain.BoardData{
		Lifecycle: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound:   1,
				GameRunning: true,
			},
			Session: domain.Session{
				Generation: 2,
			},
		},
	}
	inactiveBoard := activeBoard
	inactiveBoard.Lifecycle.Config.RealRound = 0
	inactiveBoard.Lifecycle.Config.GameRunning = false
	repo := &liveScoreboardTestRepository{
		board: activeBoard,
	}
	game := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	publishCalls := 0

	trySample := func(context.Context) (bool, error) {
		return true, nil
	}

	publish := func(context.Context, domain.LiveScoreboardFrame) error {
		publishCalls++
		return nil
	}

	sample := func() error {
		return game.sampleLiveScoreboard(context.Background(), trySample, publish)
	}

	if err := sample(); err != nil {
		t.Fatal(err)
	}

	repo.board = inactiveBoard

	if err := sample(); err != nil {
		t.Fatal(err)
	}

	repo.board = activeBoard

	if err := sample(); err != nil {
		t.Fatal(err)
	}

	if publishCalls != 2 {
		t.Fatalf("publish calls for two active samples = %d, want 2", publishCalls)
	}
}

func TestRunLiveScoreboardRetriesFailedPublish(t *testing.T) {
	teamID := uuid.MustParse("00000000-0000-7000-8000-000000000001")
	taskID := uuid.MustParse("00000000-0000-7000-8000-000000000002")
	board := domain.BoardData{
		Lifecycle: domain.Lifecycle{
			Config: domain.GameConfig{
				RealRound:   2,
				GameRunning: true,
			},
			Session: domain.Session{
				Generation: 3,
			},
		},
		Teams: []domain.Team{{
			ID:     teamID,
			Kind:   domain.TeamKindPlayer,
			Active: true,
		}},
		Tasks: []domain.Task{{
			ID:     taskID,
			Active: true,
		}},
		Cells: []domain.Cell{{
			TeamID: teamID,
			TaskID: taskID,
			Score:  5,
		}},
	}
	order := make(chan string, 12)
	repo := &liveScoreboardTestRepository{
		board: board,
		order: order,
	}
	game := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	ticks := make(chan time.Time, 2)
	ticks <- time.Time{}
	ticks <- time.Time{}
	close(ticks)
	ctx, cancel := context.WithCancel(t.Context())

	defer cancel()

	published := make(chan domain.LiveScoreboardFrame, 4)
	firstError := errors.New("temporary publish failure")
	publishCalls := 0

	publish := func(ctx context.Context, frame domain.LiveScoreboardFrame) error {
		deadline, ok := ctx.Deadline()
		remaining := time.Until(deadline)

		if !ok || remaining <= 0 || remaining >= time.Second {
			t.Error("publish context deadline is not within one second")
		}

		order <- "publish"
		published <- frame
		publishCalls++

		if publishCalls == 1 {
			return firstError
		}

		return nil
	}

	trySample := func(ctx context.Context) (bool, error) {
		deadline, ok := ctx.Deadline()
		remaining := time.Until(deadline)

		if !ok || remaining <= 0 || remaining >= time.Second {
			t.Error("sample permit context deadline is not within one second")
		}

		order <- "permit"
		return true, nil
	}

	done := make(chan struct{})

	go func() {
		defer close(done)

		game.runLiveScoreboard(ctx, ticks, trySample, publish)
	}()

	<-done

	if repo.reads != 3 {
		t.Fatalf("board reads = %d, want 3 samples", repo.reads)
	}

	if publishCalls != 3 {
		t.Fatalf("publish calls = %d, want one call per active sample including retry", publishCalls)
	}

	for i := range 3 {
		frame := <-published

		if frame.Generation != 3 || frame.Round != 2 || len(frame.TeamTasks) != 1 || frame.TeamTasks[0].Score != 5 {
			t.Fatalf("published frame %d = %+v", i+1, frame)
		}
	}

	wantOrder := []string{
		"permit", "board", "publish",
		"permit", "board", "publish",
		"permit", "board", "publish",
	}

	for i, want := range wantOrder {
		if got := <-order; got != want {
			t.Fatalf("sample event %d = %q, want %q", i+1, got, want)
		}
	}
}

func TestLiveScoreboardSampleRequiresPermitBeforeReadingBoard(t *testing.T) {
	repo := &liveScoreboardTestRepository{}
	game := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
	publishCalls := 0
	err := game.sampleLiveScoreboard(
		context.Background(),
		func(context.Context) (bool, error) {
			return false, nil
		},
		func(context.Context, domain.LiveScoreboardFrame) error {
			publishCalls++
			return nil
		},
	)

	if err != nil {
		t.Fatal(err)
	}

	if repo.reads != 0 || publishCalls != 0 {
		t.Fatalf("denied sample read or published state: reads=%d publishes=%d", repo.reads, publishCalls)
	}
}

func TestRunLiveScoreboardSamplesAtOneSecondIntervals(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		repo := &liveScoreboardTestRepository{
			board: domain.BoardData{
				Lifecycle: domain.Lifecycle{
					Config: domain.GameConfig{
						RealRound:   1,
						GameRunning: true,
					},
					Session: domain.Session{
						Generation: 1,
					},
				},
			},
		}
		game := NewGame(repo, nil, nil, slog.New(slog.DiscardHandler))
		ctx, cancel := context.WithCancel(t.Context())

		defer cancel()

		samples := make(chan struct{}, 2)
		published := make(chan struct{}, 2)

		go game.RunLiveScoreboard(
			ctx,
			func(context.Context) (bool, error) {
				samples <- struct{}{}
				return true, nil
			},
			func(context.Context, domain.LiveScoreboardFrame) error {
				published <- struct{}{}
				return nil
			},
		)

		<-samples
		<-published
		synctest.Wait()
		synctest.Sleep(time.Second - time.Nanosecond)

		if len(samples) != 0 {
			t.Fatal("sampled again before one second elapsed")
		}

		synctest.Sleep(time.Nanosecond)

		if len(samples) != 1 {
			t.Fatalf("samples at one second = %d, want 1", len(samples))
		}

		if len(published) != 1 {
			t.Fatalf("published active samples after one second = %d, want 1", len(published))
		}

		cancel()
		synctest.Wait()
	})
}
