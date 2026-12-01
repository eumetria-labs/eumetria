package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/mail"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"eumetria/internal/holidays"
)

// Profile is what a user says about themselves; all of it is optional.
type Profile struct {
	FirstName string `json:"first_name"`
	Surname   string `json:"surname"`
	Email     string `json:"email"`
	// HeightCM is the height in cm, 0 when not given: the coach's context.
	HeightCM int `json:"height_cm"`
	// Box is the gym where one trains, as written: on the pictures of
	// benchmark workouts.
	Box string `json:"box"`
	// Sex ("male", "female" or "") and the date of birth ("YYYY-MM-DD" or
	// ""): the nutrients' reference values, and the birthday greeting.
	Sex       string `json:"sex"`
	BirthDate string `json:"birth_date"`
	// Sleep is saved on its own (SaveSleep); only the owner's is used.
	Sleep Sleep `json:"sleep"`
}

// Sleep are the sleep settings: the goal in minutes (0 for the site's
// default), the weekdays off (Sunday 0 … Saturday 6, in order; nil for
// Saturday and Sunday) and the region of the public holidays ("" none).
type Sleep struct {
	Goal     int    `json:"goal"`
	FreeDays []int  `json:"free_days"`
	Holidays string `json:"holidays"`
}

var ErrBadSleep = errors.New("sleep: a goal from 4 to 12 hours, weekdays 0 to 6, a known region")

// Clean checks s and returns it tidied: the weekdays once each, in order.
func (s Sleep) Clean() (Sleep, error) {
	if s.Goal != 0 && (s.Goal < 240 || s.Goal > 720) || !holidays.Known(s.Holidays) {
		return s, ErrBadSleep
	}
	var days []int
	for d := range 7 {
		if slices.Contains(s.FreeDays, d) {
			days = append(days, d)
		}
	}
	for _, d := range s.FreeDays {
		if d < 0 || d > 6 {
			return s, ErrBadSleep
		}
	}
	s.FreeDays = days
	if s.FreeDays == nil {
		s.FreeDays = []int{} // every day a work day
	}
	return s, nil
}

// FreeWeekdays are the weekdays off; Saturday and Sunday when not set.
func (s Sleep) FreeWeekdays() []int {
	if s.FreeDays == nil {
		return []int{0, 6}
	}
	return s.FreeDays
}

// joinDays stores the weekdays off: "" not set (Saturday and Sunday), "-"
// none, else "0,6".
func joinDays(days []int) string {
	if days == nil {
		return ""
	}
	if len(days) == 0 {
		return "-"
	}
	parts := make([]string, len(days))
	for i, d := range days {
		parts[i] = strconv.Itoa(d)
	}
	return strings.Join(parts, ",")
}

func splitDays(s string) []int {
	if s == "" {
		return nil
	}
	out := []int{}
	for _, p := range strings.Split(s, ",") {
		if d, err := strconv.Atoi(p); err == nil {
			out = append(out, d)
		}
	}
	return out
}

var (
	ErrBadPersonName = errors.New("names: up to 64 characters")
	ErrBadEmail      = errors.New("not an e-mail address")
	ErrBadHeight     = errors.New("height: 50 to 272 cm")
	ErrBadBox        = errors.New("box: up to 64 characters")
	ErrBadSex        = errors.New("sex: male, female or none")
	ErrBadBirthDate  = errors.New("date of birth: a day from 1900 to today")
)

func validPersonName(s string) bool {
	return utf8.RuneCountInString(s) <= 64 && !strings.ContainsFunc(s, unicode.IsControl)
}

// Clean returns p trimmed, or why it is refused.
func (p Profile) Clean() (Profile, error) {
	p.FirstName, p.Surname = strings.TrimSpace(p.FirstName), strings.TrimSpace(p.Surname)
	p.Email = strings.TrimSpace(p.Email)
	p.Box = strings.Join(strings.Fields(p.Box), " ")
	if !validPersonName(p.FirstName) || !validPersonName(p.Surname) {
		return p, ErrBadPersonName
	}
	if p.Email != "" {
		// Only the address itself, not "Name <address>".
		a, err := mail.ParseAddress(p.Email)
		if err != nil || a.Address != p.Email || len(p.Email) > 254 {
			return p, ErrBadEmail
		}
	}
	if p.HeightCM != 0 && (p.HeightCM < 50 || p.HeightCM > 272) {
		return p, ErrBadHeight
	}
	if !validPersonName(p.Box) {
		return p, ErrBadBox
	}
	if p.Sex != "" && p.Sex != "male" && p.Sex != "female" {
		return p, ErrBadSex
	}
	if p.BirthDate != "" {
		d, err := time.Parse(time.DateOnly, p.BirthDate)
		if err != nil || d.Year() < 1900 || d.After(time.Now()) {
			return p, ErrBadBirthDate
		}
	}
	return p, nil
}

// AvatarURL is the address of a user's picture, "" without one. The version
// changes with the picture, so it can be cached for good.
func AvatarURL(userID, version int64) string {
	if version == 0 {
		return ""
	}
	return fmt.Sprintf("avatars/%d?v=%d", userID, version)
}

