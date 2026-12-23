package api

import (
	"bytes"
	"context"
	"html"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/Jaiwin10/pollsy/backend/internal/service"
)

// ---------------------------------------------------------------- guests and instant polls

func (a *API) guest(c *gin.Context) {
	if u := a.sessionUser(c); u != nil {
		c.JSON(http.StatusOK, gin.H{"user": u})
		return
	}
	u, err := a.svc.NewGuest(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	a.startSession(c, u, http.StatusCreated)
}

func (a *API) quickPoll(c *gin.Context) {
	var in service.QuickInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	ctx := c.Request.Context()
	u, isNew := a.sessionUser(c), false
	if u == nil {
		var err error
		if u, err = a.svc.NewGuest(ctx); err != nil {
			fail(c, err)
			return
		}
		isNew = true
	}
	r, err := a.svc.QuickPoll(ctx, u.ID, in)
	if err != nil {
		if isNew {
			_ = a.svc.St.DeleteUser(ctx, u.ID)
		}
		fail(c, err)
		return
	}
	if isNew {
		tok, err := a.svc.HostToken(u)
		if err != nil {
			fail(c, err)
			return
		}
		a.setCookie(c, tok, a.svc.SessionTTL(u))
	}
	c.JSON(http.StatusCreated, gin.H{"user": u, "room": a.svc.HostRoomView(ctx, r)})
}

func (a *API) publicReport(c *gin.Context) {
	rep, err := a.svc.PublicReport(c.Request.Context(), c.Param("code"))
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, rep)
}

func (a *API) duplicateRoom(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	r, err := a.svc.DuplicateRoom(c.Request.Context(), uid(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"room": a.svc.HostRoomView(c.Request.Context(), r)})
}

// ---------------------------------------------------------------- account

func (a *API) forgot(c *gin.Context) {
	var in struct {
		Email string `json:"email"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	if err := a.svc.ForgotPassword(c.Request.Context(), in.Email); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (a *API) reset(c *gin.Context) {
	var in struct {
		Token    string `json:"token"`
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	u, err := a.svc.ResetPassword(c.Request.Context(), in.Token, in.Password)
	if err != nil {
		fail(c, err)
		return
	}
	a.startSession(c, u, http.StatusOK)
}

func (a *API) rename(c *gin.Context) {
	var in struct {
		Name string `json:"name"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	u, err := a.svc.Rename(c.Request.Context(), user(c), in.Name)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"user": u})
}

func (a *API) changePassword(c *gin.Context) {
	var in struct {
		Current string `json:"current"`
		Next    string `json:"next"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	u, err := a.svc.ChangePassword(c.Request.Context(), user(c), in.Current, in.Next)
	if err != nil {
		fail(c, err)
		return
	}
	a.startSession(c, u, http.StatusOK) // this device stays signed in; the others don't
}

func (a *API) deleteAccount(c *gin.Context) {
	var in struct {
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	if err := a.svc.DeleteAccount(c.Request.Context(), user(c), in.Password); err != nil {
		fail(c, err)
		return
	}
	a.clearCookie(c)
	c.Status(http.StatusNoContent)
}

// ---------------------------------------------------------------- moderation

func (a *API) reportRoom(c *gin.Context) {
	var in struct {
		Reason string `json:"reason"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	if err := a.svc.ReportRoom(c.Request.Context(), participant(c), in.Reason); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (a *API) admin(c *gin.Context) {
	o, err := a.svc.Admin(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, o)
}

func (a *API) adminRoom(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	var in struct {
		Blocked bool `json:"blocked"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	if err := a.svc.BlockRoom(c.Request.Context(), id, in.Blocked); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// ---------------------------------------------------------------- search engines and link previews

var publicPages = []string{"/", "/templates", "/join", "/signup", "/privacy", "/terms"}

func (a *API) robots(c *gin.Context) {
	c.String(http.StatusOK, "User-agent: *\nDisallow: /api/\nDisallow: /app\nSitemap: %s/sitemap.xml\n", a.cfg.PublicURL)
}

func (a *API) sitemap(c *gin.Context) {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`)
	for _, p := range publicPages {
		b.WriteString("<url><loc>" + html.EscapeString(a.cfg.PublicURL+p) + "</loc></url>")
	}
	b.WriteString("</urlset>")
	c.Data(http.StatusOK, "application/xml; charset=utf-8", []byte(b.String()))
}

// Markers in index.html that withPreview fills in.
const (
	defaultTitle = "Pollsy: live polls and quizzes for any room"
	originMarker = "https://pollsy.invalid"
)

// withPreview makes shared links unfurl properly in chat apps, which read the
// HTML without running the app: absolute URLs, plus the room's own title.
func (a *API) withPreview(c *gin.Context, page []byte) []byte {
	page = bytes.ReplaceAll(page, []byte(originMarker), []byte(html.EscapeString(a.cfg.PublicURL)))
	parts := strings.Split(strings.Trim(c.Request.URL.Path, "/"), "/")
	switch parts[0] {
	case "j", "results", "present", "embed", "app", "reset":
		// Not robots.txt: that would also stop chat apps from reading the preview.
		c.Header("X-Robots-Tag", "noindex")
	}
	if len(parts) != 2 || (parts[0] != "j" && parts[0] != "results") {
		return page
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
	defer cancel()
	r, err := a.svc.RoomByCode(ctx, parts[1])
	if err != nil {
		return page
	}
	title := "Join “" + r.Title + "” on Pollsy"
	switch {
	case parts[0] == "results":
		if !r.Settings.PublicResults {
			return page
		}
		title = "Results: " + r.Title
	case r.Quick:
		title = r.Title
	}
	return bytes.ReplaceAll(page, []byte(defaultTitle), []byte(html.EscapeString(title)))
}

func (a *API) daily(c *gin.Context) {
	last, err := a.svc.LastDaily(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"yesterday": last})
}
