-- Persist rejected (wrong) answers on each `results` row as a JSON string array so
-- /api/scores reads them with zero extra rows read, and backfill from `submissions`.
-- Also add a partial index on `submissions` for per-day/prompt wrong-answer queries
-- (only indexed on rejected rows, keeping write cost minimal).
ALTER TABLE results ADD COLUMN wrong_answers TEXT NOT NULL DEFAULT '[]';

UPDATE results
SET wrong_answers = COALESCE(
  (
    SELECT json_group_array(trim(s.raw_answer) ORDER BY s.seq)
    FROM submissions s
    WHERE s.run_id = results.run_id
      AND s.prompt_id = results.prompt_id
      AND s.kind = 'rejected'
      AND trim(s.raw_answer) != ''
  ),
  '[]'
)
WHERE EXISTS (
  SELECT 1
  FROM submissions s
  WHERE s.run_id = results.run_id
    AND s.prompt_id = results.prompt_id
    AND s.kind = 'rejected'
    AND trim(s.raw_answer) != ''
);

CREATE INDEX IF NOT EXISTS submissions_rejected_day_prompt
  ON submissions(day, prompt_id, seq)
  WHERE kind = 'rejected';