// Profile returns u's profile and the address of their picture.
func (s *Store) Profile(ctx context.Context, u *User) (Profile, string, error) {
	var p Profile
	var avatar int64
	var free string
	err := s.DB.QueryRowContext(ctx, "SELECT first_name, surname, email, height_cm, box, sex, birth_date, sleep_goal, free_days, holidays, avatar FROM profiles WHERE user_id = ?", u.ID).
		Scan(&p.FirstName, &p.Surname, &p.Email, &p.HeightCM, &p.Box, &p.Sex, &p.BirthDate, &p.Sleep.Goal, &free, &p.Sleep.Holidays, &avatar)
	if errors.Is(err, sql.ErrNoRows) {
		return Profile{}, "", nil
	}
	p.Sleep.FreeDays = splitDays(free)
	return p, AvatarURL(u.ID, avatar), err
}

// SaveProfile stores p as u's profile; the picture and the e-mail address
// stay: the address changes only through SetEmail or a confirmation
// (email.go). p comes from Clean.
func (s *Store) SaveProfile(ctx context.Context, u *User, p Profile) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO profiles (user_id, first_name, surname, height_cm, box, sex, birth_date) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (user_id) DO UPDATE SET first_name = excluded.first_name, surname = excluded.surname,
		height_cm = excluded.height_cm, box = excluded.box, sex = excluded.sex, birth_date = excluded.birth_date`, u.ID, p.FirstName, p.Surname, p.HeightCM, p.Box, p.Sex, p.BirthDate)
	return err
}

// SaveSleep stores u's sleep settings (from Sleep.Clean).
func (s *Store) SaveSleep(ctx context.Context, u *User, sl Sleep) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO profiles (user_id, sleep_goal, free_days, holidays) VALUES (?, ?, ?, ?)
		ON CONFLICT (user_id) DO UPDATE SET sleep_goal = excluded.sleep_goal, free_days = excluded.free_days, holidays = excluded.holidays`,
		u.ID, sl.Goal, joinDays(sl.FreeDays), sl.Holidays)
	return err
}

// OwnerID is the id of the site's owner (OwnerProfile), 0 for none.
func (s *Store) OwnerID(ctx context.Context) (int64, error) {
	var id int64
	err := s.DB.QueryRowContext(ctx, `SELECT id FROM users WHERE role_id = 1 AND disabled = 0 ORDER BY id LIMIT 1`).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return id, err
}

// OwnerProfile is the profile of the site's owner, the oldest admin account
// that isn't disabled: whose data the weekly review is about. Only what is
// about their data: sex, date of birth, height, box and sleep. Empty when
// there is none.
func (s *Store) OwnerProfile(ctx context.Context) (Profile, error) {
	var p Profile
	var free string
	err := s.DB.QueryRowContext(ctx, `SELECT coalesce(p.sex, ''), coalesce(p.birth_date, ''), coalesce(p.height_cm, 0), coalesce(p.box, ''), coalesce(p.sleep_goal, 0), coalesce(p.free_days, ''), coalesce(p.holidays, '') FROM users u
		LEFT JOIN profiles p ON p.user_id = u.id WHERE u.role_id = 1 AND u.disabled = 0 ORDER BY u.id LIMIT 1`).Scan(&p.Sex, &p.BirthDate, &p.HeightCM, &p.Box, &p.Sleep.Goal, &free, &p.Sleep.Holidays)
	if errors.Is(err, sql.ErrNoRows) {
		return Profile{}, nil
	}
	p.Sleep.FreeDays = splitDays(free)
	return p, err
}

// SetAvatar notes that u has a new picture, or none when has is false.
func (s *Store) SetAvatar(ctx context.Context, u *User, has bool) error {
	var version int64
	if has {
		version = s.now()
	}
	_, err := s.DB.ExecContext(ctx, `INSERT INTO profiles (user_id, avatar) VALUES (?, ?)
		ON CONFLICT (user_id) DO UPDATE SET avatar = excluded.avatar`, u.ID, version)
	return err
}

// TokenInfo is an API token as its owner sees it: never the token itself.
type TokenInfo struct {
	ID        int64      `json:"id"`
	Name      string     `json:"name"`
	Scopes    []string   `json:"scopes"`
	CreatedAt time.Time  `json:"created_at"`
	Expires   *time.Time `json:"expires,omitempty"`
	LastUsed  *time.Time `json:"last_used,omitempty"`
}

// APITokens lists u's tokens, the newest first, expired ones too.
func (s *Store) APITokens(ctx context.Context, u *User) ([]TokenInfo, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT id, name, scopes, created_at, expires_at, last_used_at FROM api_tokens WHERE user_id = ? ORDER BY id DESC", u.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	opt := func(v sql.NullInt64) *time.Time {
		if !v.Valid {
			return nil
		}
		t := time.Unix(v.Int64, 0).UTC()
		return &t
	}
	out := []TokenInfo{}
	for rows.Next() {
		var t TokenInfo
		var scopes string
		var created int64
		var expires, used sql.NullInt64
		if err := rows.Scan(&t.ID, &t.Name, &scopes, &created, &expires, &used); err != nil {
			return nil, err
		}
		t.Scopes, t.CreatedAt, t.Expires, t.LastUsed = strings.Fields(scopes), time.Unix(created, 0).UTC(), opt(expires), opt(used)
		out = append(out, t)
	}
	return out, rows.Err()
}

// DeleteAPIToken revokes one of u's tokens and returns its name.
func (s *Store) DeleteAPIToken(ctx context.Context, u *User, id int64) (string, error) {
	var name string
	err := s.DB.QueryRowContext(ctx, "DELETE FROM api_tokens WHERE id = ? AND user_id = ? RETURNING name", id, u.ID).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return name, err
}
