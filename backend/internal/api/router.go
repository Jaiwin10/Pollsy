// Package api exposes Pollsy over REST and WebSockets using Gin.
package api

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"github.com/gorilla/websocket"

	"github.com/Jaiwin10/pollsy/backend/internal/config"
	"github.com/Jaiwin10/pollsy/backend/internal/service"
	"github.com/Jaiwin10/pollsy/backend/internal/ws"
)

type API struct {
	cfg     config.Config
	svc     *service.Service
	hub     *ws.Hub
	log     *slog.Logger
	up      websocket.Upgrader
	started time.Time
}

func New(cfg config.Config, svc *service.Service, hub *ws.Hub, log *slog.Logger) *API {
	a := &API{cfg: cfg, svc: svc, hub: hub, log: log, started: time.Now()}
	a.up = websocket.Upgrader{
		ReadBufferSize: 1024, WriteBufferSize: 4096,
		// Only our own web app may open sockets (blocks cross-site WebSocket hijacking).
		CheckOrigin: func(r *http.Request) bool {
			o := r.Header.Get("Origin")
			return o == "" || a.originAllowed(o) || sameHost(o, r.Host)
		},
	}
	return a
}

func (a *API) Router() *gin.Engine {
	if a.cfg.IsProd() {
		gin.SetMode(gin.ReleaseMode)
	}
	binding.EnableDecoderDisallowUnknownFields = true
	r := gin.New()
	_ = r.SetTrustedProxies(nil) // client IP is derived explicitly in clientIP()
	r.Use(a.requestContext(), a.securityHeaders(), a.cors())

	api := r.Group("/api", bodyLimit(64<<10), a.originGuard(), a.limit("api", a.cfg.RLAPIPerMin, time.Minute))
	{
		api.GET("/health", a.health)
		api.GET("/ready", a.ready)
		api.GET("/meta", a.meta)
		api.GET("/stats", a.stats)

		auth := api.Group("/auth", a.limit("auth", a.cfg.RLAuthPerMin, time.Minute))
		auth.POST("/register", a.register)
		auth.POST("/login", a.login)
		auth.POST("/forgot", a.forgot)
		auth.POST("/reset", a.reset)
		api.POST("/auth/logout", a.logout)

		// Try it without signing up.
		quick := a.limit("quick", a.cfg.RLQuickPerHour, time.Hour)
		api.POST("/auth/guest", quick, a.guest)
		api.POST("/quick", quick, a.quickPoll)
		api.GET("/results/:code", a.publicReport)
		api.GET("/daily", a.daily)
		api.GET("/auth/me", a.requireHost(), a.me)

		// Audience side: no account needed, identity is a signed per-room token.
		api.GET("/join/:code", a.peek)
		api.POST("/join/:code", a.limit("join", a.cfg.RLJoinPerMin, time.Minute), a.join)
		api.GET("/live/:code/state", a.liveState)
		p := api.Group("/live", a.requireParticipant())
		p.POST("/activities/:aid/votes", a.vote)
		p.POST("/questions", a.ask)
		p.POST("/questions/:qid/upvote", a.upvote)
		p.POST("/react", a.react)
		p.POST("/report", a.reportRoom)

		h := api.Group("", a.requireHost())
		h.PATCH("/account", a.rename)
		h.POST("/account/password", a.limit("auth", a.cfg.RLAuthPerMin, time.Minute), a.changePassword)
		h.POST("/account/delete", a.limit("auth", a.cfg.RLAuthPerMin, time.Minute), a.deleteAccount)
		h.GET("/admin", a.requireAdmin(), a.admin)
		h.POST("/admin/rooms/:id", a.requireAdmin(), a.adminRoom)
		h.GET("/overview", a.overview)
		h.GET("/rooms", a.listRooms)
		h.POST("/rooms", a.createRoom)
		h.GET("/rooms/:id", a.getRoom)
		h.PATCH("/rooms/:id", a.updateRoom)
		h.DELETE("/rooms/:id", a.deleteRoom)
		h.POST("/rooms/:id/status", a.roomStatus)
		h.POST("/rooms/:id/duplicate", a.duplicateRoom)
		h.POST("/rooms/:id/presenter-key", a.rotateKey)
		h.GET("/rooms/:id/state", a.hostState)
		h.GET("/rooms/:id/activities", a.listActivities)
		h.POST("/rooms/:id/activities", a.createActivity)
		h.PUT("/rooms/:id/activities/order", a.reorder)
		h.GET("/rooms/:id/report", a.report)
		h.GET("/rooms/:id/pulse", a.pulse)
		h.GET("/rooms/:id/export/results.csv", a.exportResults)
		h.GET("/rooms/:id/export/answers.csv", a.exportAnswers)
		h.POST("/rooms/:id/insights", a.insights)
		h.PATCH("/activities/:aid", a.updateActivity)
		h.DELETE("/activities/:aid", a.deleteActivity)
		h.POST("/activities/:aid/duplicate", a.duplicateActivity)
		h.POST("/activities/:aid/control", a.control)
		h.POST("/activities/:aid/words", a.hideWord)
		h.GET("/activities/:aid/consistency", a.consistency)
		h.POST("/questions/:qid/moderate", a.moderate)
		h.POST("/ai/draft", a.aiDraft)
		h.POST("/ai/improve", a.aiImprove)
	}
	r.GET("/ws/:code", a.socket)
	r.GET("/robots.txt", a.robots)
	r.GET("/sitemap.xml", a.sitemap)
	a.static(r)
	return r
}

