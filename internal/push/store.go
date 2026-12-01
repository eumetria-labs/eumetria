package push

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"eumetria/internal/db"
	"eumetria/internal/seal"
)

// MaxPerUser is how many devices one user may have notifications on.
const MaxPerUser = 10

var ErrTooMany = errors.New("push: too many devices")

// Store keeps the site's key and the subscriptions (push_keys,
// push_subscriptions).
type Store struct {
	DB *db.DB
	// Box seals the private key with SETTINGS_KEY; nil keeps it unsealed.
	Box *seal.Box
	Now func() time.Time
}

func (s *Store) now() int64 {
	if s.Now != nil {
		return s.Now().Unix()
	}
	return time.Now().Unix()
}

const keyContext = "push_keys"

// Keys is the site's VAPID key pair, made the first time it is needed.
// It stays: a new one would leave every subscription without notifications.
func (s *Store) Keys(ctx context.Context) (*Keys, error) {
	var stored string
	err := s.DB.QueryRowContext(ctx, "SELECT private FROM push_keys WHERE id = 1").Scan(&stored)
	if errors.Is(err, sql.ErrNoRows) {
		if err := s.create(ctx); err != nil {
			return nil, err
		}
		err = s.DB.QueryRowContext(ctx, "SELECT private FROM push_keys WHERE id = 1").Scan(&stored)
		if err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	}
	if seal.Sealed(stored) {
		if s.Box == nil {
			return nil, errors.New("push: the key is sealed and SETTINGS_KEY isn't set")
		}
		if stored, err = s.Box.Open(stored, keyContext); err != nil {
			return nil, err
		}
	}
	return ParseKeys(stored)
}

// create stores a new key pair unless there is one: of two first calls at
// once, the first one's key wins.
func (s *Store) create(ctx context.Context) error {
	k, err := NewKeys()
	if err != nil {
		return err
	}
	stored := k.Marshal()
	if s.Box != nil {
		if stored, err = s.Box.Seal(stored, keyContext); err != nil {
			return err
		}
	}
	_, err = s.DB.ExecContext(ctx, "INSERT INTO push_keys (id, private) VALUES (1, ?) ON CONFLICT (id) DO NOTHING", stored)
	return err
}

// Device is one subscription as its owner sees it.
type Device struct {
	ID        int64     `json:"id"`
	Session   int64     `json:"-"`
	UserAgent string    `json:"user_agent"`
	CreatedAt time.Time `json:"created_at"`
	Endpoint  string    `json:"-"`
}

// Add stores sub for the user's session, or moves it there when the
// browser had it already. sub comes from Check.
func (s *Store) Add(ctx context.Context, user, session int64, sub Subscription, userAgent string) error {
	if len(userAgent) > 256 {
		userAgent = userAgent[:256]
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// The endpoint is the browser's: whoever subscribed there last gets it.
	// A session is one browser: its earlier subscription is replaced.
	if _, err := tx.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE endpoint = ? OR session_id = ?", sub.Endpoint, session); err != nil {
		return err
	}
	var n int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM push_subscriptions WHERE user_id = ?", user).Scan(&n); err != nil {
		return err
	}
	if n >= MaxPerUser {
		return ErrTooMany
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO push_subscriptions (user_id, session_id, endpoint, p256dh, auth, user_agent, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, user, session, sub.Endpoint, sub.Keys.P256dh, sub.Keys.Auth, userAgent, s.now()); err != nil {
		return err
	}
	return tx.Commit()
}

// Remove deletes the user's subscription at endpoint; it reports whether
// there was one.
func (s *Store) Remove(ctx context.Context, user int64, endpoint string) (bool, error) {
	res, err := s.DB.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", user, endpoint)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// RemoveID deletes one of the user's subscriptions by its id.
func (s *Store) RemoveID(ctx context.Context, user, id int64) (bool, error) {
	res, err := s.DB.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE user_id = ? AND id = ?", user, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// Gone deletes a subscription the push service doesn't know any more.
func (s *Store) Gone(ctx context.Context, endpoint string) error {
	_, err := s.DB.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE endpoint = ?", endpoint)
	return err
}

// Devices lists the user's subscriptions, the newest first.
func (s *Store) Devices(ctx context.Context, user int64) ([]Device, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT id, session_id, user_agent, created_at, endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC", user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Device{}
	for rows.Next() {
		var d Device
		var created int64
		if err := rows.Scan(&d.ID, &d.Session, &d.UserAgent, &created, &d.Endpoint); err != nil {
			return nil, err
		}
		d.CreatedAt = time.Unix(created, 0).UTC()
		out = append(out, d)
	}
	return out, rows.Err()
}

// Subscriptions are the user's subscriptions to send to.
func (s *Store) Subscriptions(ctx context.Context, user int64) ([]Subscription, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?", user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Subscription
	for rows.Next() {
		var sub Subscription
		if err := rows.Scan(&sub.Endpoint, &sub.Keys.P256dh, &sub.Keys.Auth); err != nil {
			return nil, err
		}
		out = append(out, sub)
	}
	return out, rows.Err()
}
