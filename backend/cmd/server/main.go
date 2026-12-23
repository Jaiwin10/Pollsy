// Command server runs the Pollsy API, WebSocket hub and background workers.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Jaiwin10/pollsy/backend/internal/ai"
	"github.com/Jaiwin10/pollsy/backend/internal/api"
	"github.com/Jaiwin10/pollsy/backend/internal/config"
	"github.com/Jaiwin10/pollsy/backend/internal/live"
	"github.com/Jaiwin10/pollsy/backend/internal/mail"
	"github.com/Jaiwin10/pollsy/backend/internal/service"
	"github.com/Jaiwin10/pollsy/backend/internal/store"
	"github.com/Jaiwin10/pollsy/backend/internal/ws"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(log)
	if err := run(log); err != nil {
		log.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	boot, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	st, err := store.Connect(boot, cfg.MongoURI, cfg.MongoDB)
	if err != nil {
		return err
	}
	defer st.Close(context.Background())
	lv, err := live.Connect(boot, cfg.RedisURL)
	if err != nil {
		// Start anyway: votes keep persisting and reconcile once Redis is back.
		log.Warn("redis unavailable at startup; running degraded", "err", err)
	}

	svc := service.New(cfg, st, lv, log)
	svc.AI = ai.NewGemini(cfg.GeminiAPIKey, cfg.GeminiModel)
	svc.Mail = mail.NewResend(cfg.ResendAPIKey, cfg.MailFrom)
	if err := svc.EnsureDemoRoom(boot); err != nil {
		log.Warn("demo room not ready", "err", err)
	}
	hub := ws.NewHub(svc)
	go hub.Run(ctx)
	go svc.Run(ctx)

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           api.New(cfg, svc, hub, log).Router(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 16,
	}
	go func() {
		log.Info("pollsy listening", "addr", cfg.Addr, "env", cfg.Env, "ai", svc.AIEnabled())
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("http server", "err", err)
			stop()
		}
	}()
	<-ctx.Done()
	log.Info("shutting down")
	shut, c2 := context.WithTimeout(context.Background(), 15*time.Second)
	defer c2()
	return srv.Shutdown(shut)
}
