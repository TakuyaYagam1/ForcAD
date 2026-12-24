-- name: ReadFlagEventCursor :one
SELECT stolen.submit_time
FROM StolenFlags AS stolen
JOIN Flags AS flag ON flag.id = stolen.flag_id
JOIN Teams AS attacker ON attacker.id = stolen.attacker_id
JOIN Teams AS victim ON victim.id = flag.team_id
WHERE stolen.flag_id = sqlc.arg(flag_id)::UUID
  AND stolen.attacker_id = sqlc.arg(attacker_id)::UUID
  AND attacker.kind <> 'npc'
  AND victim.kind <> 'npc';

-- name: ReadAnnouncementEventCursor :one
SELECT created_at
FROM PublicAnnouncements
WHERE id = sqlc.arg(announcement_id)::UUID;

-- name: ListLatestPublicEvents :many
WITH recent_flags AS (
    SELECT stolen.flag_id, stolen.attacker_id, stolen.submit_time, stolen.attacker_delta, stolen.applied_round
    FROM StolenFlags AS stolen
    JOIN Flags AS flag ON flag.id = stolen.flag_id
    JOIN Teams AS attacker ON attacker.id = stolen.attacker_id
    JOIN Teams AS victim ON victim.id = flag.team_id
    JOIN GameSession AS session ON session.id = 1
    JOIN GameConfig AS game ON game.id = 1
    WHERE stolen.submit_time IS NOT NULL
      AND attacker.kind <> 'npc'
      AND victim.kind <> 'npc'
      AND (NOT game.game_running OR NOT session.public_board_frozen OR session.public_board_frozen_at IS NULL
           OR stolen.submit_time <= session.public_board_frozen_at)
    ORDER BY stolen.submit_time DESC, stolen.flag_id DESC, stolen.attacker_id DESC
    LIMIT sqlc.arg(page_size)::INTEGER
), recent_announcements AS (
    SELECT announcement.id, announcement.title, announcement.markdown, announcement.author, announcement.created_at
    FROM PublicAnnouncements AS announcement
    JOIN GameSession AS session ON session.id = 1
    JOIN GameConfig AS game ON game.id = 1
    WHERE NOT game.game_running OR NOT session.public_board_frozen OR session.public_board_frozen_at IS NULL
       OR announcement.created_at <= session.public_board_frozen_at
    ORDER BY announcement.created_at DESC, announcement.id DESC
    LIMIT sqlc.arg(page_size)::INTEGER
), events AS (
    SELECT ('flag_stolen:' || stolen.flag_id::TEXT || ':' || stolen.attacker_id::TEXT)::TEXT AS id,
           stolen.submit_time AS created_at,
           jsonb_strip_nulls(jsonb_build_object(
               'id', 'flag_stolen:' || stolen.flag_id::TEXT || ':' || stolen.attacker_id::TEXT,
               'kind', 'flag_stolen',
               'created_at', stolen.submit_time,
               'attacker_id', stolen.attacker_id,
               'attacker_name', attacker.name,
               'attacker_delta', stolen.attacker_delta,
               'victim_id', flag.team_id,
               'victim_name', victim.name,
               'task_id', flag.task_id,
               'task_name', COALESCE(task.name, ''),
               'flag_round', flag.round,
               'capture_round', stolen.applied_round
           )) AS data
    FROM recent_flags AS stolen
    JOIN Flags AS flag ON flag.id = stolen.flag_id
    JOIN Teams AS attacker ON attacker.id = stolen.attacker_id
    JOIN Teams AS victim ON victim.id = flag.team_id
    JOIN Tasks AS task ON task.id = flag.task_id
    UNION ALL
    SELECT ('admin_message:' || announcement.id::TEXT)::TEXT AS id,
           announcement.created_at,
           jsonb_build_object(
               'id', 'admin_message:' || announcement.id::TEXT,
               'kind', 'admin_message',
               'created_at', announcement.created_at,
               'title', announcement.title,
               'markdown', announcement.markdown,
               'author', announcement.author
           ) AS data
    FROM recent_announcements AS announcement
)
SELECT data::TEXT AS payload
FROM events
ORDER BY created_at DESC, id DESC
LIMIT sqlc.arg(page_size)::INTEGER;

