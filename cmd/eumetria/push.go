package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"eumetria/internal/auth"
	"eumetria/internal/push"
	"eumetria/internal/settings"
	"eumetria/internal/update"
)

// Notifications on the user's devices (Web Push, internal/push): the
// security alerts the mail sends, and to admins who want it, a new version.
// A browser asks for them in the profile; the subscription belongs to that
// session and ends with it. Nothing is sent with -demo.
//
//	GET    /api/push           the site's public key, this user's devices    session
//	POST   /api/push           {endpoint, keys: {p256dh, auth}}: this device session
//	DELETE /api/push/{id}      one of this user's devices                    session
//	POST   /api/push/test      a test notification to this user's devices    session

// pushPerUser is how many notifications one user gets per hour at most;
// a flood of alerts shouldn't become one of notifications.
const pushPerUser = 20

// pushSubject is the VAPID contact without a public URL: the project's.
const pushSubject = "https://eumetria-labs.github.io/eumetria/"

// siteValues are the settings, whatever is set up; false with -demo or
// without settings.
func (a *app) siteValues(ctx context.Context) (settings.Values, bool) {
	if a.demo || a.runner == nil || a.runner.settings == nil {
		return settings.Values{}, false
	}
	v, err := a.runner.settings.Values(ctx)
	return v, err == nil
}

// pushDevice is a device in the list: "this" is the one asking.
type pushDevice struct {
	push.Device
	This bool `json:"this"`
}

func (a *app) pushInfo(w http.ResponseWriter, req *http.Request, p *principal) {
	ctx := req.Context()
	out := map[string]any{"on": !a.demo}
	if !a.demo {
		keys, err := a.push.Keys(ctx)
		if err != nil {
			a.failed(w, "push", err)
			return
		}
		out["key"] = keys.Public()
	}
	list, err := a.push.Devices(ctx, p.user.ID)
	if err != nil {
		a.failed(w, "push", err)
		return
	}
	devices := make([]pushDevice, len(list))
	for i, d := range list {
		devices[i] = pushDevice{d, d.Session == p.session.ID}
	}
	out["devices"] = devices
	writeJSON(w, http.StatusOK, out)
}

func (a *app) pushAdd(w http.ResponseWriter, req *http.Request, p *principal) {
	if a.demo {
		writeError(w, http.StatusForbidden, "demo")
		return
	}
	var in push.Subscription
	if !readJSON(w, req, &in) {
		return
	}
	sub, err := in.Check()
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad_subscription")
		return
	}
	err = a.push.Add(req.Context(), p.user.ID, p.session.ID, sub, req.UserAgent())
	if errors.Is(err, push.ErrTooMany) {
		writeError(w, http.StatusConflict, "too_many")
		return
	}
	if err != nil {
		a.failed(w, "push", err)
		return
	}
	a.audit_(req.Context(), p.user, "", "push_added", "", clientIP(req))
	a.pushInfo(w, req, p)
}

func (a *app) pushDelete(w http.ResponseWriter, req *http.Request, p *principal) {
	id, err := strconv.ParseInt(req.PathValue("id"), 10, 64)
	if err != nil {
		writeError(w, http.StatusNotFound, "not_found")
		return
	}
	ok, err := a.push.RemoveID(req.Context(), p.user.ID, id)
	if err != nil {
		a.failed(w, "push", err)
		return
	}
	if !ok {
		writeError(w, http.StatusNotFound, "not_found")
		return
	}
	a.audit_(req.Context(), p.user, "", "push_removed", "", clientIP(req))
	a.pushInfo(w, req, p)
}

// pushTest sends a test notification to the user's devices, and waits for
// it: the answer says how many took it.
func (a *app) pushTest(w http.ResponseWriter, req *http.Request, p *principal) {
	v, ok := a.siteValues(req.Context())
	if !ok {
		writeError(w, http.StatusForbidden, "demo")
		return
	}
	text := map[string]string{"en": "Notifications work on this device.", "de": "Benachrichtigungen funktionieren auf diesem Gerät."}
	sent, err := a.pushNow(req.Context(), v, p.user.ID, push.Message{Title: v.Title, Body: text[mailLang(v)], Tag: "test"})
	if errors.Is(err, errPushLimit) {
		writeError(w, http.StatusTooManyRequests, "too_many")
		return
	}
	if err != nil {
		a.failed(w, "push", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"sent": sent})
}

