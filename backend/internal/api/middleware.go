package api

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/service"
)

const (
	ctxUser        = "uid"
	ctxParticipant = "participant"
	ctxReqID       = "reqid"
	cookieName     = "pollsy_session"
)

// requestContext assigns a request ID, logs one structured line per request
// (never the query string, which may carry tokens) and recovers panics.
func (a *API) requestContext() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		rid := c.GetHeader("X-Request-ID")
		if len(rid) < 8 || len(rid) > 64 {
			rid = uuid.NewString()
		}
		c.Set(ctxReqID, rid)
		c.Header("X-Request-ID", rid)
		defer func() {
			if r := recover(); r != nil {
				a.log.Error("panic", "rid", rid, "path", c.FullPath(), "panic", fmt.Sprint(r))
				c.AbortWithStatusJSON(http.StatusInternalServerError, errBody("internal", "Something went wrong on our side."))
			}
			if strings.HasPrefix(c.Request.URL.Path, "/assets/") {
				return
			}
			lvl := slog.LevelInfo
			if c.Writer.Status() >= 500 {
				lvl = slog.LevelError
			} else if c.Writer.Status() >= 400 {
				lvl = slog.LevelWarn
			}
			a.log.Log(c.Request.Context(), lvl, "http",
				"rid", rid, "method", c.Request.Method, "route", c.FullPath(), "path", c.Request.URL.Path,
				"status", c.Writer.Status(), "ms", time.Since(start).Milliseconds(), "ip", a.clientIP(c))
		}()
		c.Next()
	}
}

// securityHeaders sets conservative browser security headers.
func (a *API) securityHeaders() gin.HandlerFunc {
	return func(c *gin.Context) {
		h := c.Writer.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		// Only the voting widget may be framed by other sites. It never sees the
		// host session (a SameSite=Lax cookie isn't sent to cross-site frames).
		ancestors := "'self'"
		if strings.HasPrefix(c.Request.URL.Path, "/embed/") {
			ancestors = "*"
		} else {
			h.Set("X-Frame-Options", "SAMEORIGIN")
		}
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if a.cfg.IsProd() {
			h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		if !strings.HasPrefix(c.Request.URL.Path, "/api/") && !strings.HasPrefix(c.Request.URL.Path, "/ws/") {
			h.Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "+
				"img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors "+ancestors+"; "+
				"base-uri 'self'; form-action 'self'")
		}
		c.Next()
	}
}

// cors allows the configured browser origins (used when the frontend is
// hosted on a different origin than the API, e.g. local Vite dev server).
func (a *API) cors() gin.HandlerFunc {
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin != "" && a.originAllowed(origin) {
			h := c.Writer.Header()
			h.Set("Access-Control-Allow-Origin", origin)
			h.Set("Access-Control-Allow-Credentials", "true")
			h.Set("Vary", "Origin")
			if c.Request.Method == http.MethodOptions {
				h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE")
				h.Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Request-ID")
				h.Set("Access-Control-Max-Age", "600")
				c.AbortWithStatus(http.StatusNoContent)
				return
			}
		}
		c.Next()
	}
}

func (a *API) originAllowed(origin string) bool {
	origin = strings.TrimRight(origin, "/")
	for _, o := range a.cfg.AllowedOrigins {
		if o == "*" || strings.EqualFold(o, origin) {
			return true
		}
	}
	return false
}

// originGuard blocks cross-site state-changing requests (CSRF defence in
// depth on top of SameSite=Lax cookies and JSON-only bodies).
func (a *API) originGuard() gin.HandlerFunc {
	return func(c *gin.Context) {
		switch c.Request.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			c.Next()
			return
		}
		if o := c.GetHeader("Origin"); o != "" && !a.originAllowed(o) && !sameHost(o, c.Request.Host) {
			c.AbortWithStatusJSON(http.StatusForbidden, errBody("bad_origin", "Request origin not allowed."))
			return
		}
		if c.Request.ContentLength > 0 && !strings.HasPrefix(c.ContentType(), "application/json") {
			c.AbortWithStatusJSON(http.StatusUnsupportedMediaType, errBody("json_only", "Send JSON, please."))
			return
		}
		c.Next()
	}
}

func sameHost(origin, host string) bool {
	o := strings.TrimPrefix(strings.TrimPrefix(origin, "https://"), "http://")
	return strings.EqualFold(o, host)
}

// bodyLimit caps request bodies.
func bodyLimit(n int64) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Body != nil {
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, n)
		}
		c.Next()
	}
}

