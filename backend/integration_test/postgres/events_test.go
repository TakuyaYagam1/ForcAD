package postgres_test

import (
	"errors"
	"math"
	"sort"
	"testing"
	"time"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestPublicEventsSurviveReconnectAndSupportCursorPaging(t *testing.T) {
	f := newSubmissionFixture(t)
	game := postgres.NewGameStore(f.pool)
	values := f.flags(t, 1, 1, 2)
	firstReceived := time.Now().Add(-time.Second)
	first := f.request(0, values[:1])
	first.ReceivedAt = firstReceived
	results, err := f.repo.SubmitBatch(t.Context(), first)

	if err != nil || results[0].Err != nil {
		t.Fatalf("submit first flag: result=%+v err=%v", results, err)
	}

	// A fresh repository instance models a reader reconnecting after process loss.
	reconnected := newSubmissionFixtureRepository(f)
	firstPage, err := reconnected.ListEvents(t.Context(), "", 100)

	if err != nil {
		t.Fatal(err)
	}

	if len(firstPage) != 1 {
		t.Fatalf("first event page has %d events, want one", len(firstPage))
	}

	event := firstPage[0]

	if event.Kind != domain.EventFlagStolen || event.ID == "" || event.CreatedAt.IsZero() {
		t.Fatalf("stored flag event is incomplete: %+v", event)
	}

	if event.AttackerID == nil || *event.AttackerID != f.teams[0] || event.VictimID == nil || *event.VictimID != f.teams[1] || event.TaskID == nil || *event.TaskID != f.task {
		t.Fatalf("public flag event identities: %+v", event)
	}

	if event.AttackerDelta == nil || math.Abs(*event.AttackerDelta-results[0].Attack.AttackerDelta) > 1e-10 {
		t.Fatalf("stored attacker delta = %v, want %v", event.AttackerDelta, results[0].Attack.AttackerDelta)
	}

	if event.CreatedAt.Sub(firstReceived).Abs() >= time.Microsecond {
		t.Fatalf("stored event time = %v, want receipt time %v", event.CreatedAt, firstReceived)
	}

	again, err := f.repo.ListEvents(t.Context(), "", 100)

	if err != nil {
		t.Fatal(err)
	}

	if len(again) != 1 || again[0].ID != event.ID || !again[0].CreatedAt.Equal(event.CreatedAt) {
		t.Fatalf("event identity changed after reconnect: first=%+v again=%+v", event, again)
	}

	if err := game.DeactivateTeam(t.Context(), f.teams[1]); err != nil {
		t.Fatal(err)
	}

	disabledPage, err := reconnected.ListEvents(t.Context(), "", 100)

	if err != nil {
		t.Fatal(err)
	}

	if len(disabledPage) != 1 || disabledPage[0].ID != event.ID || disabledPage[0].Kind != domain.EventFlagStolen {
		t.Fatalf("public history with victim disabled = %+v, want the captured flag event", disabledPage)
	}

	disabledCursor, err := reconnected.ListEvents(t.Context(), event.ID, 100)

	if err != nil {
		t.Fatal(err)
	}

	if len(disabledCursor) != 0 {
		t.Fatalf("events after cursor while victim disabled = %+v, want none", disabledCursor)
	}

	if _, err := game.ActivateTeams(t.Context(), []uuid.UUID{f.teams[1]}); err != nil {
		t.Fatal(err)
	}

	fresh := f.flags(t, 1, 3, 1)[0]
	second := f.request(0, []string{values[1], fresh})
	second.ReceivedAt = time.Now()
	secondResults, err := f.repo.SubmitBatch(t.Context(), second)

	if err != nil || len(secondResults) != 2 ||
		!errors.Is(secondResults[0].Err, domain.ErrFlagNotFound) ||
		secondResults[1].Err != nil {
		t.Fatalf("submit revoked and fresh flags after reactivation: results=%+v err=%v", secondResults, err)
	}

	next, err := reconnected.ListEvents(t.Context(), event.ID, 100)

	if err != nil {
		t.Fatal(err)
	}

	if len(next) != 1 || next[0].ID != secondResults[1].Attack.EventID || next[0].ID == event.ID ||
		next[0].Kind != domain.EventFlagStolen ||
		next[0].AttackerID == nil || *next[0].AttackerID != f.teams[0] ||
		next[0].VictimID == nil || *next[0].VictimID != f.teams[1] ||
		next[0].TaskID == nil || *next[0].TaskID != f.task {
		t.Fatalf("events after cursor = %+v, want the second accepted flag capture", next)
	}

	if _, err := reconnected.ListEvents(t.Context(), "missing-event", 100); !errors.Is(err, domain.ErrEventCursorInvalid) {
		t.Fatalf("unknown cursor error = %v, want ErrEventCursorInvalid", err)
	}
}

func TestPublicEventsCursorPagingKeepsEqualTimestampsByID(t *testing.T) {
	f := newSubmissionFixture(t)
	values := f.flags(t, 1, 1, 3)

	earlierReceivedAt := time.Now().UTC().Add(-time.Second).Truncate(time.Microsecond)
	earlierRequest := f.request(0, values[:1])
	earlierRequest.ReceivedAt = earlierReceivedAt
	earlierResults, err := f.repo.SubmitBatch(t.Context(), earlierRequest)

	if err != nil || len(earlierResults) != 1 || earlierResults[0].Err != nil {
		t.Fatalf("submit earlier flag: results=%+v err=%v", earlierResults, err)
	}

	earlierID := earlierResults[0].Attack.EventID
	earlierPage, err := f.repo.ListEvents(t.Context(), "", 1)

	if err != nil {
		t.Fatal(err)
	}

	if earlierID == "" || len(earlierPage) != 1 ||
		earlierPage[0].ID != earlierID || !earlierPage[0].CreatedAt.Equal(earlierReceivedAt) {
		t.Fatalf("earlier event = %+v, want ID %q at %v", earlierPage, earlierID, earlierReceivedAt)
	}

	batchReceivedAt := earlierReceivedAt.Add(time.Second)
	batchRequest := f.request(0, values[1:])
	batchRequest.ReceivedAt = batchReceivedAt
	results, err := f.repo.SubmitBatch(t.Context(), batchRequest)

	if err != nil || len(results) != 2 {
		t.Fatalf("submit equal-time flags: results=%+v err=%v", results, err)
	}

	var wantIDs [2]string

	for i, result := range results {
		if result.Err != nil || result.Attack.EventID == "" {
			t.Fatalf("batch flag %d was not accepted: %+v", i, result)
		}

		wantIDs[i] = result.Attack.EventID
	}

	sort.Strings(wantIDs[:])

	cursor := earlierID

	for _, wantID := range wantIDs {
		page, err := f.repo.ListEvents(t.Context(), cursor, 1)

		if err != nil {
			t.Fatal(err)
		}

		if len(page) != 1 || page[0].ID != wantID || !page[0].CreatedAt.Equal(batchReceivedAt) {
			t.Fatalf("events after cursor %q = %+v, want ID %q at %v", cursor, page, wantID, batchReceivedAt)
		}

		cursor = page[0].ID
	}

	page, err := f.repo.ListEvents(t.Context(), cursor, 1)

	if err != nil {
		t.Fatal(err)
	}

	if len(page) != 0 {
		t.Fatalf("events after last batch cursor %q = %+v, want none", cursor, page)
	}
}

func TestPublicEventsKeepIssuedAndCaptureRoundsSeparate(t *testing.T) {
	f := newSubmissionFixture(t)
	values := f.flags(t, 1, 1, 2)

	if _, err := f.pool.Exec(t.Context(), `UPDATE Flags SET round=7 WHERE flag = ANY($1::VARCHAR[])`, values); err != nil {
		t.Fatal(err)
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE GameConfig SET real_round=9`); err != nil {
		t.Fatal(err)
	}

	first := f.request(0, values[:1])
	first.ReceivedAt = time.Now().Add(-time.Second)
	firstResult, err := f.repo.SubmitBatch(t.Context(), first)

	if err != nil || len(firstResult) != 1 || firstResult[0].Err != nil {
		t.Fatalf("submit first delayed flag: result=%+v err=%v", firstResult, err)
	}

	second := f.request(0, values[1:])
	second.ReceivedAt = time.Now()
	secondResult, err := f.repo.SubmitBatch(t.Context(), second)

	if err != nil || len(secondResult) != 1 || secondResult[0].Err != nil {
		t.Fatalf("submit second delayed flag: result=%+v err=%v", secondResult, err)
	}

	for _, result := range []domain.SubmissionResult{firstResult[0], secondResult[0]} {
		if result.Attack.FlagRound != 7 || result.Attack.CaptureRound != 9 {
			t.Errorf("accepted notification rounds = (%d, %d), want (7, 9)", result.Attack.FlagRound, result.Attack.CaptureRound)
		}
	}

	latest, err := f.repo.ListEvents(t.Context(), "", 100)

	if err != nil {
		t.Fatal(err)
	}

	if len(latest) != 2 {
		t.Fatalf("latest events = %d, want two accepted flags", len(latest))
	}

	for _, event := range latest {
		if event.FlagRound == nil || *event.FlagRound != 7 ||
			event.CaptureRound == nil || *event.CaptureRound != 9 {
			t.Errorf("historical flag event rounds = (%v, %v), want (7, 9)", event.FlagRound, event.CaptureRound)
		}
	}

	after, err := f.repo.ListEvents(t.Context(), firstResult[0].Attack.EventID, 100)

	if err != nil {
		t.Fatal(err)
	}

	if len(after) != 1 || after[0].ID != secondResult[0].Attack.EventID ||
		after[0].FlagRound == nil || *after[0].FlagRound != 7 ||
		after[0].CaptureRound == nil || *after[0].CaptureRound != 9 {
		t.Fatalf("events after first capture = %+v, want the second flag at rounds (7, 9)", after)
	}

	firstBlood, err := f.repo.ListFirstBlood(t.Context(), f.generation)

	if err != nil {
		t.Fatal(err)
	}

	if len(firstBlood) != 1 || firstBlood[0].ID != firstResult[0].Attack.EventID ||
		firstBlood[0].FlagRound == nil || *firstBlood[0].FlagRound != 7 ||
		firstBlood[0].CaptureRound == nil || *firstBlood[0].CaptureRound != 9 {
		t.Fatalf("first blood = %+v, want earliest flag at rounds (7, 9)", firstBlood)
	}

	if _, err := f.pool.Exec(t.Context(), `
		UPDATE StolenFlags AS stolen
		SET applied_round=NULL
		FROM Flags AS flag
		WHERE flag.id=stolen.flag_id AND flag.flag=$1 AND stolen.attacker_id=$2`,
		values[1], f.teams[0]); err != nil {
		t.Fatal(err)
	}

	archivedEvents, err := f.repo.ListEvents(t.Context(), "", 100)

	if err != nil {
		t.Fatal(err)
	}

	var archived domain.Event

	for _, event := range archivedEvents {
		if event.ID == secondResult[0].Attack.EventID {
			archived = event
			break
		}
	}

	if archived.ID == "" || archived.FlagRound == nil || *archived.FlagRound != 7 || archived.CaptureRound != nil {
		t.Fatalf("legacy flag event = %+v, want issued round 7 and no capture round", archived)
	}
}

func TestNPCFlagEventsAreExcludedBeforePagingAndCannotBeCursors(t *testing.T) {
	f := newSubmissionFixture(t)

	if _, err := f.pool.Exec(t.Context(), `UPDATE Teams SET kind=$1 WHERE id=$2`, domain.TeamKindNPC, f.teams[1]); err != nil {
		t.Fatal(err)
	}

	player := f.addTeam(t, "third", domain.TeamKindPlayer)
	playerFlag := f.flags(t, player, 3001, 1)[0]
	npcFlag := f.flags(t, 1, 3002, 1)[0]

	playerRequest := f.request(0, []string{playerFlag})
	playerRequest.ReceivedAt = time.Now().Add(-time.Second)

	if results, err := f.repo.SubmitBatch(t.Context(), playerRequest); err != nil || len(results) != 1 || results[0].Err != nil || results[0].NPC {
		t.Fatalf("submit player flag: results=%+v err=%v", results, err)
	}

	npcRequest := f.request(0, []string{npcFlag})
	npcRequest.ReceivedAt = time.Now()

	if results, err := f.repo.SubmitBatch(t.Context(), npcRequest); err != nil || len(results) != 1 || results[0].Err != nil || !results[0].NPC {
		t.Fatalf("submit NPC flag: results=%+v err=%v", results, err)
	}

	page, err := f.repo.ListEvents(t.Context(), "", 1)

	if err != nil {
		t.Fatal(err)
	}

	if len(page) != 1 || page[0].Kind != domain.EventFlagStolen || page[0].VictimID == nil || *page[0].VictimID != f.teams[player] {
		t.Fatalf("page after newer NPC event = %+v, want older player event", page)
	}

	afterPlayer, err := f.repo.ListEvents(t.Context(), page[0].ID, 10)

	if err != nil {
		t.Fatal(err)
	}

	if len(afterPlayer) != 0 {
		t.Fatalf("events after player cursor = %+v, want newer NPC event hidden", afterPlayer)
	}

	var npcFlagID uuid.UUID

	if err := f.pool.QueryRow(t.Context(), `SELECT id FROM Flags WHERE flag=$1`, npcFlag).Scan(&npcFlagID); err != nil {
		t.Fatal(err)
	}

	npcEventID := domain.FlagEventID(npcFlagID, f.teams[0])

	if _, err := f.repo.ListEvents(t.Context(), npcEventID, 10); !errors.Is(err, domain.ErrEventCursorInvalid) {
		t.Fatalf("NPC cursor error = %v, want ErrEventCursorInvalid", err)
	}
}

func TestPublicAnnouncementIsStoredAndReturnedInFeed(t *testing.T) {
	f := newSubmissionFixture(t)
	created, err := f.repo.CreateAnnouncement(t.Context(), "Round update", "The round starts soon.", "admin")

	if err != nil {
		t.Fatal(err)
	}

	if created.Kind != domain.EventAdminMessage || created.ID == "" || created.CreatedAt.IsZero() {
		t.Fatalf("created announcement is incomplete: %+v", created)
	}

	if created.Title == nil || *created.Title != "Round update" || created.Markdown == nil || *created.Markdown != "The round starts soon." || created.Author == nil || *created.Author != "admin" {
		t.Fatalf("created announcement content: %+v", created)
	}

	feed, err := f.repo.ListEvents(t.Context(), "", 100)

	if err != nil {
		t.Fatal(err)
	}

	if len(feed) != 1 || feed[0].ID != created.ID || feed[0].Kind != domain.EventAdminMessage {
		t.Fatalf("announcement missing from durable feed: %+v", feed)
	}
}

func newSubmissionFixtureRepository(f submissionFixture) *postgres.Repository {
	return postgres.New(f.pool)
}

func TestFirstBloodReturnsEarliestPublicFlagPerService(t *testing.T) {
	f := newSubmissionFixture(t)
	ctx := t.Context()
	npc := f.addTeam(t, "npc", domain.TeamKindNPC)
	other := f.addTeam(t, "third", domain.TeamKindPlayer)

	newTask := func(name string) uuid.UUID {
		t.Helper()
		id := uuid.NewV7()

		if _, err := f.pool.Exec(ctx, `INSERT INTO Tasks (id, name, active) VALUES ($1, $2, TRUE)`, id, name); err != nil {
			t.Fatal(err)
		}

		return id
	}

	tieFlagTask := newTask("tie-flag")
	tieAttackerTask := newTask("tie-attacker")
	npcAttackerTask := newTask("npc-attacker")
	npcVictimTask := newTask("npc-victim")
	selfTask := newTask("self")

	insertFlag := func(
		id, taskID, victimID uuid.UUID,
		value string,
	) {
		t.Helper()

		if _, err := f.pool.Exec(ctx, `
			INSERT INTO Flags (id, flag, team_id, task_id, round, public_flag_data, private_flag_data)
			VALUES ($1, $2, $3, $4, 1, 'public-hint', 'private-data')`,
			id, value, victimID, taskID,
		); err != nil {
			t.Fatal(err)
		}
	}

	insertStolen := func(
		flagID, attackerID uuid.UUID,
		submitted time.Time,
		delta *float64,
	) {
		t.Helper()

		if _, err := f.pool.Exec(ctx, `
			INSERT INTO StolenFlags (flag_id, attacker_id, submit_time, attacker_delta)
			VALUES ($1, $2, $3, $4)`,
			flagID, attackerID, submitted, delta,
		); err != nil {
			t.Fatal(err)
		}
	}

	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

	if _, err := f.pool.Exec(ctx, `
		WITH flags AS (
			INSERT INTO Flags (flag, team_id, task_id, round, public_flag_data, private_flag_data)
			SELECT 'window-' || lpad(sequence::TEXT, 3, '0'), $1, $2, 1, 'public-hint', 'private-data'
			FROM generate_series(0, 100) AS generated(sequence)
			RETURNING id, flag
		)
		INSERT INTO StolenFlags (flag_id, attacker_id, submit_time, attacker_delta, applied_round)
		SELECT id, $3, $4::TIMESTAMPTZ + substring(flag FROM 8)::INTEGER * INTERVAL '1 second', 0, 2
		FROM flags`,
		f.teams[1], f.task, f.teams[0], start,
	); err != nil {
		t.Fatal(err)
	}

	var firstWindowFlag uuid.UUID

	if err := f.pool.QueryRow(ctx, `SELECT id FROM Flags WHERE flag = 'window-000'`).Scan(&firstWindowFlag); err != nil {
		t.Fatal(err)
	}

	tieFlagTime := start.Add(101 * time.Second)
	tieFlagLow := uuid.MustParse("01912345-6789-7000-8000-000000000004")
	tieFlagHigh := uuid.MustParse("01912345-6789-7000-8000-000000000005")
	insertFlag(tieFlagHigh, tieFlagTask, f.teams[1], "tie-flag-high")
	insertFlag(tieFlagLow, tieFlagTask, f.teams[1], "tie-flag-low")
	zero := 0.0
	insertStolen(tieFlagHigh, f.teams[0], tieFlagTime, &zero)
	insertStolen(tieFlagLow, f.teams[0], tieFlagTime, &zero)

	tieAttackerTime := start.Add(102 * time.Second)
	tieAttackerFlag := uuid.MustParse("01912345-6789-7000-8000-000000000006")
	insertFlag(tieAttackerFlag, tieAttackerTask, f.teams[other], "tie-attacker")
	attackerFirst, attackerSecond := f.teams[0], f.teams[1]

	if attackerFirst.Compare(attackerSecond) > 0 {
		attackerFirst, attackerSecond = attackerSecond, attackerFirst
	}

	insertStolen(tieAttackerFlag, attackerFirst, tieAttackerTime, nil)
	insertStolen(tieAttackerFlag, attackerSecond, tieAttackerTime, &zero)

	npcTime := start.Add(-3 * time.Second)
	npcAttackerFlag := uuid.NewV7()
	insertFlag(npcAttackerFlag, npcAttackerTask, f.teams[1], "npc-attacker")
	insertStolen(npcAttackerFlag, f.teams[npc], npcTime, &zero)
	npcVictimFlag := uuid.NewV7()
	insertFlag(npcVictimFlag, npcVictimTask, f.teams[npc], "npc-victim")
	insertStolen(npcVictimFlag, f.teams[0], npcTime.Add(time.Second), &zero)
	selfFlag := uuid.NewV7()
	insertFlag(selfFlag, selfTask, f.teams[0], "self")
	insertStolen(selfFlag, f.teams[0], npcTime.Add(2*time.Second), &zero)

	// Ineligible captures neither set the earliest time nor win a tie at that time.
	earlyNPC := uuid.NewV7()
	insertFlag(earlyNPC, f.task, f.teams[npc], "earlier-npc")
	insertStolen(earlyNPC, f.teams[0], npcTime, &zero)
	tiedSelf := uuid.MustParse("00000000-0000-7000-8000-000000000001")
	insertFlag(tiedSelf, f.task, f.teams[0], "tied-self")
	insertStolen(tiedSelf, f.teams[0], start, &zero)

	events, err := f.repo.ListFirstBlood(ctx, f.generation)

	if err != nil {
		t.Fatal(err)
	}

	if len(events) != 3 {
		t.Fatalf("first blood returned %d events, want one for each of 3 public services: %+v", len(events), events)
	}

	wantIDs := []string{
		domain.FlagEventID(firstWindowFlag, f.teams[0]),
		domain.FlagEventID(tieFlagLow, f.teams[0]),
		domain.FlagEventID(tieAttackerFlag, attackerFirst),
	}
	wantTasks := []uuid.UUID{f.task, tieFlagTask, tieAttackerTask}
	wantAttackers := []uuid.UUID{f.teams[0], f.teams[0], attackerFirst}
	wantVictims := []uuid.UUID{f.teams[1], f.teams[1], f.teams[other]}
	wantTimes := []time.Time{start, tieFlagTime, tieAttackerTime}
	wantTaskNames := []string{"example", "tie-flag", "tie-attacker"}
	wantAttackerNames := []string{"first", "first", "second"}

	if attackerFirst == f.teams[0] {
		wantAttackerNames[2] = "first"
	}

	wantVictimNames := []string{"second", "second", "third"}

	for i, event := range events {
		if event.ID != wantIDs[i] || event.Kind != domain.EventFlagStolen {
			t.Errorf("first blood event %d = %+v, want ID %q and flag_stolen", i, event, wantIDs[i])
		}

		if event.TaskID == nil || *event.TaskID != wantTasks[i] ||
			event.AttackerID == nil || *event.AttackerID != wantAttackers[i] ||
			event.VictimID == nil || *event.VictimID != wantVictims[i] ||
			event.AttackerName == nil || *event.AttackerName != wantAttackerNames[i] ||
			event.VictimName == nil || *event.VictimName != wantVictimNames[i] ||
			event.TaskName == nil || *event.TaskName != wantTaskNames[i] ||
			event.FlagRound == nil || *event.FlagRound != 1 ||
			!event.CreatedAt.Equal(wantTimes[i]) {
			t.Errorf("first blood event %d has incorrect public fields: %+v", i, event)
		}

		if event.TaskID != nil && *event.TaskID == f.task {
			if event.CaptureRound == nil || *event.CaptureRound != 2 {
				t.Errorf("first blood %s: want credited round 2, got %v", event.ID, event.CaptureRound)
			}
		} else if event.CaptureRound != nil {
			t.Errorf("first blood %s: no credited round recorded, got %d", event.ID, *event.CaptureRound)
		}

		if i > 0 && event.CreatedAt.Before(events[i-1].CreatedAt) {
			t.Errorf("first blood events are not oldest first: %+v", events)
		}
	}

	if events[0].AttackerDelta == nil || *events[0].AttackerDelta != 0 {
		t.Errorf("zero first-blood delta was not preserved: %v", events[0].AttackerDelta)
	}

	if events[2].AttackerDelta != nil {
		t.Errorf("null first-blood delta should remain absent: %v", events[2].AttackerDelta)
	}

	if _, err := f.pool.Exec(ctx, `DELETE FROM StolenFlags`); err != nil {
		t.Fatal(err)
	}

	afterReset, err := f.repo.ListFirstBlood(ctx, f.generation)

	if err != nil {
		t.Fatal(err)
	}

	if len(afterReset) != 0 {
		t.Fatalf("first blood after stolen-flag reset = %+v, want empty", afterReset)
	}
}
