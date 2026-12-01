package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"eumetria/internal/auth"
	"eumetria/internal/checkins"
	"eumetria/internal/coach"
	"eumetria/internal/imgmeta"
	"eumetria/internal/lifts"
	"eumetria/internal/mail"
	"eumetria/internal/notes"
	"eumetria/internal/phases"
	"eumetria/internal/push"
	"eumetria/internal/sessions"
	"eumetria/internal/stats"
	"eumetria/internal/wods"
)

// Every route of the server and who may use it. routes() is the only place
// a route is registered and each one names its access; a test fails when
// one doesn't (deny by default), and every route but the open ones answers
// 401 without a session. Data routes also need a scope of the user's role
// (internal/auth, roles.go): without it they answer 403.
//
//	GET    /                  page files, compiled in (site.Files) or from -site    open
//	GET    /healthz           200 while syncs succeed, 503 when the data is stale  open
//	POST   /api/login         {name, password, remember} → session cookie, or a    open
//	                          ticket for the second factor (mfa.go)
//	POST   /api/login/code    {ticket, kind: totp|recovery, code} → session        open
//	POST   /api/login/key/begin, …/finish     a key as the second factor           open
//	POST   /api/login/passkey/begin, …/finish  a passkey alone                     open
//	GET    /api/stats         the data the page shows, built for the role's scopes  signed in
//	GET    /days/{name}       older days, one file per year (listed in the stats)  signed in
//	GET    /photos/{name}     a meal or recipe photo, without metadata             signed in, view.photos
//	GET    /routes/{name}     a workout's GPS track                                signed in, view.routes
//	GET    /api/notes         workout notes (?from, ?to: days), notes.go           signed in, view.notes
//	PUT    /api/notes/{key}   {markdown}: a workout's note, new or changed         edit.notes
//	DELETE /api/notes/{key}   deletes it                                           edit.notes
//	POST   /api/notes/{key}/images  {image}: stores one, answers its address       edit.notes
//	POST   /api/notes/{key}/transcribe  {src}: a whiteboard photo as Markdown (whiteboard.go)  edit.notes
//	GET    /note-images/{name}  an image in a note                                 signed in, view.notes
//	GET    /api/lifts         personal bests in lifts, lifts.go                   signed in, view.health
//	POST   /api/lifts         {lift, kg, reps, date, note}: a new entry            edit.lifts
//	PUT    /api/lifts/{id}    the same: changes one                                edit.lifts
//	DELETE /api/lifts/{id}    deletes one                                          edit.lifts
//	GET    /api/phases        phases (cut, bulk, …) and events, phases.go        signed in, view.nutrition or view.health
//	POST   /api/phases        {kind, label, start, end, note}: a new one          edit.lifts
//	PUT    /api/phases/{id}   the same: changes one                                edit.lifts
//	DELETE /api/phases/{id}   deletes one                                          edit.lifts
//	GET    /api/wods          benchmark workouts and results, wods.go             signed in, view.health
//	POST   /api/wods          {name, scoring, description}: a new workout         edit.lifts
//	PUT    /api/wods/{id}     the same: changes one                                edit.lifts
//	DELETE /api/wods/{id}     deletes one with its results                         edit.lifts
//	POST   /api/wods/{id}/results  {value, reps, scaled, date, note}: a result    edit.lifts
//	PUT    /api/wod-results/{id}   the same: changes one                           edit.lifts
//	DELETE /api/wod-results/{id}   deletes one                                     edit.lifts
//	GET    /avatars/{id}      a user's picture                                     signed in
//	GET    /api/me            who is signed in, with their scopes                  signed in
//	POST   /api/logout        ends this session                                    session
//	POST   /api/logout-all    ends every session of this user                      session
//	GET    /api/sessions      this user's sessions                                 session
//	DELETE /api/sessions/{id} ends one of them                                     session
//	GET    /api/security      this user's second factors                           session
//	POST   /api/security/password  {current, new}: changes the password            session
//	POST   /api/security/key/begin, …/finish   adds a passkey or security key       session, recent sign-in
//	DELETE /api/security/key/{id}              removes one                          session, recent sign-in
//	POST   /api/security/totp/begin, …/confirm  sets up the authenticator app       session, recent sign-in
//	DELETE /api/security/totp                  removes it                           session, recent sign-in
//	POST   /api/security/recovery              ten new recovery codes               session, recent sign-in
//	GET    /api/profile       this user's profile (profile.go)                     session
//	PUT    /api/profile       {first_name, surname, email, height_cm, box, sex, birth_date}  session
//	GET    /api/push          the site's push key and this user's devices (push.go) session
//	POST   /api/push          {endpoint, keys}: notifications on this device      session
//	DELETE /api/push/{id}     notifications off on one device                       session
//	POST   /api/push/test     a test notification                                   session
//	POST   /api/profile/avatar  {image}: a new picture                             session
//	DELETE /api/profile/avatar  removes it                                         session
//	PUT    /api/profile/layout  {order, hidden}: the dashboard's cards              session
//	GET    /api/tokens        this user's API tokens                               session
//	POST   /api/tokens        {name, scopes, days}: makes one, shown once          session, recent sign-in
//	DELETE /api/tokens/{id}   revokes one                                          session
//	GET    /api/audit         the audit log                                        admin
//	GET    /api/admin/users   every account (manage.go)                            admin
//	POST   /api/admin/users   {name, password, role}: adds one                     admin, recent sign-in
//	PATCH  /api/admin/users/{id}  {role, disabled, require_second_factor}          admin, recent sign-in
//	POST   /api/admin/users/{id}/password  {password}: a new one, ends sessions    admin, recent sign-in
//	GET    /api/admin/roles   the roles and every scope                            admin
//	PUT    /api/admin/roles/{name}  {scopes}: makes or changes a role              admin, recent sign-in
//	DELETE /api/admin/roles/{name}  deletes one nobody has                         admin, recent sign-in
//	GET    /api/admin/sessions  everyone's sessions                                admin
//	DELETE /api/admin/sessions/{id}  ends one                                      admin
//	GET    /api/admin/notes   notes whose workout is gone                          admin
//	GET    /api/admin/settings  the settings, without secrets (settings.go)        admin
//	PUT    /api/admin/settings  {values, reset}: changes them                      admin, recent sign-in
//	POST   /api/admin/settings/test/yazio  tries the saved login                   admin
//	POST   /api/admin/reviews/rewrite  writes every review again, in the background  admin, recent sign-in
//	POST   /api/google/connect  starts Connect Google, answers where to go         admin, recent sign-in
//	GET    /api/admin/backups  the last backups (backup.go)                        admin
//	POST   /api/admin/backups  backs up now, in the background                     admin
//	POST   /api/admin/backups/test-drive  uploads and deletes a small file         admin
//	GET    /api/admin/update  version, channel, last update check, system (update.go)  admin
//	POST   /api/admin/update/check  checks GitHub for an update now                admin
//	POST   /api/admin/update  {kind}: backs up, then has the updater install (apply.go)  admin, recent sign-in
//	GET    /api/google/callback  where Google sends the browser back               admin
//	DELETE /api/google        disconnects                                          admin, recent sign-in
//	GET    /api/coach         the coach chat: on or off, the user's threads (coach.go)  use.coach
//	GET    /api/coach/threads/{id}  a thread's messages; DELETE deletes it          use.coach
//	POST   /api/coach/ask     {thread, text}: asks; the answer streams back (SSE)  use.coach
//	POST   /api/mcp           the MCP server: JSON-RPC, read-only tools (mcp.go)   mcp token
//	GET    /api/status        sync state                                           sync
//	POST   /api/sync          starts a sync now (?all=1 re-fetches everything)     sync
//
// "Signed in" is a session or an API token with the read scope; "admin" a
// session of a role with the admin scope; "edit.notes" a session of a role
// with that scope, "edit.lifts" likewise; "sync" a session of a role with the sync scope, or such a
// user's token with the sync scope. Admin and sync rights, and notes written
// with them, count only once the user has a second factor. API tokens
// are sent as "Authorization: Bearer eum_…" and made in the profile or with
// -create-token;
// with "read" they see what the user's role sees; with "mcp" they may use
// /api/mcp (and only that), which shows the same.

