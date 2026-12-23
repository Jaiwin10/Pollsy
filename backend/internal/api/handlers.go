package api

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/gin-gonic/gin"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/service"
)

// ---------------------------------------------------------------- auth

func (a *API) register(c *gin.Context) {
	var in service.RegisterInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	u, err := a.svc.Register(c.Request.Context(), in, a.sessionUser(c)) // a guest keeps their rooms
	if err != nil {
		fail(c, err)
		return
	}
	a.startSession(c, u, http.StatusCreated)
}

func (a *API) login(c *gin.Context) {
	var in struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	u, err := a.svc.Login(c.Request.Context(), in.Email, in.Password)
	if err != nil {
		fail(c, err)
		return
	}
	if err := a.svc.AdoptGuest(c.Request.Context(), a.sessionUser(c), u); err != nil {
		fail(c, err)
		return
	}
	a.startSession(c, u, http.StatusOK)
}

func (a *API) startSession(c *gin.Context, u *model.User, status int) {
	tok, err := a.svc.HostToken(u)
	if err != nil {
		fail(c, err)
		return
	}
	a.setCookie(c, tok, a.svc.SessionTTL(u))
	c.JSON(status, gin.H{"user": u})
}

func (a *API) logout(c *gin.Context) {
	a.clearCookie(c)
	c.Status(http.StatusNoContent)
}

func (a *API) me(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"user": user(c)})
}

// ---------------------------------------------------------------- rooms

func (a *API) overview(c *gin.Context) {
	ov, err := a.svc.Overview(c.Request.Context(), uid(c), c.Query("tz"))
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, ov)
}

func (a *API) listRooms(c *gin.Context) {
	status := c.Query("status")
	if status != "" && status != model.RoomDraft && status != model.RoomLive && status != model.RoomEnded {
		status = ""
	}
	rooms, err := a.svc.ListRooms(c.Request.Context(), uid(c), c.Query("q"), status)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"rooms": rooms})
}

func (a *API) createRoom(c *gin.Context) {
	var in service.RoomInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	r, err := a.svc.CreateRoom(c.Request.Context(), uid(c), in)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"room": a.svc.HostRoomView(c.Request.Context(), r)})
}

func (a *API) getRoom(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	r, err := a.svc.OwnedRoom(c.Request.Context(), uid(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"room": a.svc.HostRoomView(c.Request.Context(), r)})
}

func (a *API) updateRoom(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	var in service.RoomInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	r, err := a.svc.UpdateRoom(c.Request.Context(), uid(c), id, in)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"room": a.svc.HostRoomView(c.Request.Context(), r)})
}

func (a *API) deleteRoom(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	if err := a.svc.DeleteRoom(c.Request.Context(), uid(c), id); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (a *API) roomStatus(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	var in struct {
		Status string `json:"status"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	r, err := a.svc.SetRoomStatus(c.Request.Context(), uid(c), id, in.Status)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"room": a.svc.HostRoomView(c.Request.Context(), r)})
}

func (a *API) rotateKey(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	r, err := a.svc.RotatePresenterKey(c.Request.Context(), uid(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"room": a.svc.HostRoomView(c.Request.Context(), r)})
}

func (a *API) hostState(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	r, err := a.svc.OwnedRoom(c.Request.Context(), uid(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	snap, err := a.svc.Snapshot(c.Request.Context(), r, service.Viewer{Role: service.RoleHost})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, snap)
}

// ---------------------------------------------------------------- activities

func (a *API) listActivities(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	acts, err := a.svc.ListActivities(c.Request.Context(), uid(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"activities": acts})
}

func (a *API) createActivity(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	var in service.ActivityInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	act, err := a.svc.CreateActivity(c.Request.Context(), uid(c), id, in)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"activity": act})
}

func (a *API) reorder(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	var in struct {
		IDs []string `json:"ids"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	acts, err := a.svc.Reorder(c.Request.Context(), uid(c), id, in.IDs)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"activities": acts})
}

func (a *API) updateActivity(c *gin.Context) {
	id, ok := oid(c, "aid")
	if !ok {
		return
	}
	var in service.ActivityInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	act, err := a.svc.UpdateActivity(c.Request.Context(), uid(c), id, in)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"activity": act})
}

func (a *API) deleteActivity(c *gin.Context) {
	id, ok := oid(c, "aid")
	if !ok {
		return
	}
	if err := a.svc.DeleteActivity(c.Request.Context(), uid(c), id); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (a *API) duplicateActivity(c *gin.Context) {
	id, ok := oid(c, "aid")
	if !ok {
		return
	}
	act, err := a.svc.DuplicateActivity(c.Request.Context(), uid(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"activity": act})
}

func (a *API) control(c *gin.Context) {
	id, ok := oid(c, "aid")
	if !ok {
		return
	}
	var in struct {
		Action string `json:"action"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	act, err := a.svc.Control(c.Request.Context(), uid(c), id, in.Action)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"activity": act})
}

func (a *API) hideWord(c *gin.Context) {
	id, ok := oid(c, "aid")
	if !ok {
		return
	}
	var in struct {
		Word string `json:"word"`
		Hide bool   `json:"hide"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	act, err := a.svc.HideWord(c.Request.Context(), uid(c), id, in.Word, in.Hide)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"activity": act})
}

