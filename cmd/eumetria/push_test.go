package main

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakePushService stands in for fcm.googleapis.com: it counts what
// arrives, per path, and answers status.
type fakePushService struct {
	mu     sync.Mutex
	got    map[string]int
	status int
}

func (f *fakePushService) count(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.got[path]
}

func (f *fakePushService) answer(status int) {
	f.mu.Lock()
	f.status = status
	f.mu.Unlock()
}

func withPushService(t *testing.T) *fakePushService {
	f := &fakePushService{got: map[string]int{}, status: http.StatusCreated}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if strings.HasPrefix(r.Header.Get("Authorization"), "vapid t=") && r.Header.Get("Content-Encoding") == "aes128gcm" {
			f.got[r.URL.Path]++
		}
		w.WriteHeader(f.status)
	}))
	t.Cleanup(srv.Close)
	old := pushClient
	pushClient = &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
		},
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
	}}
	t.Cleanup(func() { pushClient = old })
	return f
}

// subscription is what a browser's PushManager.subscribe gives.
func subscription(t *testing.T, path string) string {
	k, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	secret := make([]byte, 16)
	rand.Read(secret)
	enc := base64.RawURLEncoding
	// As the browser's PushSubscription.toJSON() has it, expirationTime too.
	return fmt.Sprintf(`{"endpoint":"https://fcm.googleapis.com%s","expirationTime":null,"keys":{"p256dh":"%s","auth":"%s"}}`, path, enc.EncodeToString(k.PublicKey().Bytes()), enc.EncodeToString(secret))
}

type pushList struct {
	On      bool   `json:"on"`
	Key     string `json:"key"`
	Devices []struct {
		ID   int64 `json:"id"`
		This bool  `json:"this"`
	} `json:"devices"`
}