type access int

const (
	open          access = iota + 1 // anyone
	signedIn                        // a session, or a token with "read"
	ownSession                      // a session (an API token can't manage sessions)
	adminOnly                       // a session with the admin scope
	syncAccess                      // a session with the sync scope, or a token with "sync"
	noteWriter                      // a session with the edit.notes scope
	liftWriter                      // a session with the edit.lifts scope (lifts and benchmark workouts)
	checkinWriter                   // a session with the edit.checkin scope (check-ins and day tags)
	mcpToken                        // an API token with the mcp scope (mcp.go)
	coachUser                       // a session with the use.coach scope (coach.go)
)

type route struct {
	method, path string
	access       access
	handle       func(http.ResponseWriter, *http.Request, *principal)
}

// principal is who makes a request: a user with a session or an API token.
type principal struct {
	user    *auth.User
	session *auth.Session
	token   *auth.APIToken
}

// can reports whether p may use scope: a session has its role's scopes, a
// token those of them its own scopes cover ("read" the view scopes, "sync"
// syncing).
func (p *principal) can(scope string) bool {
	if !p.user.Can(scope) {
		return false
	}
	switch {
	case p.session != nil:
		return true
	case strings.HasPrefix(scope, "view."):
		return p.token.Has("read")
	case scope == auth.ScopeSync:
		return p.token.Has("sync")
	}
	return false
}

// views are the view scopes p has: what the data is built for.
func (p *principal) views() []string {
	var out []string
	for _, sc := range auth.ViewScopes {
		if p.can(sc) {
			out = append(out, sc)
		}
	}
	return out
}

const sessionCookie = "__Host-eumetria_session"

type app struct {
	runner   *runner
	store    *auth.Store
	notes    *notes.Store
	lifts    *lifts.Store
	wods     *wods.Store
	training *sessions.Store // training sessions (sets × reps)
	phases   *phases.Store
	checkins *checkins.Store
	chats    *coach.Store // the coach chat's threads
	coach    coachState
	data     *published
	photoDir string
	// Images in notes (internal/notes, images.go).
	noteImages string
	avatars    string
	site       http.Handler
	tags       map[string]string
	// Failed sign-ins per account name from one network and per address
	// (limits.go). A name locks for that network after 5 within 15
	// minutes, for 15 minutes, doubling up to a day; an address after 20.
	// nameLoad counts a name's failures from everywhere: it slows sign-ins
	// down, it never locks.
	byName, byIP, nameLoad *auth.Limiter
	// unknownDevice is a name's budget for sign-ins from browsers without
	// its device cookie while the name is under pressure (limits.go).
	unknownDevice *auth.Limiter
	nameGate      gates
	// Note images each user uploaded within the last hour (notes.go).
	uploads *auth.Limiter
	// mcpCalls counts each MCP token's tool calls per minute (mcp.go).
	mcpCalls *auth.Limiter
	// E-mail (email.go): the queue, and how much went out per hour and day.
	outbox               *mail.Outbox
	mailLimit, mailDaily *auth.Limiter
	ready                atomic.Bool  // an account exists
	pending              pendingStore // sign-in tickets and WebAuthn ceremonies
	// One WebAuthn configuration per origin the site is reached at.
	relyingParties sync.Map
	// -demo: notes and lifts may be written without a second factor, so
	// the demo account (demo / demo, guarding nothing) can try them.
	// Admin and sync rights still need one.
	demo bool
	// The update check (update.go).
	updates *updates
	// Notifications on devices (push.go), and how many each user got per hour.
	push      *push.Store
	pushLimit *auth.Limiter
}

