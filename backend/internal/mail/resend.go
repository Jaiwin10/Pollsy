// Package mail sends transactional email through Resend (https://resend.com).
// It is optional: without an API key and sender address, password-reset email
// is off and the app says so instead of pretending to send.
package mail

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

type Resend struct {
	Key, From, Base string
	HTTP            *http.Client
}

func NewResend(key, from string) *Resend {
	return &Resend{Key: key, From: from, Base: "https://api.resend.com", HTTP: &http.Client{Timeout: 15 * time.Second}}
}

func (r *Resend) Enabled() bool { return r != nil && r.Key != "" && r.From != "" }

func (r *Resend) Send(ctx context.Context, to, subject, text, html string) error {
	b, _ := json.Marshal(map[string]any{"from": r.From, "to": []string{to}, "subject": subject, "text": text, "html": html})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.Base+"/emails", bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+r.Key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := r.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 300))
		return fmt.Errorf("resend status %d: %s", resp.StatusCode, msg)
	}
	return nil
}