func (a *API) consistency(c *gin.Context) {
	id, ok := oid(c, "aid")
	if !ok {
		return
	}
	res, err := a.svc.CheckConsistency(c.Request.Context(), uid(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

// ---------------------------------------------------------------- analytics

func (a *API) report(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	rep, err := a.svc.Report(c.Request.Context(), uid(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, rep)
}

func (a *API) pulse(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	if _, err := a.svc.OwnedRoom(c.Request.Context(), uid(c), id); err != nil {
		fail(c, err)
		return
	}
	p, err := a.svc.Pulse(c.Request.Context(), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pulse": p, "bucketS": int(service.PulseBucketSize / time.Second)})
}

func (a *API) exportResults(c *gin.Context) { a.export(c, a.svc.WriteResultsCSV) }
func (a *API) exportAnswers(c *gin.Context) { a.export(c, a.svc.WriteVotesCSV) }

func (a *API) export(c *gin.Context, fn func(ctx context.Context, host, room bson.ObjectID, w io.Writer) (string, error)) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	var buf bytes.Buffer
	name, err := fn(c.Request.Context(), uid(c), id, &buf)
	if err != nil {
		fail(c, err)
		return
	}
	c.Header("Content-Disposition", `attachment; filename="`+name+`"`)
	c.Data(http.StatusOK, "text/csv; charset=utf-8", append([]byte("\xef\xbb\xbf"), buf.Bytes()...))
}

func (a *API) insights(c *gin.Context) {
	id, ok := oid(c, "id")
	if !ok {
		return
	}
	out, err := a.svc.RoomInsights(c.Request.Context(), uid(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (a *API) aiDraft(c *gin.Context) {
	var in service.DraftInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	out, err := a.svc.DraftActivities(c.Request.Context(), uid(c), in)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"suggestions": out})
}

func (a *API) aiImprove(c *gin.Context) {
	var in service.ActivityInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	out, err := a.svc.ImproveActivity(c.Request.Context(), uid(c), in)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (a *API) moderate(c *gin.Context) {
	id, ok := oid(c, "qid")
	if !ok {
		return
	}
	var in struct {
		Action string `json:"action"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	q, err := a.svc.ModerateQuestion(c.Request.Context(), uid(c), id, in.Action)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"question": q})
}

// ---------------------------------------------------------------- audience

// peek lets the join screen show the room's name before joining.
func (a *API) peek(c *gin.Context) {
	r, err := a.svc.RoomByCode(c.Request.Context(), c.Param("code"))
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"room": service.PublicRoom(r)})
}

func (a *API) join(c *gin.Context) {
	var in service.JoinInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	res, err := a.svc.Join(c.Request.Context(), c.Param("code"), in)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

// liveState returns the authoritative snapshot for a participant (Bearer
// token) or a presenter screen (?k=presenter key).
func (a *API) liveState(c *gin.Context) {
	ctx := c.Request.Context()
	r, err := a.svc.RoomByCode(ctx, c.Param("code"))
	if err != nil {
		fail(c, err)
		return
	}
	v := service.Viewer{Role: service.RoleParticipant}
	if k := c.Query("k"); k != "" {
		if !service.CheckPresenterKey(r, k) {
			fail(c, service.E(http.StatusForbidden, "bad_key", "This presenter link is no longer valid."))
			return
		}
		v.Role = service.RolePresenter
	} else if host, ok := a.optionalHost(c); ok && host == r.HostID && c.Query("role") == "presenter" {
		v.Role = service.RolePresenter
	} else {
		who, err := a.svc.ParseParticipant(strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer "))
		if err != nil || who.RoomID != r.ID {
			fail(c, service.E(http.StatusUnauthorized, "not_joined", "Join the room first."))
			return
		}
		v.Participant = &who
	}
	snap, err := a.svc.Snapshot(ctx, r, v)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, snap)
}

func (a *API) vote(c *gin.Context) {
	id, ok := oid(c, "aid")
	if !ok {
		return
	}
	who := participant(c)
	allowed, retry, err := a.svc.Lv.Allow(c.Request.Context(), "vote:"+who.ID.Hex(), a.cfg.RLVotePer10s, 10*time.Second)
	if err != nil {
		a.log.Warn("rate limiter unavailable (failing open)", "err", err)
	}
	if !allowed {
		c.Header("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
		c.JSON(http.StatusTooManyRequests, errBody("rate_limited", "You're answering very fast — give it a second."))
		return
	}
	var in service.VoteInput
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	res, err := a.svc.CastVote(c.Request.Context(), who, id, in)
	if err != nil {
		fail(c, err)
		return
	}
	status := http.StatusOK
	if res.Status == "accepted" {
		status = http.StatusCreated
	}
	c.JSON(status, res)
}

func (a *API) ask(c *gin.Context) {
	var in struct {
		Text string `json:"text"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	q, err := a.svc.Ask(c.Request.Context(), participant(c), in.Text)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"question": q})
}

func (a *API) upvote(c *gin.Context) {
	id, ok := oid(c, "qid")
	if !ok {
		return
	}
	q, err := a.svc.Upvote(c.Request.Context(), participant(c), id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"question": q})
}

func (a *API) react(c *gin.Context) {
	var in struct {
		E string `json:"e"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		badJSON(c, err)
		return
	}
	if err := a.svc.React(c.Request.Context(), participant(c), in.E); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