func newHandler(r *runner, pages fs.FS, data *published, photoDir, noteImages, avatars string, store *auth.Store) http.Handler {
	a := &app{
		runner:        r,
		demo:          r != nil && r.cfg.demo,
		store:         store,
		notes:         &notes.Store{DB: store.DB, Now: store.Now},
		lifts:         &lifts.Store{DB: store.DB, Now: store.Now},
		wods:          &wods.Store{DB: store.DB, Now: store.Now},
		training:      &sessions.Store{DB: store.DB, Now: store.Now},
		phases:        &phases.Store{DB: store.DB, Now: store.Now},
		checkins:      &checkins.Store{DB: store.DB, Now: store.Now},
		chats:         &coach.Store{DB: store.DB, Now: store.Now},
		push:          &push.Store{DB: store.DB, Box: store.Box, Now: store.Now},
		pushLimit:     auth.NewLimiter(0, time.Hour, 0, 0),
		data:          data,
		photoDir:      photoDir,
		noteImages:    noteImages,
		avatars:       avatars,
		site:          http.FileServerFS(noDirs{pages}),
		tags:          etags(pages),
		byName:        auth.NewLimiter(5, 15*time.Minute, 15*time.Minute, 24*time.Hour),
		byIP:          auth.NewLimiter(20, 15*time.Minute, 15*time.Minute, 24*time.Hour),
		nameLoad:      auth.NewLimiter(0, 15*time.Minute, 0, 0),
		unknownDevice: auth.NewLimiter(unknownBudget, time.Hour, time.Hour, 24*time.Hour),
		uploads:       auth.NewLimiter(0, time.Hour, 0, 0),
		mcpCalls:      auth.NewLimiter(0, time.Minute, 0, 0),
		updates:       newUpdates(),
	}
	a.startMail()
	// The daily update check; never with -demo, which doesn't go online.
	if r != nil && r.settings != nil && !a.demo {
		go a.updateLoop(context.Background())
	}
	mux := http.NewServeMux()
	for _, rt := range a.routes() {
		mux.Handle(rt.method+" "+rt.path, a.guard(rt))
	}
	return securityHeaders(mux)
}