// limit applies a Redis fixed-window rate limit keyed by name + client IP.
func (a *API) limit(name string, n int, window time.Duration) gin.HandlerFunc {
	return func(c *gin.Context) {
		ok, retry, err := a.svc.Lv.Allow(c.Request.Context(), name+":"+a.clientIP(c), n, window)
		if err != nil {
			a.log.Warn("rate limiter unavailable (failing open)", "err", err)
		}
		if !ok {
			c.Header("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
			c.AbortWithStatusJSON(http.StatusTooManyRequests, errBody("rate_limited", "Too many requests — please slow down a little."))
			return
		}
		c.Next()
	}
}

// clientIP: behind Render/most PaaS proxies the right-most X-Forwarded-For
// entry is the address the platform saw, and can't be forged by the client.
func (a *API) clientIP(c *gin.Context) string {
	if a.cfg.IsProd() {
		if xff := c.GetHeader("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			if ip := strings.TrimSpace(parts[len(parts)-1]); net.ParseIP(ip) != nil {
				return ip
			}
		}
	}
	host, _, err := net.SplitHostPort(c.Request.RemoteAddr)
	if err != nil {
		return c.Request.RemoteAddr
	}
	return host
}

// requireHost authenticates the host session cookie.
func (a *API) requireHost() gin.HandlerFunc {
	return func(c *gin.Context) {
		tok, err := c.Cookie(cookieName)
		if err != nil || tok == "" {
			fail(c, service.ErrUnauthorized)
			c.Abort()
			return
		}
		u, err := a.svc.HostFromToken(c.Request.Context(), tok)
		if err != nil {
			if errors.Is(err, service.ErrUnauthorized) { // keep the session through a database blip
				a.clearCookie(c)
			}
			fail(c, err)
			c.Abort()
			return
		}
		c.Set(ctxUser, u)
		c.Next()
	}
}

func (a *API) optionalHost(c *gin.Context) (bson.ObjectID, bool) {
	if u := a.sessionUser(c); u != nil {
		return u.ID, true
	}
	return bson.NilObjectID, false
}

// sessionUser returns the signed-in user (or guest) if there is one.
func (a *API) sessionUser(c *gin.Context) *model.User {
	tok, err := c.Cookie(cookieName)
	if err != nil || tok == "" {
		return nil
	}
	u, err := a.svc.HostFromToken(c.Request.Context(), tok)
	if err != nil {
		return nil
	}
	return u
}

// requireAdmin answers 404 to everyone else, so the area isn't advertised.
func (a *API) requireAdmin() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !user(c).Admin {
			c.AbortWithStatusJSON(http.StatusNotFound, errBody("not_found", "Not found."))
			return
		}
		c.Next()
	}
}

// requireParticipant authenticates a participant bearer token.
func (a *API) requireParticipant() gin.HandlerFunc {
	return func(c *gin.Context) {
		tok := strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")
		who, err := a.svc.ParseParticipant(tok)
		if err != nil {
			fail(c, err)
			c.Abort()
			return
		}
		c.Set(ctxParticipant, who)
		c.Next()
	}
}

func user(c *gin.Context) *model.User { return c.MustGet(ctxUser).(*model.User) }

func uid(c *gin.Context) bson.ObjectID { return user(c).ID }

func participant(c *gin.Context) service.ParticipantIdentity {
	return c.MustGet(ctxParticipant).(service.ParticipantIdentity)
}

func (a *API) setCookie(c *gin.Context, tok string, ttl time.Duration) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name: cookieName, Value: tok, Path: "/", HttpOnly: true, Secure: a.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode, MaxAge: int(ttl.Seconds()),
	})
}

func (a *API) clearCookie(c *gin.Context) {
	http.SetCookie(c.Writer, &http.Cookie{Name: cookieName, Value: "", Path: "/", HttpOnly: true,
		Secure: a.cfg.CookieSecure, SameSite: http.SameSiteLaxMode, MaxAge: -1})
}

// ---------------------------------------------------------------- errors

func errBody(code, msg string) gin.H { return gin.H{"error": gin.H{"code": code, "message": msg}} }

// fail writes a consistent JSON error. Business errors keep their status and
// message; anything else is logged and reported as a generic 500.
func fail(c *gin.Context, err error) {
	var se *service.Error
	if errors.As(err, &se) {
		c.JSON(se.Status, errBody(se.Code, se.Msg))
		return
	}
	var mbe *http.MaxBytesError
	if errors.As(err, &mbe) {
		c.JSON(http.StatusRequestEntityTooLarge, errBody("too_large", "That request is too large."))
		return
	}
	rid, _ := c.Get(ctxReqID)
	slog.Default().Error("request failed", "rid", rid, "route", c.FullPath(), "err", err)
	c.JSON(http.StatusInternalServerError, errBody("internal", "Something went wrong on our side. Please try again."))
}

func badJSON(c *gin.Context, err error) {
	var mbe *http.MaxBytesError
	if errors.As(err, &mbe) {
		c.JSON(http.StatusRequestEntityTooLarge, errBody("too_large", "That request is too large."))
		return
	}
	c.JSON(http.StatusBadRequest, errBody("bad_json", "The request body isn't valid JSON for this endpoint."))
}

func oid(c *gin.Context, name string) (bson.ObjectID, bool) {
	id, err := bson.ObjectIDFromHex(c.Param(name))
	if err != nil {
		c.JSON(http.StatusNotFound, errBody("not_found", "Not found."))
		return bson.NilObjectID, false
	}
	return id, true
}