-- name: ListPublicEventsAfter :many
WITH recent_flags AS (
    SELECT stolen.flag_id, stolen.attacker_id, stolen.submit_time, stolen.attacker_delta, stolen.applied_round
    FROM StolenFlags AS stolen
    JOIN Flags AS flag ON flag.id = stolen.flag_id
    JOIN Teams AS attacker ON attacker.id = stolen.attacker_id
    JOIN Teams AS victim ON victim.id = flag.team_id
    JOIN GameSession AS session ON session.id = 1
    JOIN GameConfig AS game ON game.id = 1
    WHERE stolen.submit_time IS NOT NULL
      AND attacker.kind <> 'npc'
      AND victim.kind <> 'npc'
      AND (NOT game.game_running OR NOT session.public_board_frozen OR session.public_board_frozen_at IS NULL
           OR stolen.submit_time <= session.public_board_frozen_at)
      AND stolen.submit_time >= sqlc.arg(cursor_time)::TIMESTAMPTZ
      AND (stolen.submit_time, ('flag_stolen:' || stolen.flag_id::TEXT || ':' || stolen.attacker_id::TEXT)) >
          (sqlc.arg(cursor_time)::TIMESTAMPTZ, sqlc.arg(event_id)::TEXT)
    ORDER BY stolen.submit_time, stolen.flag_id, stolen.attacker_id
    LIMIT sqlc.arg(page_size)::INTEGER
), recent_announcements AS (
    SELECT announcement.id, announcement.title, announcement.markdown, announcement.author, announcement.created_at
    FROM PublicAnnouncements AS announcement
    JOIN GameSession AS session ON session.id = 1
    JOIN GameConfig AS game ON game.id = 1
    WHERE (NOT game.game_running OR NOT session.public_board_frozen OR session.public_board_frozen_at IS NULL
       OR announcement.created_at <= session.public_board_frozen_at)
      AND announcement.created_at >= sqlc.arg(cursor_time)::TIMESTAMPTZ
      AND (announcement.created_at, ('admin_message:' || announcement.id::TEXT)) >
          (sqlc.arg(cursor_time)::TIMESTAMPTZ, sqlc.arg(event_id)::TEXT)
    ORDER BY announcement.created_at, announcement.id
    LIMIT sqlc.arg(page_size)::INTEGER
), events AS (
    SELECT ('flag_stolen:' || stolen.flag_id::TEXT || ':' || stolen.attacker_id::TEXT)::TEXT AS id,
           stolen.submit_time AS created_at,
           jsonb_strip_nulls(jsonb_build_object(
               'id', 'flag_stolen:' || stolen.flag_id::TEXT || ':' || stolen.attacker_id::TEXT,
               'kind', 'flag_stolen',
               'created_at', stolen.submit_time,
               'attacker_id', stolen.attacker_id,
               'attacker_name', attacker.name,
               'attacker_delta', stolen.attacker_delta,
               'victim_id', flag.team_id,
               'victim_name', victim.name,
               'task_id', flag.task_id,
               'task_name', COALESCE(task.name, ''),
               'flag_round', flag.round,
               'capture_round', stolen.applied_round
           )) AS data
    FROM recent_flags AS stolen
    JOIN Flags AS flag ON flag.id = stolen.flag_id
    JOIN Teams AS attacker ON attacker.id = stolen.attacker_id
    JOIN Teams AS victim ON victim.id = flag.team_id
    JOIN Tasks AS task ON task.id = flag.task_id
    UNION ALL
    SELECT ('admin_message:' || announcement.id::TEXT)::TEXT AS id,
           announcement.created_at,
           jsonb_build_object(
               'id', 'admin_message:' || announcement.id::TEXT,
               'kind', 'admin_message',
               'created_at', announcement.created_at,
               'title', announcement.title,
               'markdown', announcement.markdown,
               'author', announcement.author
           ) AS data
    FROM recent_announcements AS announcement
)
SELECT event.data::TEXT AS payload
FROM events AS event
ORDER BY event.created_at, event.id
LIMIT sqlc.arg(page_size)::INTEGER;

-- name: ListFirstBloodEvents :many
-- Aggregate timestamps before resolving ties so the sort only sees potential winners.
WITH eligible AS NOT MATERIALIZED (
    SELECT flag.task_id, flag.team_id AS victim_id, flag.round AS flag_round, stolen.applied_round AS capture_round,
           stolen.flag_id, stolen.attacker_id, stolen.submit_time, stolen.attacker_delta,
           attacker.name AS attacker_name, victim.name AS victim_name
    FROM StolenFlags AS stolen
    JOIN Flags AS flag ON flag.id = stolen.flag_id
    JOIN Teams AS attacker ON attacker.id = stolen.attacker_id
    JOIN Teams AS victim ON victim.id = flag.team_id
    WHERE stolen.submit_time IS NOT NULL
      AND attacker.kind <> 'npc'
      AND victim.kind <> 'npc'
      AND stolen.attacker_id <> flag.team_id
), first_times AS (
    SELECT task_id, MIN(submit_time) AS submit_time
    FROM eligible
    GROUP BY task_id
), first_blood AS (
    SELECT DISTINCT ON (capture.task_id) capture.*, COALESCE(task.name, '') AS task_name
    FROM first_times
    JOIN eligible AS capture USING (task_id, submit_time)
    JOIN Tasks AS task ON task.id = capture.task_id
    WHERE EXISTS (
        SELECT 1
        FROM GameSession AS session
        WHERE session.id = 1
          AND session.generation = sqlc.arg(generation)::BIGINT
          AND NOT session.reset_pending
    )
    ORDER BY capture.task_id, capture.flag_id, capture.attacker_id
)
SELECT jsonb_strip_nulls(jsonb_build_object(
    'id', 'flag_stolen:' || stolen.flag_id::TEXT || ':' || stolen.attacker_id::TEXT,
    'kind', 'flag_stolen',
    'created_at', stolen.submit_time,
    'attacker_id', stolen.attacker_id,
    'attacker_name', stolen.attacker_name,
    'attacker_delta', stolen.attacker_delta,
    'victim_id', stolen.victim_id,
    'victim_name', stolen.victim_name,
    'task_id', stolen.task_id,
    'task_name', stolen.task_name,
    'flag_round', stolen.flag_round,
    'capture_round', stolen.capture_round
))::TEXT AS payload
FROM first_blood AS stolen
ORDER BY stolen.submit_time, stolen.flag_id, stolen.attacker_id;

-- name: InsertPublicAnnouncement :one
INSERT INTO PublicAnnouncements (title, markdown, author)
VALUES (sqlc.arg(title), sqlc.arg(markdown), sqlc.arg(author))
RETURNING id, title, markdown, author, created_at;