func (a *app) routes() []route {
	return []route{
		{"GET", "/", open, a.page},
		{"GET", "/healthz", open, a.health},
		{"POST", "/api/login", open, a.login},
		{"POST", "/api/login/code", open, a.loginCode},
		{"POST", "/api/login/key/begin", open, a.loginKeyBegin},
		{"POST", "/api/login/key/finish", open, a.loginKeyFinish},
		{"POST", "/api/login/passkey/begin", open, a.loginPasskeyBegin},
		{"POST", "/api/login/passkey/finish", open, a.loginPasskeyFinish},
		{"POST", "/api/invite", open, a.inviteCheck},
		{"POST", "/api/invite/accept", open, a.inviteAccept},
		{"GET", "/api/stats", signedIn, a.stats},
		{"GET", "/days/{name}", signedIn, a.file("days")},
		{"GET", "/photos/{name}", signedIn, scoped(auth.ViewPhotos, a.photo)},
		{"GET", "/routes/{name}", signedIn, scoped(auth.ViewRoutes, a.file("routes"))},
		{"GET", "/api/notes", signedIn, scoped(auth.ViewNotes, a.notesList)},
		{"PUT", "/api/notes/{key}", noteWriter, a.notePut},
		{"DELETE", "/api/notes/{key}", noteWriter, a.noteDelete},
		{"POST", "/api/notes/{key}/images", noteWriter, a.noteImagePost},
		{"POST", "/api/notes/{key}/transcribe", noteWriter, a.whiteboard},
		{"GET", "/note-images/{name}", signedIn, scoped(auth.ViewNotes, a.noteImage)},
		{"GET", "/api/lifts", signedIn, scoped(auth.ViewHealth, a.liftsList)},
		{"POST", "/api/lifts", liftWriter, a.liftPost},
		{"PUT", "/api/lifts/{id}", liftWriter, a.liftPut},
		{"DELETE", "/api/lifts/{id}", liftWriter, a.liftDelete},
		{"GET", "/api/checkins", signedIn, scoped(auth.ViewHealth, a.checkinsList)},
		{"PUT", "/api/checkins/{date}", checkinWriter, a.checkinPut},
		{"DELETE", "/api/checkins/{date}", checkinWriter, a.checkinDelete},
		{"GET", "/api/phases", signedIn, a.phasesList},
		{"POST", "/api/phases", liftWriter, a.phasePost},
		{"PUT", "/api/phases/{id}", liftWriter, a.phasePut},
		{"DELETE", "/api/phases/{id}", liftWriter, a.phaseDelete},
		{"GET", "/api/training/sessions", signedIn, scoped(auth.ViewHealth, a.sessionsList)},
		{"POST", "/api/training/sessions", liftWriter, a.sessionPost},
		{"PUT", "/api/training/sessions/{id}", liftWriter, a.sessionPut},
		{"DELETE", "/api/training/sessions/{id}", liftWriter, a.sessionDelete},
		{"GET", "/api/wods", signedIn, scoped(auth.ViewHealth, a.wodsList)},
		{"POST", "/api/wods", liftWriter, a.wodPost},
		{"PUT", "/api/wods/{id}", liftWriter, a.wodPut},
		{"DELETE", "/api/wods/{id}", liftWriter, a.wodDelete},
		{"POST", "/api/wods/{id}/results", liftWriter, a.wodResultPost},
		{"PUT", "/api/wod-results/{id}", liftWriter, a.wodResultPut},
		{"DELETE", "/api/wod-results/{id}", liftWriter, a.wodResultDelete},
		{"GET", "/avatars/{id}", signedIn, a.avatar},
		{"GET", "/api/me", signedIn, a.me},
		{"POST", "/api/logout", ownSession, a.logout},
		{"POST", "/api/logout-all", ownSession, a.logoutAll},
		{"GET", "/api/sessions", ownSession, a.sessions},
		{"DELETE", "/api/sessions/{id}", ownSession, a.deleteSession},
		{"GET", "/api/security", ownSession, a.security},
		{"POST", "/api/security/password", ownSession, a.changePassword},
		{"POST", "/api/security/reauth", ownSession, a.reauth},
		{"POST", "/api/security/reauth/key/begin", ownSession, a.reauthKeyBegin},
		{"POST", "/api/security/reauth/key/finish", ownSession, a.reauthKeyFinish},
		{"POST", "/api/notices/seen", ownSession, a.noticesSeen},
		{"POST", "/api/profile/email/confirm", ownSession, a.emailConfirm},
		{"POST", "/api/profile/email/send", ownSession, a.emailResend},
		{"POST", "/api/security/key/begin", ownSession, a.keyBegin},
		{"POST", "/api/security/key/finish", ownSession, a.keyFinish},
		{"DELETE", "/api/security/key/{id}", ownSession, a.keyDelete},
		{"POST", "/api/security/totp/begin", ownSession, a.totpBegin},
		{"POST", "/api/security/totp/confirm", ownSession, a.totpConfirm},
		{"DELETE", "/api/security/totp", ownSession, a.totpDelete},
		{"POST", "/api/security/recovery", ownSession, a.recoveryCodes},
		{"GET", "/api/profile", ownSession, a.profile},
		{"PUT", "/api/profile", ownSession, a.profileSave},
		{"PUT", "/api/profile/sleep", ownSession, a.profileSleep},
		{"POST", "/api/profile/avatar", ownSession, a.avatarPost},
		{"DELETE", "/api/profile/avatar", ownSession, a.avatarDelete},
		{"PUT", "/api/profile/layout", ownSession, a.layoutSave},
		{"GET", "/api/push", ownSession, a.pushInfo},
		{"POST", "/api/push", ownSession, a.pushAdd},
		{"DELETE", "/api/push/{id}", ownSession, a.pushDelete},
		{"POST", "/api/push/test", ownSession, a.pushTest},
		{"GET", "/api/tokens", ownSession, a.tokens},
		{"POST", "/api/tokens", ownSession, a.tokenCreate},
		{"DELETE", "/api/tokens/{id}", ownSession, a.tokenDelete},
		{"GET", "/api/audit", adminOnly, a.audit},
		{"GET", "/api/admin/users", adminOnly, a.adminUsers},
		{"POST", "/api/admin/users", adminOnly, a.adminCreateUser},
		{"PATCH", "/api/admin/users/{id}", adminOnly, a.adminChangeUser},
		{"DELETE", "/api/admin/users/{id}", adminOnly, a.adminDeleteUser},
		{"POST", "/api/admin/users/{id}/password", adminOnly, a.adminResetPassword},
		{"POST", "/api/admin/users/{id}/enrol-link", adminOnly, a.adminEnrolLink},
		{"POST", "/api/admin/users/{id}/invite", adminOnly, a.adminInvite},
		{"GET", "/api/admin/roles", adminOnly, a.adminRoles},
		{"PUT", "/api/admin/roles/{name}", adminOnly, a.adminSaveRole},
		{"DELETE", "/api/admin/roles/{name}", adminOnly, a.adminDeleteRole},
		{"GET", "/api/admin/sessions", adminOnly, a.adminSessions},
		{"DELETE", "/api/admin/sessions/{id}", adminOnly, a.adminEndSession},
		{"GET", "/api/admin/notes", adminOnly, a.adminNotes},
		{"GET", "/api/admin/settings", adminOnly, a.settingsGet},
		{"PUT", "/api/admin/settings", adminOnly, a.settingsSave},
		{"POST", "/api/admin/settings/test/yazio", adminOnly, a.settingsTestYazio},
		{"POST", "/api/admin/settings/test/smtp", adminOnly, a.smtpTest},
		{"POST", "/api/admin/reviews/rewrite", adminOnly, a.reviewsRewrite},
		{"GET", "/api/admin/backups", adminOnly, a.backups},
		{"POST", "/api/admin/backups", adminOnly, a.backupNow},
		{"POST", "/api/admin/backups/test-drive", adminOnly, a.backupTestDrive},
		{"GET", "/api/admin/update", adminOnly, a.updateGet},
		{"POST", "/api/admin/update/check", adminOnly, a.updateCheck},
		{"POST", "/api/admin/update", adminOnly, a.updateApply},
		{"POST", "/api/google/connect", adminOnly, a.googleConnect},
		{"GET", "/api/google/callback", adminOnly, a.googleCallbackRoute},
		{"DELETE", "/api/google", adminOnly, a.googleDisconnect},
		{"GET", "/api/coach", coachUser, a.coachHome},
		{"GET", "/api/coach/threads/{id}", coachUser, a.coachThread},
		{"DELETE", "/api/coach/threads/{id}", coachUser, a.coachDelete},
		{"POST", "/api/coach/ask", coachUser, a.coachAsk},
		{"POST", "/api/mcp", mcpToken, a.mcp},
		{"GET", "/api/mcp", mcpToken, a.mcpOther},
		{"DELETE", "/api/mcp", mcpToken, a.mcpOther},
		{"GET", "/api/status", syncAccess, a.status},
		{"POST", "/api/sync", syncAccess, a.sync},
	}
}

