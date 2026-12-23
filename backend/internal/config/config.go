// Package config loads runtime configuration from environment variables.
package config

import (
	"errors"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Env            string // "development" | "production"
	Addr           string
	PublicURL      string   // canonical URL of the web app, used for share links
	AllowedOrigins []string // browser origins allowed for CORS and WebSocket upgrades
	StaticDir      string   // built frontend to serve (optional)

	MongoURI string
	MongoDB  string
	RedisURL string

	JWTSecret      string
	SessionTTL     time.Duration
	CookieSecure   bool
	TrustedProxies []string

	GeminiAPIKey string
	GeminiModel  string

	// Rate limits (requests per window).
	RLAPIPerMin  int
	RLAuthPerMin int
	RLJoinPerMin int
	RLVotePer10s int
	RLReactPer5s int
	RLAskPerMin  int

	RLQuickPerHour int // guest sessions and instant polls per IP

	DemoRoom bool

	// Public launch: transactional email (password resets) and site admins.
	ResendAPIKey string
	MailFrom     string
	AdminEmails  []string
}

func (c Config) IsProd() bool { return c.Env == "production" }

func Load() (Config, error) {
	c := Config{
		Env:  get("APP_ENV", "development"),
		Addr: get("ADDR", ":"+get("PORT", "8080")),
		// Render sets RENDER_EXTERNAL_URL automatically; PUBLIC_URL overrides it.
		PublicURL:      strings.TrimRight(get("PUBLIC_URL", get("RENDER_EXTERNAL_URL", "http://localhost:5173")), "/"),
		StaticDir:      get("STATIC_DIR", ""),
		MongoURI:       get("MONGO_URI", "mongodb://127.0.0.1:27017/?replicaSet=rs0"),
		MongoDB:        get("MONGO_DB", "pollsy"),
		RedisURL:       get("REDIS_URL", "redis://127.0.0.1:6379/0"),
		JWTSecret:      get("JWT_SECRET", ""),
		SessionTTL:     dur("SESSION_TTL", 7*24*time.Hour),
		GeminiAPIKey:   get("GEMINI_API_KEY", ""),
		GeminiModel:    get("GEMINI_MODEL", "gemini-3.8-flash"),
		RLAPIPerMin:    num("RL_API_PER_MIN", 6000),
		RLAuthPerMin:   num("RL_AUTH_PER_MIN", 20),
		RLJoinPerMin:   num("RL_JOIN_PER_MIN", 1500),
		RLVotePer10s:   num("RL_VOTE_PER_10S", 12),
		RLReactPer5s:   num("RL_REACT_PER_5S", 10),
		RLAskPerMin:    num("RL_ASK_PER_MIN", 4),
		RLQuickPerHour: num("RL_QUICK_PER_HOUR", 60),
		DemoRoom:       get("DEMO_ROOM", "true") == "true",
		ResendAPIKey:   get("RESEND_API_KEY", ""),
		MailFrom:       get("MAIL_FROM", ""),
	}
	for _, e := range strings.Split(get("ADMIN_EMAILS", ""), ",") {
		if e = strings.ToLower(strings.TrimSpace(e)); e != "" {
			c.AdminEmails = append(c.AdminEmails, e)
		}
	}
	c.CookieSecure = get("COOKIE_SECURE", strconv.FormatBool(c.IsProd())) == "true"
	origins := get("ALLOWED_ORIGINS", c.PublicURL)
	for _, o := range strings.Split(origins, ",") {
		if o = strings.TrimRight(strings.TrimSpace(o), "/"); o != "" {
			c.AllowedOrigins = append(c.AllowedOrigins, o)
		}
	}
	if tp := get("TRUSTED_PROXIES", ""); tp != "" {
		c.TrustedProxies = strings.Split(tp, ",")
	}
	if c.JWTSecret == "" {
		if c.IsProd() {
			return c, errors.New("JWT_SECRET is required in production")
		}
		c.JWTSecret = "dev-only-secret-change-me-dev-only-secret"
	}
	if len(c.JWTSecret) < 32 {
		return c, errors.New("JWT_SECRET must be at least 32 characters")
	}
	return c, nil
}

func get(k, def string) string {
	if v, ok := os.LookupEnv(k); ok && v != "" {
		return v
	}
	return def
}

func num(k string, def int) int {
	if v, err := strconv.Atoi(get(k, "")); err == nil && v > 0 {
		return v
	}
	return def
}

func dur(k string, def time.Duration) time.Duration {
	if v, err := time.ParseDuration(get(k, "")); err == nil && v > 0 {
		return v
	}
	return def
}
