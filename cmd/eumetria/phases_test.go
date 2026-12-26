package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"eumetria/internal/phases"
)

func TestPhasesFollowTheScopes(t *testing.T) {
	e := newTestEnv(t, true)
	athlete := e.lifter(t)
	anna := e.signIn(t, "anna", viewerPassword, false)

	res, body := e.do(t, athlete, "POST", "/api/phases", `{"kind":"cut","label":" Winter  cut","start":"2026-10-01"}`, sameSite)
	if res.StatusCode != 201 {
		t.Fatalf("new phase = %d %s", res.StatusCode, body)
	}
	var added phases.Phase
	json.Unmarshal([]byte(body), &added)
	if added.ID == 0 || added.Label != "Winter cut" || added.End != "" || added.CreatedBy != "athlete" {
		t.Errorf("phase = %+v", added)
	}
	path := fmt.Sprintf("/api/phases/%d", added.ID)
	if res, body := e.do(t, athlete, "PUT", path, `{"kind":"cut","label":"Winter cut","start":"2026-10-01","end":"2026-10-31"}`, sameSite); res.StatusCode != 200 {
		t.Errorf("change = %d %s", res.StatusCode, body)
	}

	// A viewer reads them and can't change them.
	res, body = e.do(t, anna, "GET", "/api/phases", "")
	var list []phases.Phase
	if json.Unmarshal([]byte(body), &list); res.StatusCode != 200 || len(list) != 1 || list[0].End != "2026-10-31" {
		t.Errorf("anna's phases = %d %s", res.StatusCode, body)
	}
	for _, c := range []struct {
		method, path, body string
		want               int
	}{
		{"POST", "/api/phases", `{"kind":"bulk","start":"2026-10-01"}`, 403},
		{"DELETE", path, "", 403},
	} {
		if res, body := e.do(t, anna, c.method, c.path, c.body, jsonBody...); res.StatusCode != c.want {
			t.Errorf("anna %s %s = %d %s, want %d", c.method, c.path, res.StatusCode, body, c.want)
		}
	}
	for _, c := range []struct {
		method, path, body string
		want               int
	}{
		{"POST", "/api/phases", `{"kind":"event","start":"2026-10-01"}`, 400},
		{"POST", "/api/phases", `{"kind":"cut","start":"2999-01-01"}`, 400},
		{"POST", "/api/phases", `{"kind":"cut","start":"2026-10-01","extra":1}`, 400},
		{"PUT", "/api/phases/999", `{"kind":"cut","start":"2026-10-01"}`, 404},
		{"DELETE", "/api/phases/abc", "", 404},
	} {
		if res, body := e.do(t, athlete, c.method, c.path, c.body, jsonBody...); res.StatusCode != c.want {
			t.Errorf("%s %s %s = %d %s, want %d", c.method, c.path, c.body, res.StatusCode, body, c.want)
		}
	}

	if res, _ := e.do(t, athlete, "DELETE", path, "", jsonBody...); res.StatusCode != 204 {
		t.Errorf("delete = %d", res.StatusCode)
	}
	if _, body := e.do(t, anna, "GET", "/api/phases", ""); body != "[]\n" && body != "[]" {
		t.Errorf("after delete = %q", body)
	}
	actions, _ := e.store.AuditLog(context.Background(), 50)
	seen := map[string]bool{}
	for _, a := range actions {
		seen[a.Action] = true
	}
	for _, want := range []string{"phase_added", "phase_changed", "phase_deleted"} {
		if !seen[want] {
			t.Errorf("no %s in the audit log", want)
		}
	}
}

// A maintain phase's weight range goes with the weight (view.nutrition):
// who sees only health data doesn't get it, and keeps it when changing the
// rest of the phase.
func TestPhaseRangeNeedsNutrition(t *testing.T) {
	e := newTestEnv(t, true)
	ctx := context.Background()
	athlete := e.lifter(t) // view.health and edit.lifts only
	anna := e.signIn(t, "anna", viewerPassword, false)
	store := &phases.Store{DB: e.store.DB, Now: e.store.Now}
	patrick, err := e.store.UserByName(ctx, "patrick")
	if err != nil {
		t.Fatal(err)
	}
	ph, err := store.Add(ctx, phases.Input{Kind: phases.Maintain, Start: "2026-10-01", TargetKg: 74, BandKg: 1.5}, patrick.ID)
	if err != nil || ph.TargetKg != 74 || ph.BandKg != 1.5 {
		t.Fatalf("add = %+v, %v", ph, err)
	}

	if _, body := e.do(t, anna, "GET", "/api/phases", ""); !strings.Contains(body, `"target_kg":74`) || !strings.Contains(body, `"band_kg":1.5`) {
		t.Errorf("anna's phases = %s", body)
	}
	if _, body := e.do(t, athlete, "GET", "/api/phases", ""); strings.Contains(body, "_kg") {
		t.Errorf("the range without view.nutrition: %s", body)
	}
	path := fmt.Sprintf("/api/phases/%d", ph.ID)
	res, body := e.do(t, athlete, "PUT", path, `{"kind":"maintain","start":"2026-10-01","note":"steady","target_kg":60}`, sameSite)
	if res.StatusCode != 200 || strings.Contains(body, "_kg") {
		t.Errorf("change = %d %s", res.StatusCode, body)
	}
	if got, err := store.Get(ctx, ph.ID); err != nil || got.Note != "steady" || got.TargetKg != 74 || got.BandKg != 1.5 {
		t.Errorf("after the change = %+v, %v", got, err)
	}
	if res, _ := e.do(t, athlete, "POST", "/api/phases", `{"kind":"maintain","start":"2026-10-01","band_kg":9}`, sameSite); res.StatusCode != 400 {
		t.Errorf("a band of 9 kg = %d, want 400", res.StatusCode)
	}
}