// guard lets a request through to its route only with the access the
// route needs, and only same-origin JSON for anything that changes state.
func (a *app) guard(rt route) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if strings.HasPrefix(req.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
		}
		unsafe := req.Method != http.MethodGet && req.Method != http.MethodHead
		bearer := strings.HasPrefix(req.Header.Get("Authorization"), "Bearer ")
		// Cookies go along with requests other sites trigger; tokens don't.
		if unsafe && !bearer && !sameOriginJSON(req) {
			writeError(w, http.StatusForbidden, "cross_site")
			return
		}
		if rt.access == open {
			rt.handle(w, req, nil)
			return
		}
		if !a.hasAccounts(req.Context()) {
			writeError(w, http.StatusServiceUnavailable, "setup")
			return
		}
		p, err := a.principal(req, bearer)
		if err != nil {
			log.Printf("auth: %v", err)
			writeError(w, http.StatusInternalServerError, "server")
			return
		}
		if p == nil {
			writeError(w, http.StatusUnauthorized, "signin")
			return
		}
		var ok bool
		switch rt.access {
		case signedIn:
			ok = p.session != nil || p.token.Has("read")
		case ownSession:
			ok = p.session != nil
		case adminOnly:
			ok = p.session != nil && p.user.Can(auth.ScopeAdmin)
		case syncAccess:
			ok = p.can(auth.ScopeSync)
		case noteWriter:
			ok = p.can(auth.EditNotes)
		case liftWriter:
			ok = p.can(auth.EditLifts)
		case checkinWriter:
			ok = p.can(auth.EditCheckin)
		case mcpToken:
			ok = p.token != nil && p.token.Has(auth.TokenMCP)
		case coachUser:
			ok = p.session != nil && p.user.Can(auth.UseCoach)
		}
		if !ok {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		if a.factorGate(rt, p) {
			f, err := a.store.Factors(req.Context(), p.user)
			if err != nil || !f.Any() {
				writeError(w, http.StatusForbidden, "second_factor_required")
				return
			}
		}
		rt.handle(w, req, p)
	})
}

// factorGate reports whether rt needs p's user to have a second factor.
// Admin and sync rights need one, from a session or a token (a sync token
// made before the factor was removed doesn't keep working). So does writing
// notes and lifts, except with -demo. A user an admin asked to set one up
// gets nothing but their own account (/api/me and the session routes, to
// set it up) until they have; the check lives here, for every route, so no
// handler can forget it.
func (a *app) factorGate(rt route, p *principal) bool {
	switch rt.access {
	case adminOnly, syncAccess:
		return true
	case noteWriter, liftWriter, checkinWriter:
		if !a.demo {
			return true
		}
	}
	return p.user.RequireSecondFactor && rt.access != ownSession && rt.path != "/api/me"
}

// needsFactor reports whether u must have a second factor for some of
// their rights: auth.User.NeedsSecondFactor, plus writing outside -demo.
func (a *app) needsFactor(u *auth.User) bool { return needsFactor(u, a.demo) }

func needsFactor(u *auth.User, demo bool) bool {
	return u.NeedsSecondFactor() || !demo && (u.Can(auth.EditNotes) || u.Can(auth.EditLifts) || u.Can(auth.EditCheckin))
}

// scoped lets only principals with scope through to h.
func scoped(scope string, h func(http.ResponseWriter, *http.Request, *principal)) func(http.ResponseWriter, *http.Request, *principal) {
	return func(w http.ResponseWriter, req *http.Request, p *principal) {
		if !p.can(scope) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		h(w, req, p)
	}
}

// sameOriginJSON reports whether a request comes from this site's own page:
// the browser says so (Sec-Fetch-Site), or at least sends a matching
// Origin, and the body is JSON, which a plain HTML form can't send.
func sameOriginJSON(req *http.Request) bool {
	if ct, _, _ := mime.ParseMediaType(req.Header.Get("Content-Type")); ct != "application/json" {
		return false
	}
	switch req.Header.Get("Sec-Fetch-Site") {
	case "same-origin":
		return true
	case "":
		o, err := url.Parse(req.Header.Get("Origin"))
		return err == nil && o.Host != "" && o.Host == req.Host
	}
	return false
}

