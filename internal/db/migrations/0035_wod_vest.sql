-- A weighted vest worn for a benchmark result (Murph, …): vest is its
-- weight as written, in vest_unit ('kg' or 'lb'), 0 for none. Results in
-- a vest have their own best, apart from those without (as scaled ones
-- do); among them a heavier vest beats a lighter one whatever the time,
-- rounds, reps or load, and at the same weight the score decides.
ALTER TABLE wod_results ADD COLUMN vest REAL NOT NULL DEFAULT 0;
ALTER TABLE wod_results ADD COLUMN vest_unit TEXT NOT NULL DEFAULT 'kg' CHECK (vest_unit IN ('kg', 'lb'));
