-- Optional duration in seconds on a benchmark result (Max reps, AMRAP):
-- for workouts whose time changes from go to go (Murph prep, progressive
-- EMOMs, …), 0 when omitted. At the same score a shorter time wins, and
-- timed Max reps results also track pace in reps per minute.
ALTER TABLE wod_results ADD COLUMN duration INTEGER NOT NULL DEFAULT 0;