// principal finds who makes the request: an API token in the
// Authorization header, or else a session cookie. nil means nobody.
func (a *app) principal(req *http.Request, bearer bool) (*principal, error) {
	ctx := req.Context()
	if bearer {
		tok, u, err := a.store.APIToken(ctx, strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer "))
		if errors.Is(err, auth.ErrNotFound) {
			log.Printf("api: rejected token from %s", clientIP(req))
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return &principal{user: u, token: tok}, nil
	}
	c, err := req.Cookie(sessionCookie)
	if err != nil {
		return nil, nil
	}
	sess, u, err := a.store.Session(ctx, c.Value)
	if errors.Is(err, auth.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &principal{user: u, session: sess}, nil
}

// hasAccounts reports whether an account exists. Until one does the server
// shows the page but no data, and says how to make one.
func (a *app) hasAccounts(ctx context.Context) bool {
	if a.ready.Load() {
		return true
	}
	has, err := a.store.HasUsers(ctx)
	if err != nil {
		log.Printf("auth: %v", err)
		return false
	}
	if has {
		a.ready.Store(true)
	}
	return has
}

/* ---------- open ---------- */

func (a *app) page(w http.ResponseWriter, req *http.Request, _ *principal) {
	// With -site the page folder may hold what -out wrote for working on
	// plain files: all of the data, which only comes from /api/stats here.
	if path.Clean(req.URL.Path) == "/stats.json" {
		http.NotFound(w, req)
		return
	}
	if strings.HasPrefix(req.URL.Path, "/fonts/") || strings.HasPrefix(req.URL.Path, "/icons/") {
		w.Header().Set("Cache-Control", "public, max-age=604800")
	} else {
		// Page code: revalidate every time, so a new image shows up at once.
		w.Header().Set("Cache-Control", "no-cache")
	}
	if tag, ok := a.tags[strings.TrimPrefix(path.Clean(req.URL.Path), "/")]; ok {
		w.Header().Set("ETag", tag)
	}
	a.site.ServeHTTP(w, req)
}

func (a *app) health(w http.ResponseWriter, _ *http.Request, _ *principal) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.runner.healthy(time.Now()) {
		http.Error(w, "stale", http.StatusServiceUnavailable)
		return
	}
	fmt.Fprintln(w, "ok")
}

type loginRequest struct {
	Name     string `json:"name"`
	Password string `json:"password"`
	Remember bool   `json:"remember"`
}

func (a *app) login(w http.ResponseWriter, req *http.Request, _ *principal) {
	ctx := req.Context()
	if !a.hasAccounts(ctx) {
		writeError(w, http.StatusServiceUnavailable, "setup")
		return
	}
	var in loginRequest
	if !readJSON(w, req, &in) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	ip := clientIP(req)
	tries, ok := a.try(w, ip, in.Name)
	if !ok {
		return
	}
	// Under a guessing attack on the name, browsers it signed in from go
	// on as usual; the rest wait their turn and share a budget (limits.go).
	if a.pressured(in.Name) && !a.knownDevice(req, in.Name) {
		more, ok := a.unknownTry(w, in.Name)
		if !ok {
			tries.done(true)
			return
		}
		tries = append(tries, more...)
		if !a.nameGate.enter(ctx, loadKey(in.Name), gateWait) {
			tries.done(true)
			locked(w, gateWait)
			return
		}
		defer a.nameGate.leave(loadKey(in.Name))
		a.slowDown(ctx, in.Name)
	}
	u, err := a.store.Authenticate(ctx, in.Name, in.Password)
	// Only a wrong name or password counts; a busy server (auth.ErrBusy)
	// says nothing about the password.
	tries.done(!errors.Is(err, auth.ErrNotFound))
	if errors.Is(err, auth.ErrBusy) {
		busy(w)
		return
	}
	if errors.Is(err, auth.ErrNotFound) {
		a.nameFailed(ctx, in.Name, ip)
		log.Printf("login: failed for %q from %s", truncate(in.Name, 64), ip)
		a.audit_(ctx, nil, truncate(in.Name, 64), "login_failed", "", ip)
		// The same answer whether the name exists or not.
		writeError(w, http.StatusUnauthorized, "invalid")
		return
	}
	if err != nil {
		log.Printf("login: %v", err)
		writeError(w, http.StatusInternalServerError, "server")
		return
	}
	f, err := a.store.Factors(ctx, u)
	if err != nil {
		log.Printf("login: %v", err)
		writeError(w, http.StatusInternalServerError, "server")
		return
	}
	if f.Any() {
		// The password was right; the second factor turns the ticket into
		// a session (mfa.go).
		ticket, err := a.pending.put("", pendingTicket, "", &pending{user: u, remember: in.Remember})
		if err != nil {
			writeError(w, http.StatusTooManyRequests, "busy")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"next": "second_factor", "ticket": ticket, "methods": methods(f)})
		return
	}
	a.signIn(w, req, u, in.Remember, "password")
}

// setSessionCookie hands the browser its session token. The __Host- prefix
// makes browsers refuse it unless it is Secure, for this host only and for
// the whole site; HttpOnly keeps it from scripts; SameSite=Lax keeps it off
// requests other sites trigger, except plain links. Without "Remember me"
// it has no expiry, so the browser drops it when it closes.
func setSessionCookie(w http.ResponseWriter, token string, remember bool) {
	c := &http.Cookie{Name: sessionCookie, Value: token, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode}
	if remember {
		c.MaxAge = int(auth.SessionMax.Seconds())
	}
	http.SetCookie(w, c)
}

func clearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: "", Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: -1})
}

/* ---------- signed in ---------- */

type me struct {
	Name string `json:"name"`
	// FirstName is from the profile, for the dashboard's greeting ("" if not given).
	FirstName string `json:"first_name,omitempty"`
	// Sex and date of birth from the profile (the birthday greeting), and
	// the nutrients' daily reference values for them (stats, nutrients.go).
	Sex          string                     `json:"sex,omitempty"`
	BirthDate    string                     `json:"birth_date,omitempty"`
	NutrientRefs map[string]stats.Reference `json:"nutrient_refs,omitempty"`
	// Owner: the site's sleep data is this account's (the oldest admin):
	// Profile → Sleep is theirs.
	Owner  bool   `json:"owner,omitempty"`
	Role   string `json:"role"`
	Avatar string `json:"avatar"` // the picture's address, if there is one
	// Scopes are every scope the role gives (admin spelled out).
	Scopes       []string `json:"scopes"`
	Sync         bool     `json:"sync"` // may start a sync: the page shows the button
	SecondFactor bool     `json:"second_factor"`
	// An admin, a role that may sync or a user an admin asked, without a
	// second factor: the page asks to set one up.
	NeedsSecondFactor bool `json:"needs_second_factor"`
	// The first factor needs an enrolment link from an admin (stepup.go).
	NeedsEnrolLink bool `json:"needs_enrol_link,omitempty"`
	// Changes to how the account signs in the user hasn't dismissed yet.
	Notices []auth.Notice `json:"notices"`
	// How the user arranged the dashboard's cards (profile.go).
	Layout auth.Layout `json:"layout"`
	// The session is "Keep me signed in": only then may this device keep
	// the data for offline use (pentest F11).
	Remember bool `json:"remember"`
	// -demo: notes and lifts can be written without one (app.demo).
	Demo bool `json:"demo,omitempty"`
	// The version the server runs (1.2.3, main-<commit>, dev), for the
	// footer. Only to signed-in accounts: the sign-in page doesn't say it.
	Version string `json:"version"`
}