func TestPush(t *testing.T) {
	e := newTestEnv(t, true)
	f := withPushService(t)
	anna := e.signIn(t, "anna", viewerPassword, false)
	coach := e.signIn(t, "coach", coachPassword, false)

	var l pushList
	res, body := e.do(t, anna, "GET", "/api/push", "")
	json.Unmarshal([]byte(body), &l)
	if res.StatusCode != 200 || !l.On || len(l.Key) != 87 || len(l.Devices) != 0 {
		t.Fatalf("GET = %d %s", res.StatusCode, body)
	}
	// The key stays.
	if _, again := e.do(t, coach, "GET", "/api/push", ""); !strings.Contains(again, l.Key) {
		t.Error("the key changed")
	}

	for _, bad := range []string{
		strings.Replace(subscription(t, "/x"), "fcm.googleapis.com", "169.254.169.254", 1),
		strings.Replace(subscription(t, "/x"), "https://", "http://", 1),
		`{"endpoint":"https://fcm.googleapis.com/x","keys":{"p256dh":"AAAA","auth":"AAAA"}}`,
	} {
		if res, body := e.do(t, anna, "POST", "/api/push", bad, sameSite); res.StatusCode != 400 || !strings.Contains(body, "bad_subscription") {
			t.Errorf("%s = %d %s", bad, res.StatusCode, body)
		}
	}
	res, body = e.do(t, anna, "POST", "/api/push", subscription(t, "/anna"), sameSite)
	l = pushList{}
	json.Unmarshal([]byte(body), &l)
	if res.StatusCode != 200 || len(l.Devices) != 1 || !l.Devices[0].This {
		t.Fatalf("subscribe = %d %s", res.StatusCode, body)
	}
	annaDevice := l.Devices[0].ID
	// The same session subscribing anew replaces its subscription.
	e.do(t, anna, "POST", "/api/push", subscription(t, "/anna2"), sameSite)
	_, body = e.do(t, anna, "GET", "/api/push", "")
	l = pushList{}
	json.Unmarshal([]byte(body), &l)
	if len(l.Devices) != 1 {
		t.Fatalf("after subscribing again: %s", body)
	}
	annaDevice = l.Devices[0].ID
	// Nobody else sees or removes it.
	if _, body := e.do(t, coach, "GET", "/api/push", ""); strings.Contains(body, `"this"`) {
		t.Errorf("the coach sees anna's devices: %s", body)
	}
	if res, _ := e.do(t, coach, "DELETE", fmt.Sprintf("/api/push/%d", annaDevice), "", sameSite, header("Content-Type", "application/json")); res.StatusCode != 404 {
		t.Errorf("the coach removing anna's device = %d", res.StatusCode)
	}

	// A security alert reaches it, without any mail set up.
	e.do(t, anna, "POST", "/api/tokens", `{"name":"grafana","scopes":["read"]}`, sameSite)
	for i := 0; i < 100 && f.count("/anna2") == 0; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	if f.count("/anna2") != 1 || f.count("/anna") != 0 {
		t.Fatalf("alert pushes: %v", f.got)
	}
	// The test reaches it too, and says so.
	if res, body := e.do(t, anna, "POST", "/api/push/test", "{}", sameSite); res.StatusCode != 200 || body != `{"sent":1}`+"\n" {
		t.Errorf("test = %d %q", res.StatusCode, body)
	}
	// A subscription the push service has forgotten goes.
	f.answer(http.StatusGone)
	if _, body := e.do(t, anna, "POST", "/api/push/test", "{}", sameSite); body != `{"sent":0}`+"\n" {
		t.Errorf("test to a gone device = %q", body)
	}
	if _, body := e.do(t, anna, "GET", "/api/push", ""); !strings.Contains(body, `"devices":[]`) {
		t.Errorf("the gone device stayed: %s", body)
	}
	f.answer(http.StatusCreated)

	// Removing one.
	e.do(t, anna, "POST", "/api/push", subscription(t, "/anna3"), sameSite)
	_, body = e.do(t, anna, "GET", "/api/push", "")
	l = pushList{}
	json.Unmarshal([]byte(body), &l)
	if res, _ := e.do(t, anna, "DELETE", fmt.Sprintf("/api/push/%d", l.Devices[0].ID), "", sameSite, header("Content-Type", "application/json")); res.StatusCode != 200 {
		t.Errorf("remove = %d", res.StatusCode)
	}

	// Signing out ends the session's notifications with it.
	e.do(t, coach, "POST", "/api/push", subscription(t, "/coach"), sameSite)
	if res, _ := e.do(t, coach, "POST", "/api/logout", "{}", sameSite); res.StatusCode != 200 && res.StatusCode != 204 {
		t.Fatalf("logout = %d", res.StatusCode)
	}
	var n int
	e.store.DB.QueryRow("SELECT count(*) FROM push_subscriptions").Scan(&n)
	if n != 0 {
		t.Errorf("%d subscriptions after signing out", n)
	}

	// Not from a page elsewhere, and not with an API token.
	if res, _ := e.do(t, anna, "POST", "/api/push", subscription(t, "/x"), header("Sec-Fetch-Site", "cross-site"), header("Content-Type", "application/json")); res.StatusCode != 403 {
		t.Errorf("cross-site subscribe = %d", res.StatusCode)
	}
	tok, _ := e.store.CreateAPIToken(context.Background(), mustUser(t, e, "anna"), "x", []string{"read"}, time.Time{})
	if res, _ := e.do(t, e.client(), "GET", "/api/push", "", bearer(tok)); res.StatusCode != 403 {
		t.Errorf("a token = %d, want 403", res.StatusCode)
	}
}

func TestPushLimit(t *testing.T) {
	e := newTestEnv(t, true)
	f := withPushService(t)
	anna := e.signIn(t, "anna", viewerPassword, false)
	e.do(t, anna, "POST", "/api/push", subscription(t, "/a"), sameSite)
	for range pushPerUser {
		e.do(t, anna, "POST", "/api/push/test", "{}", sameSite)
	}
	if res, _ := e.do(t, anna, "POST", "/api/push/test", "{}", sameSite); res.StatusCode != 429 {
		t.Errorf("over the limit = %d", res.StatusCode)
	}
	if f.count("/a") != pushPerUser {
		t.Errorf("%d pushes, want %d", f.count("/a"), pushPerUser)
	}
}
