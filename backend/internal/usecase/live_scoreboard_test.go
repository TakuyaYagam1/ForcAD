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

	data  domain.LiveScoreboardData
	reads int
	order chan<- string
}

func (r *liveScoreboardTestRepository) LiveScoreboard(context.Context) (domain.LiveScoreboardData, error) {
	r.reads++

	if r.order != nil {
		r.order <- "projection"
	}

	return r.data, nil
}

func TestLiveScoreboardFramePreservesProjectedCellOrderAndMetrics(t *testing.T) {
	teamOneID := uuid.MustParse("00000000-0000-7000-8000-000000000001")
	teamTwoID := uuid.MustParse("00000000-0000-7000-8000-000000000002")
	taskID := uuid.MustParse("00000000-0000-7000-8000-000000000004")
	data := domain.LiveScoreboardData{
		GameRunning: true,
		Round:       3,
		Generation:  7,
		TeamTasks: []domain.LiveScoreboardCell{
			{
				TeamID:       teamOneID,
				TaskID:       taskID,
				Score:        12.5,
				Checks:       4,
				ChecksPassed: 3,
				Stolen:       6,
				Lost:         7,
				Status:       101,
			},
			{
				TeamID:       teamTwoID,
				TaskID:       taskID,
				Score:        22.5,
				Checks:       5,
				ChecksPassed: 4,
				Stolen:       8,
				Lost:         9,
				Status:       102,
			},
		},
	}

	got, active := liveScoreboardFrame(data)

	if !active {
		t.Fatal("running game was treated as inactive")
	}

	want := domain.LiveScoreboardFrame{
		Generation: 7,
		Round:      3,
		TeamTasks: []domain.LiveScoreboardCell{
			{
				TeamID:       teamOneID,
				TaskID:       taskID,
				Score:        12.5,
				Checks:       4,
				ChecksPassed: 3,
				Stolen:       6,
				Lost:         7,
				Status:       101,
			},
			{
				TeamID:       teamTwoID,
				TaskID:       taskID,
				Score:        22.5,
				Checks:       5,
				ChecksPassed: 4,
				Stolen:       8,
				Lost:         9,
				Status:       102,
			},
		},
	}

	if !reflect.DeepEqual(got, want) {
		t.Fatalf("live frame = %+v, want %+v", got, want)
	}

	encoded, err := json.Marshal(got)

	if err != nil {
		t.Fatal(err)
	}

	wantJSON := `{"generation":7,"round":3,"revision":0,"team_tasks":[{"team_id":"00000000-0000-7000-8000-000000000001","task_id":"00000000-0000-7000-8000-000000000004","score":12.5,"checks":4,"checks_passed":3,"stolen":6,"lost":7,"status":101},{"team_id":"00000000-0000-7000-8000-000000000002","task_id":"00000000-0000-7000-8000-000000000004","score":22.5,"checks":5,"checks_passed":4,"stolen":8,"lost":9,"status":102}]}`

	if string(encoded) != wantJSON {
		t.Fatalf("live frame JSON = %s, want %s", encoded, wantJSON)
	}
}

func TestLiveScoreboardFrameKeepsEmptyMatrixAndRejectsInactiveStates(t *testing.T) {
	base := domain.LiveScoreboardData{
		GameRunning: true,
		Round:       1,
		Generation:  1,
	}
	frame, active := liveScoreboardFrame(base)

	if !active {
		t.Fatal("active game with no cells was treated as inactive")
	}

	if frame.TeamTasks == nil || len(frame.TeamTasks) != 0 {
		t.Fatalf("empty active matrix = %#v, want a non-nil empty slice", frame.TeamTasks)
	}

	cases := []struct {
		name string
		edit func(*domain.LiveScoreboardData)
	}{
		{
			name: "waiting",
			edit: func(data *domain.LiveScoreboardData) {
				data.GameRunning = false
				data.Round = 0
			},
		},
		{
			name: "reset pending",
			edit: func(data *domain.LiveScoreboardData) {
				data.ResetPending = true
			},
		},
		{
			name: "finished",
			edit: func(data *domain.LiveScoreboardData) {
				data.GameRunning = false
			},
		},
		{
			name: "nonpositive round",
			edit: func(data *domain.LiveScoreboardData) {
				data.Round = 0
			},
		},
		{
			name: "negative generation",
			edit: func(data *domain.LiveScoreboardData) {
				data.Generation = -1
			},
		},
		{
			name: "unsafe generation",
			edit: func(data *domain.LiveScoreboardData) {
				data.Generation = 1 << 53
			},
		},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			data := base
			test.edit(&data)

			if _, active := liveScoreboardFrame(data); active {
				t.Fatal("inactive lifecycle produced a live frame")
			}
		})
	}
}

func TestLiveScoreboardSampleDoesNotPublishInactiveState(t *testing.T) {
	activeData := domain.LiveScoreboardData{
		GameRunning: true,
		Round:       1,
		Generation:  2,
	}
	inactiveData := activeData
	inactiveData.Round = 0
	inactiveData.GameRunning = false
	repo := &liveScoreboardTestRepository{
		data: activeData,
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

	repo.data = inactiveData

	if err := sample(); err != nil {
		t.Fatal(err)
	}

	repo.data = activeData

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
	data := domain.LiveScoreboardData{
		GameRunning: true,
		Round:       2,
		Generation:  3,
		TeamTasks: []domain.LiveScoreboardCell{{
			TeamID: teamID,
			TaskID: taskID,
			Score:  5,
		}},
	}
	order := make(chan string, 12)
	repo := &liveScoreboardTestRepository{
		data:  data,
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
		t.Fatalf("projection reads = %d, want 3 samples", repo.reads)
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
		"permit", "projection", "publish",
		"permit", "projection", "publish",
		"permit", "projection", "publish",
	}

	for i, want := range wantOrder {
		if got := <-order; got != want {
			t.Fatalf("sample event %d = %q, want %q", i+1, got, want)
		}
	}
}

func TestLiveScoreboardSampleRequiresPermitBeforeReadingProjection(t *testing.T) {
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
			data: domain.LiveScoreboardData{
				GameRunning: true,
				Round:       1,
				Generation:  1,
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
