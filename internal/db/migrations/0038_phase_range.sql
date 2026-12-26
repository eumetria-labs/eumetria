-- The weight range of a maintain phase: the weight to hold and how far
-- either side of it is fine, in kg. target_kg 0 means the Yazio weight
-- goal, band_kg 0 the default (phases.DefaultBand). 0 for other kinds.
ALTER TABLE phases ADD COLUMN target_kg REAL NOT NULL DEFAULT 0;
ALTER TABLE phases ADD COLUMN band_kg REAL NOT NULL DEFAULT 0;