// static serves the built React app (single origin in production), with an
// SPA fallback to index.html and long-lived caching for hashed assets.
func (a *API) static(r *gin.Engine) {
	dir := a.cfg.StaticDir
	if dir == "" {
		r.NoRoute(func(c *gin.Context) { c.JSON(http.StatusNotFound, errBody("not_found", "Not found.")) })
		return
	}
	index, err := os.ReadFile(filepath.Join(dir, "index.html"))
	if err != nil {
		a.log.Warn("static dir has no index.html; serving API only", "dir", dir)
		return
	}
	fs := http.Dir(dir)
	fileServer := http.FileServer(fs)
	r.NoRoute(func(c *gin.Context) {
		p := c.Request.URL.Path
		if strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/ws/") {
			c.JSON(http.StatusNotFound, errBody("not_found", "Not found."))
			return
		}
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			c.Status(http.StatusMethodNotAllowed)
			return
		}
		clean := filepath.Clean("/" + p)
		if f, err := fs.Open(clean); err == nil {
			st, _ := f.Stat()
			f.Close()
			if st != nil && !st.IsDir() {
				if strings.HasPrefix(clean, "/assets/") || strings.HasPrefix(clean, "/fonts/") {
					c.Header("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					c.Header("Cache-Control", "public, max-age=3600")
				}
				fileServer.ServeHTTP(c.Writer, c.Request)
				return
			}
		}
		if filepath.Ext(clean) != "" { // a missing file, not an app route
			c.Status(http.StatusNotFound)
			return
		}
		page := index
		if !a.cfg.IsProd() { // pick up rebuilt frontends without a restart
			if b, err := os.ReadFile(filepath.Join(dir, "index.html")); err == nil {
				page = b
			}
		}
		c.Header("Cache-Control", "no-cache")
		c.Data(http.StatusOK, "text/html; charset=utf-8", a.withPreview(c, page))
	})
}

// ---------------------------------------------------------------- health

func (a *API) health(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"status": "ok", "uptimeS": int(time.Since(a.started).Seconds())})
}

func (a *API) ready(c *gin.Context) {
	ctx := c.Request.Context()
	checks := gin.H{"mongo": "ok", "redis": "ok"}
	status := http.StatusOK
	if err := a.svc.St.Ping(ctx); err != nil {
		checks["mongo"], status = err.Error(), http.StatusServiceUnavailable
	}
	if err := a.svc.Lv.Ping(ctx); err != nil {
		checks["redis"] = err.Error()
		// Redis down = degraded, not dead: votes still persist and reconcile later.
		if status == http.StatusOK {
			checks["mode"] = "degraded"
		}
	}
	pending, _ := a.svc.St.CountPendingEvents(ctx)
	checks["pendingTallyEvents"] = pending
	c.JSON(status, checks)
}

func (a *API) meta(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"ai": a.svc.AIEnabled(), "reactions": service.Reactions, "demoCode": demoCode(a.cfg.DemoRoom),
		"publicUrl": a.cfg.PublicURL, "mail": a.svc.MailEnabled(),
	})
}

func demoCode(on bool) string {
	if on {
		return service.DemoCode
	}
	return ""
}

func (a *API) stats(c *gin.Context) {
	s := &a.svc.Stats
	c.JSON(http.StatusOK, gin.H{
		"votesAccepted": s.VotesAccepted.Load(), "votesDuplicate": s.VotesDuplicate.Load(),
		"votesRejected": s.VotesRejected.Load(), "eventsApplied": s.EventsApplied.Load(),
		"eventsDeferred": s.EventsDeferred.Load(), "rebuilds": s.Rebuilds.Load(),
		"reconciledLater": s.ReconciledLater.Load(),
		"wsClients":       a.hub.Clients.Load(), "wsDelivered": a.hub.Delivered.Load(), "wsDropped": a.hub.Dropped.Load(),
	})
}

// ---------------------------------------------------------------- websocket

// socket upgrades /ws/:code. Roles:
//
//	participant  ?token=<participant token>
//	presenter    ?k=<presenter key>           (read-only big screen)
//	host         session cookie               (control centre)
func (a *API) socket(c *gin.Context) {
	ctx := c.Request.Context()
	room, err := a.svc.RoomByCode(ctx, c.Param("code"))
	if err != nil {
		fail(c, err)
		return
	}
	role := c.Query("role")
	var who *service.ParticipantIdentity
	switch role {
	case service.RoleParticipant:
		id, err := a.svc.ParseParticipant(c.Query("token"))
		if err != nil || id.RoomID != room.ID {
			fail(c, service.E(http.StatusUnauthorized, "not_joined", "Join the room first."))
			return
		}
		who = &id
	case service.RolePresenter:
		if !service.CheckPresenterKey(room, c.Query("k")) {
			if u, ok := a.optionalHost(c); !ok || u != room.HostID {
				fail(c, service.E(http.StatusForbidden, "bad_key", "This presenter link is no longer valid."))
				return
			}
		}
	case service.RoleHost:
		u, ok := a.optionalHost(c)
		if !ok || u != room.HostID {
			fail(c, service.ErrForbidden)
			return
		}
	default:
		c.JSON(http.StatusBadRequest, errBody("bad_role", "Unknown role."))
		return
	}
	conn, err := a.up.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		return // Upgrade already wrote the HTTP error
	}
	hello := func() ([]byte, error) {
		snap, err := a.svc.Snapshot(ctx, room, service.Viewer{Role: role, Participant: who})
		if err != nil {
			return nil, err
		}
		d, _ := json.Marshal(snap)
		var b bytes.Buffer
		b.WriteString(`{"t":"hello","room":"` + room.ID.Hex() + `","seq":0,"d":`)
		b.Write(d)
		b.WriteString("}")
		return b.Bytes(), nil
	}
	a.hub.Serve(conn, room.ID.Hex(), role, who, hello)
}