/* ---------- sending ---------- */

var errPushLimit = errors.New("push: over the limit")

// pushUser sends m to the user's devices in the background.
func (a *app) pushUser(ctx context.Context, user int64, m push.Message) {
	v, ok := a.siteValues(ctx)
	if !ok {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		if _, err := a.pushNow(ctx, v, user, m); err != nil && !errors.Is(err, errPushLimit) {
			log.Printf("push: %v", err)
		}
	}()
}

// pushNow sends m to each of the user's devices and returns how many took
// it. A device the push service no longer knows is deleted.
func (a *app) pushNow(ctx context.Context, v settings.Values, user int64, m push.Message) (int, error) {
	subs, err := a.push.Subscriptions(ctx, user)
	if err != nil || len(subs) == 0 {
		return 0, err
	}
	key := "push:" + strconv.FormatInt(user, 10)
	if a.pushLimit.Failures(key) >= pushPerUser {
		log.Printf("push: over the limit, not sending %q to user %d", m.Title, user)
		return 0, errPushLimit
	}
	a.pushLimit.Fail(key)
	keys, err := a.push.Keys(ctx)
	if err != nil {
		return 0, err
	}
	subject := pushSubject
	if strings.HasPrefix(v.PublicURL, "https://") {
		subject = v.PublicURL
	}
	s := &push.Sender{Keys: keys, Subject: subject, Client: pushClient}
	sent := 0
	for _, sub := range subs {
		err := s.Send(ctx, sub, m)
		switch {
		case err == nil:
			sent++
		case errors.Is(err, push.ErrGone) || errors.Is(err, push.ErrBadSubscription):
			if err := a.push.Gone(ctx, sub.Endpoint); err != nil {
				log.Printf("push: %v", err)
			}
		default:
			log.Printf("push: %v", err)
		}
	}
	return sent, nil
}

// pushClient is how notifications go out; tests replace it (nil: the
// package's own).
var pushClient *http.Client

// pushAlert is the alert of kind as a notification to u's devices.
func (a *app) pushAlert(ctx context.Context, u *auth.User, kind, detail string) {
	v, ok := a.siteValues(ctx)
	if !ok {
		return
	}
	t, ok := alertTexts[mailLang(v)][kind]
	if !ok {
		return
	}
	line := t.line
	if strings.Contains(line, "%s") {
		line = fmt.Sprintf(line, detail)
	}
	a.pushUser(ctx, u.ID, push.Message{Title: v.Title + ": " + t.subject, Body: line, URL: "#security", Tag: kind})
}

// pushAdmins is alertAdmins' notification.
func (a *app) pushAdmins(ctx context.Context, en, de string) {
	v, ok := a.siteValues(ctx)
	if !ok {
		return
	}
	line := en
	if mailLang(v) == "de" {
		line = de
	}
	for _, u := range a.admins(ctx) {
		a.pushUser(ctx, u.ID, push.Message{Title: v.Title, Body: line + ".", URL: "#admin=users", Tag: "admin"})
	}
}

// pushUpdate tells the admins' devices about res.Target once, when the
// setting says so.
func (a *app) pushUpdate(ctx context.Context, v settings.Values, res update.Result) {
	if !v.UpdatePush || res.Target == "" || a.demo {
		return
	}
	if pushed, _ := a.updateState(ctx, "pushed"); pushed == res.Target {
		return
	}
	body := fmt.Sprintf("Update to %s available (running %s).", res.Target, res.Running)
	if mailLang(v) == "de" {
		body = fmt.Sprintf("Update auf %s verfügbar (läuft: %s).", res.Target, res.Running)
	}
	for _, u := range a.admins(ctx) {
		a.pushUser(ctx, u.ID, push.Message{Title: v.Title, Body: body, URL: "#settings=update", Tag: "update"})
	}
	if err := a.setUpdateState(ctx, "pushed", res.Target); err != nil {
		log.Printf("update: %v", err)
	}
}

// admins are the users with admin rights who aren't disabled.
func (a *app) admins(ctx context.Context) []*auth.User {
	users, err := a.store.Users(ctx)
	if err != nil {
		log.Printf("push: %v", err)
		return nil
	}
	var out []*auth.User
	for _, u := range users {
		if u.Can(auth.ScopeAdmin) && !u.Disabled {
			out = append(out, u)
		}
	}
	return out
}