// writeMe answers who u is; session is the Key of the session asking ("" for
// a new one), remember whether it is "Keep me signed in".
func (a *app) writeMe(w http.ResponseWriter, ctx context.Context, u *auth.User, session string, remember bool) {
	f, err := a.store.Factors(ctx, u)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "server")
		return
	}
	prof, avatar, err := a.store.Profile(ctx, u)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "server")
		return
	}
	layout, err := a.store.Layout(ctx, u)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "server")
		return
	}
	notices, err := a.store.Notices(ctx, u, session)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "server")
		return
	}
	scopes := []string{}
	for _, sc := range auth.AllScopes {
		if u.Can(sc) {
			scopes = append(scopes, sc)
		}
	}
	owner, err := a.store.OwnerID(ctx)
	if err != nil {
		log.Printf("me: the owner: %v", err)
	}
	writeJSON(w, http.StatusOK, me{Name: u.Name, FirstName: prof.FirstName, Sex: prof.Sex, BirthDate: prof.BirthDate, Owner: owner == u.ID,
		NutrientRefs: stats.References(prof.Sex, prof.BirthDate, time.Now()), Role: string(u.Role), Avatar: avatar, Scopes: scopes,
		Sync: u.Can(auth.ScopeSync) && f.Any(), SecondFactor: f.Any(), NeedsSecondFactor: a.needsFactor(u) && !f.Any(), Demo: a.demo,
		NeedsEnrolLink: !a.demo && a.needsFactor(u) && !f.Any(), Notices: notices, Remember: remember, Layout: layout,
		Version: appVersion})
}

func (a *app) me(w http.ResponseWriter, req *http.Request, p *principal) {
	var session string
	var remember bool
	if p.session != nil {
		session, remember = p.session.Key, p.session.Remember
	}
	a.writeMe(w, req.Context(), p.user, session, remember)
}

func (a *app) logout(w http.ResponseWriter, req *http.Request, p *principal) {
	if err := a.store.DeleteSession(req.Context(), p.user, p.session.ID); err != nil && !errors.Is(err, auth.ErrNotFound) {
		log.Printf("logout: %v", err)
	}
	clearSessionCookie(w)
	clearSiteCache(w)
	a.audit_(req.Context(), p.user, "", "logout", "", clientIP(req))
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) logoutAll(w http.ResponseWriter, req *http.Request, p *principal) {
	if err := a.store.DeleteSessions(req.Context(), p.user); err != nil {
		log.Printf("logout: %v", err)
		writeError(w, http.StatusInternalServerError, "server")
		return
	}
	clearSessionCookie(w)
	clearSiteCache(w)
	a.audit_(req.Context(), p.user, "", "logout_all", "", clientIP(req))
	w.WriteHeader(http.StatusNoContent)
}

type sessionInfo struct {
	ID        int64     `json:"id"`
	Current   bool      `json:"current"`
	CreatedAt time.Time `json:"created_at"`
	LastSeen  time.Time `json:"last_seen"`
	Expires   time.Time `json:"expires"`
	IP        string    `json:"ip"`
	UserAgent string    `json:"user_agent"`
}

