-- The profile (2026-12-01): the Instagram handle goes (nothing used it);
-- the height in cm (0: not given) and the box, the gym where one trains,
-- shown on benchmark workout pictures, come.
ALTER TABLE profiles DROP COLUMN instagram;
ALTER TABLE profiles ADD COLUMN height_cm INTEGER NOT NULL DEFAULT 0;
ALTER TABLE profiles ADD COLUMN box TEXT NOT NULL DEFAULT '';

-- Web Push (internal/push): the site's VAPID key, made on first use (the
-- private key sealed with SETTINGS_KEY when it is set) ...
CREATE TABLE push_keys (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    private TEXT NOT NULL
) STRICT;

-- ... and the browsers that get notifications. Each belongs to the
-- session that asked for it and ends with it.
CREATE TABLE push_subscriptions (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    session_id INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    endpoint   TEXT NOT NULL UNIQUE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);
CREATE INDEX push_subscriptions_session ON push_subscriptions (session_id);