func (a *app) sessions(w http.ResponseWriter, req *http.Request, p *principal) {
	list, err := a.store.Sessions(req.Context(), p.user)
	if err != nil {
		log.Printf("sessions: %v", err)
		writeError(w, http.StatusInternalServerError, "server")
		return
	}
	out := []sessionInfo{}
	for _, s := range list {
		out = append(out, sessionInfo{s.ID, s.ID == p.session.ID, s.CreatedAt.UTC(), s.LastSeen.UTC(), s.Expires.UTC(), s.IP, s.UserAgent})
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *app) deleteSession(w http.ResponseWriter, req *http.Request, p *principal) {
	id, err := strconv.ParseInt(req.PathValue("id"), 10, 64)
	if err == nil {
		err = a.store.DeleteSession(req.Context(), p.user, id)
	}
	if err != nil {
		writeError(w, http.StatusNotFound, "not_found")
		return
	}
	a.audit_(req.Context(), p.user, "", "session_ended", strconv.FormatInt(id, 10), clientIP(req))
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) audit(w http.ResponseWriter, req *http.Request, _ *principal) {
	limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
	if limit <= 0 || limit > 1000 {
		limit = 200
	}
	which := req.URL.Query().Get("which")
	if which != auth.AuditFailures && which != auth.AuditSecurity {
		which = auth.AuditAll
	}
	list, err := a.store.AuditLog(req.Context(), limit, which)
	if err != nil {
		log.Printf("audit: %v", err)
		writeError(w, http.StatusInternalServerError, "server")
		return
	}
	if list == nil {
		list = []auth.AuditEntry{}
	}
	writeJSON(w, http.StatusOK, list)
}

/* ---------- data ---------- */

// stats answers with the data built for the principal's scopes. The page
// revalidates it on every load (ETag), and no shared cache may keep it.
func (a *app) stats(w http.ResponseWriter, req *http.Request, p *principal) {
	b, ok := a.build(w, req, p)
	if !ok {
		return
	}
	h := w.Header()
	h.Set("Cache-Control", "private, no-cache")
	h.Set("Content-Type", "application/json")
	h.Set("ETag", b.etag)
	http.ServeContent(w, req, "", time.Time{}, bytes.NewReader(b.stats))
}

// build returns the principal's stats, answering itself when that fails.
// (A user an admin asked to set up a second factor never gets here without
// one: guard, factorGate.)
func (a *app) build(w http.ResponseWriter, req *http.Request, p *principal) (*build, bool) {
	b, err := a.data.get(p.views(), p.session != nil && p.user.Can(auth.ScopeAdmin))
	if err != nil {
		log.Printf("stats: %v", err)
		writeError(w, http.StatusInternalServerError, "server")
		return nil, false
	}
	return b, true
}

// clearSiteCache tells the browser to drop what it cached of this site
// (pentest F23): the user's files must not outlive signing out. Only
// "cache": "storage" would also wipe the page's own settings (language,
// style) and the service worker; the page empties the service worker's
// caches itself (account.js, forgetData).
func clearSiteCache(w http.ResponseWriter) {
	w.Header().Set("Clear-Site-Data", `"cache"`)
}

// personal answers with one of the user's files: a year file, a route, a
// photo, a note image or a picture. "private" keeps it out of shared caches
// such as nginx's; "no-cache" makes the browser ask every time, so a copy
// in its cache is never shown to whoever uses it after the session ended
// (pentest F23). The ETag keeps asking cheap: an unchanged file is a 304.
func personal(w http.ResponseWriter, req *http.Request, contentType string, data []byte) {
	sum := sha256.Sum256(data)
	tag := `"` + hex.EncodeToString(sum[:12]) + `"`
	h := w.Header()
	h.Set("Cache-Control", "private, no-cache")
	h.Set("ETag", tag)
	if match := req.Header.Get("If-None-Match"); match != "" && strings.Contains(match, tag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	h.Set("Content-Type", contentType)
	w.Write(data)
}

// file serves a year file or a route of the principal's own stats; others'
// names (built for other scopes) are not found.
func (a *app) file(folder string) func(http.ResponseWriter, *http.Request, *principal) {
	return func(w http.ResponseWriter, req *http.Request, p *principal) {
		b, ok := a.build(w, req, p)
		if !ok {
			return
		}
		data, found := b.files[folder+"/"+req.PathValue("name")]
		if !found {
			http.NotFound(w, req)
			return
		}
		personal(w, req, "application/json", data)
	}
}

// photo serves a photo the principal's stats show, from its one copy in
// the data folder, stripped of its metadata (GPS position, camera, time).
func (a *app) photo(w http.ResponseWriter, req *http.Request, p *principal) {
	b, ok := a.build(w, req, p)
	if !ok {
		return
	}
	name := req.PathValue("name")
	if !b.photos[name] {
		http.NotFound(w, req)
		return
	}
	raw, err := os.ReadFile(filepath.Join(a.photoDir, filepath.Base(name)))
	if err != nil {
		http.NotFound(w, req)
		return
	}
	clean, err := imgmeta.Strip(raw)
	if err != nil {
		log.Printf("photo %s: not serving it: %v", name, err)
		http.NotFound(w, req)
		return
	}
	personal(w, req, mime.TypeByExtension(filepath.Ext(name)), clean)
}

/* ---------- sync ---------- */

func (a *app) status(w http.ResponseWriter, _ *http.Request, _ *principal) {
	writeJSON(w, http.StatusOK, a.runner.status())
}

func (a *app) sync(w http.ResponseWriter, req *http.Request, p *principal) {
	all := req.URL.Query().Get("all") == "1"
	code := http.StatusAccepted
	if !a.runner.start(context.WithoutCancel(req.Context()), all) {
		code = http.StatusConflict
	} else {
		detail := "recent days"
		if all {
			detail = "everything"
		}
		if p.token != nil {
			detail += ", token " + p.token.Name
		}
		a.audit_(req.Context(), p.user, "", "sync", detail, clientIP(req))
	}
	writeJSON(w, code, a.runner.status())
}

/* ---------- helpers ---------- */

// audit_ records an entry; a failure to write it is logged, not fatal.
func (a *app) audit_(ctx context.Context, u *auth.User, actor, action, detail, ip string) {
	if err := a.store.Audit(ctx, u, actor, action, detail, ip); err != nil {
		log.Printf("audit: %v", err)
	}
}

// readJSON decodes a small JSON body into v, answering itself when it can't.
func readJSON(w http.ResponseWriter, req *http.Request, v any) bool {
	return readJSONUpTo(w, req, v, 8<<10)
}

// readJSONUpTo is readJSON for a body of up to limit bytes.
func readJSONUpTo(w http.ResponseWriter, req *http.Request, v any, limit int64) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, req.Body, limit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var big *http.MaxBytesError
		if errors.As(err, &big) {
			writeError(w, http.StatusRequestEntityTooLarge, "too_long")
		} else {
			writeError(w, http.StatusBadRequest, "bad_request")
		}
		return false
	}
	return true
}

// busy answers 503 "busy": too many password checks or images at once
// (pentest re-test N1, N3). Nothing was counted against the caller.
func busy(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "2")
	writeError(w, http.StatusServiceUnavailable, "busy")
}

func writeError(w http.ResponseWriter, code int, reason string) {
	writeJSON(w, code, map[string]string{"error": reason})
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// clientIP is the address a request came from. Behind nginx the peer is
// nginx (through Docker), so then the address nginx reports counts; from
// a public peer that header could be made up and is ignored.
func clientIP(req *http.Request) string {
	if fromProxy(req) {
		if real := req.Header.Get("X-Real-IP"); real != "" {
			return real
		}
	}
	host, _, err := net.SplitHostPort(req.RemoteAddr)
	if err != nil {
		host = req.RemoteAddr
	}
	return host
}
