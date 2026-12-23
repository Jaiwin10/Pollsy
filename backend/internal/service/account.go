package service

import (
	"context"
	"fmt"
	"html"
	"net/http"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"golang.org/x/crypto/bcrypt"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

// Mailer sends transactional email (implemented by mail.Resend, faked in tests).
type Mailer interface {
	Enabled() bool
	Send(ctx context.Context, to, subject, text, html string) error
}

func (s *Service) MailEnabled() bool { return s.Mail != nil && s.Mail.Enabled() }

// isAdmin: admins are named by email in ADMIN_EMAILS. Emails aren't verified,
// so the operator must create that account before listing it.
func (s *Service) isAdmin(u *model.User) bool {
	return !u.Guest && slices.Contains(s.Cfg.AdminEmails, u.Email)
}

// ---------------------------------------------------------------- guests

// GuestLifetime is how long a guest's session and unclaimed data are kept.
const GuestLifetime = 30 * 24 * time.Hour

// NewGuest creates a host who hasn't signed up (yet).
func (s *Service) NewGuest(ctx context.Context) (*model.User, error) {
	id := bson.NewObjectID()
	u := &model.User{ID: id, Name: "Guest", Email: id.Hex() + "@guest.invalid", Guest: true, CreatedAt: time.Now().UTC()}
	return u, s.St.InsertUser(ctx, u)
}

// AdoptGuest moves a guest's rooms into an existing account at sign-in.
func (s *Service) AdoptGuest(ctx context.Context, guest, into *model.User) error {
	if guest == nil || !guest.Guest || guest.ID == into.ID {
		return nil
	}
	if err := s.St.TransferRooms(ctx, guest.ID, into.ID); err != nil {
		return err
	}
	return s.St.DeleteUser(ctx, guest.ID)
}

// purgeGuests removes guests who never signed up, and their rooms, once their
// session has expired and nobody can manage them any more.
func (s *Service) purgeGuests(ctx context.Context) {
	guests, err := s.St.ExpiredGuests(ctx, time.Now().Add(-GuestLifetime), 50)
	if err != nil {
		s.Log.Warn("guest purge query failed", "err", err)
		return
	}
	for _, g := range guests {
		if err := s.deleteUserData(ctx, g.ID); err != nil {
			s.Log.Warn("guest purge failed", "user", g.ID.Hex(), "err", err)
			return
		}
	}
	if len(guests) > 0 {
		s.Log.Info("expired guests removed", "count", len(guests))
	}
}

func (s *Service) deleteUserData(ctx context.Context, id bson.ObjectID) error {
	rooms, err := s.St.RoomIDsByHost(ctx, id)
	if err != nil {
		return err
	}
	for _, rid := range rooms {
		if err := s.St.DeleteRoom(ctx, rid); err != nil {
			return err
		}
		_ = s.Lv.Publish(ctx, rid.Hex(), "room.deleted", bson.M{})
	}
	return s.St.DeleteUser(ctx, id)
}

// ---------------------------------------------------------------- account

var errGuestAccount = E(http.StatusBadRequest, "guest", "Create an account first.")

func (s *Service) Rename(ctx context.Context, u *model.User, name string) (*model.User, error) {
	if u.Guest {
		return nil, errGuestAccount
	}
	name = tally.CleanText(name)
	if l := utf8.RuneCountInString(name); l < 1 || l > 60 {
		return nil, E(http.StatusBadRequest, "invalid_name", "Tell us your name (up to 60 characters).")
	}
	out, err := s.St.UpdateUser(ctx, bson.M{"_id": u.ID}, bson.M{"$set": bson.M{"name": name}})
	if err == nil {
		out.Admin = s.isAdmin(out)
	}
	return out, err
}

func checkPassword(u *model.User, password string) error {
	if bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(password)) != nil {
		return E(http.StatusForbidden, "bad_password", "That isn't your current password.")
	}
	return nil
}

func (s *Service) ChangePassword(ctx context.Context, u *model.User, current, next string) (*model.User, error) {
	if u.Guest {
		return nil, errGuestAccount
	}
	if err := checkPassword(u, current); err != nil {
		return nil, err
	}
	return s.setPassword(ctx, u, next)
}

// setPassword stores a new password and signs out every other session. The
// version in the filter makes a reset link single-use, even if raced.
func (s *Service) setPassword(ctx context.Context, u *model.User, next string) (*model.User, error) {
	if l := utf8.RuneCountInString(next); l < 8 || len(next) > 72 {
		return nil, E(http.StatusBadRequest, "weak_password", "Use a password between 8 and 72 characters.")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(next), bcryptCost)
	if err != nil {
		return nil, err
	}
	filter := bson.M{"_id": u.ID, "tokenVersion": u.TokenVersion}
	if u.TokenVersion == 0 {
		filter["tokenVersion"] = bson.M{"$in": bson.A{0, nil}}
	}
	out, err := s.St.UpdateUser(ctx, filter, bson.M{"$set": bson.M{"passwordHash": string(hash)}, "$inc": bson.M{"tokenVersion": 1}})
	if err != nil {
		return nil, notFound(err, errResetUsed)
	}
	out.Admin = s.isAdmin(out)
	return out, nil
}

// DeleteAccount removes the user and everything they host.
func (s *Service) DeleteAccount(ctx context.Context, u *model.User, password string) error {
	if !u.Guest {
		if err := checkPassword(u, password); err != nil {
			return err
		}
	}
	return s.deleteUserData(ctx, u.ID)
}

// ---------------------------------------------------------------- password reset

const resetTTL = 30 * time.Minute

var errResetUsed = E(http.StatusBadRequest, "bad_reset", "This reset link has expired or was already used. Ask for a new one.")

// ForgotPassword emails a reset link. It reports success whether or not the
// address has an account, so it can't be used to find out who has one.
func (s *Service) ForgotPassword(ctx context.Context, email string) error {
	if !s.MailEnabled() {
		return E(http.StatusServiceUnavailable, "mail_off", "Password reset by email isn't set up on this site yet.")
	}
	email = normEmail(email)
	ok, _, err := s.Lv.Allow(ctx, "forgot:"+email, 3, time.Hour)
	if err != nil {
		s.Log.Warn("rate limiter unavailable", "err", err)
	}
	if !ok {
		return nil
	}
	u, err := s.St.UserByEmail(ctx, email)
	if err != nil || u.Guest {
		return nil
	}
	tok, err := s.sign(Claims{Kind: "reset", Ver: u.TokenVersion, RegisteredClaims: jwt.RegisteredClaims{
		Subject: u.ID.Hex(), Issuer: "pollsy", ExpiresAt: jwt.NewNumericDate(time.Now().Add(resetTTL))}})
	if err != nil {
		return err
	}
	// The token goes in the fragment, which browsers never send to a server or in a Referer.
	link := s.Cfg.PublicURL + "/reset#" + tok
	text := fmt.Sprintf("Hi %s,\n\nUse this link to choose a new Pollsy password. It works once, for 30 minutes:\n\n%s\n\nIf you didn't ask for this, you can ignore this email.\n", u.Name, link)
	body := fmt.Sprintf(`<div style="font:16px/1.5 system-ui,sans-serif;color:#10131f;max-width:480px"><p>Hi %s,</p><p>Use this button to choose a new Pollsy password. It works once, for 30 minutes.</p><p><a href="%s" style="display:inline-block;background:#10131f;color:#fff;padding:12px 24px;border-radius:12px;text-decoration:none;font-weight:600">Choose a new password</a></p><p style="color:#5b6072">If you didn't ask for this, you can ignore this email.</p></div>`,
		html.EscapeString(u.Name), html.EscapeString(link))
	// Sent in the background so timing doesn't reveal whether the account exists.
	go func() {
		c, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := s.Mail.Send(c, u.Email, "Reset your Pollsy password", text, body); err != nil {
			s.Log.Error("reset email failed", "user", u.ID.Hex(), "err", err)
		}
	}()
	return nil
}

func (s *Service) ResetPassword(ctx context.Context, token, next string) (*model.User, error) {
	u, err := s.userFromToken(ctx, token, "reset")
	if err != nil {
		return nil, errResetUsed
	}
	return s.setPassword(ctx, u, next)
}

// ---------------------------------------------------------------- moderation

func (s *Service) ReportRoom(ctx context.Context, who ParticipantIdentity, reason string) error {
	reason = tally.CleanText(reason)
	if l := utf8.RuneCountInString(reason); l < 3 || l > 500 {
		return E(http.StatusBadRequest, "invalid_reason", "Tell us what's wrong in 3–500 characters.")
	}
	err := s.St.InsertReport(ctx, &model.AbuseReport{ID: bson.NewObjectID(), RoomID: who.RoomID, ParticipantID: who.ID,
		Reason: reason, CreatedAt: time.Now().UTC()})
	if mongo.IsDuplicateKeyError(err) {
		return nil // one report per person per room is enough
	}
	if err == nil {
		s.Log.Warn("room reported", "room", who.RoomID.Hex())
	}
	return err
}

type ReportedRoom struct {
	RoomID  string    `json:"roomId"`
	Title   string    `json:"title"`
	Code    string    `json:"code"`
	Blocked bool      `json:"blocked"`
	Joined  int64     `json:"joined"`
	Reasons []string  `json:"reasons"`
	Latest  time.Time `json:"latest"`
}

type AdminOverview struct {
	Users        int64          `json:"users"`
	Guests       int64          `json:"guests"`
	Rooms        int64          `json:"rooms"`
	Participants int64          `json:"participants"`
	Votes        int64          `json:"votes"`
	Rooms24h     int64          `json:"rooms24h"`
	Votes24h     int64          `json:"votes24h"`
	Reported     []ReportedRoom `json:"reported"`
}

func (s *Service) Admin(ctx context.Context) (*AdminOverview, error) {
	o := &AdminOverview{Reported: []ReportedRoom{}}
	day := time.Now().UTC().Add(-24 * time.Hour)
	for _, q := range []struct {
		dst *int64
		c   *mongo.Collection
		f   bson.M
	}{
		{&o.Users, s.St.Users, bson.M{"guest": bson.M{"$ne": true}}}, {&o.Guests, s.St.Users, bson.M{"guest": true}},
		{&o.Rooms, s.St.Rooms, bson.M{}}, {&o.Participants, s.St.Participants, bson.M{}}, {&o.Votes, s.St.Votes, bson.M{}},
		{&o.Rooms24h, s.St.Rooms, bson.M{"createdAt": bson.M{"$gte": day}}}, {&o.Votes24h, s.St.Votes, bson.M{"createdAt": bson.M{"$gte": day}}},
	} {
		n, err := q.c.CountDocuments(ctx, q.f)
		if err != nil {
			return nil, err
		}
		*q.dst = n
	}
	reports, err := s.St.OpenReports(ctx)
	if err != nil {
		return nil, err
	}
	at := map[bson.ObjectID]int{}
	for _, rp := range reports {
		i, seen := at[rp.RoomID]
		if !seen {
			r, err := s.St.RoomByID(ctx, rp.RoomID)
			if err != nil {
				continue
			}
			i = len(o.Reported)
			at[rp.RoomID] = i
			o.Reported = append(o.Reported, ReportedRoom{RoomID: r.ID.Hex(), Title: r.Title, Code: r.Code, Blocked: r.Blocked,
				Joined: r.Stats.Participants, Latest: rp.CreatedAt})
		}
		if len(o.Reported[i].Reasons) < 20 {
			o.Reported[i].Reasons = append(o.Reported[i].Reasons, rp.Reason)
		}
	}
	return o, nil
}

// BlockRoom takes a room down (or restores it) and settles its reports.
func (s *Service) BlockRoom(ctx context.Context, roomID bson.ObjectID, block bool) error {
	r, err := s.St.RoomByID(ctx, roomID)
	if err != nil {
		return notFound(err, ErrRoomNotFound)
	}
	set := bson.M{"blocked": block}
	if block {
		if r.ActiveActivityID != nil {
			if a, err := s.St.ActivityByID(ctx, *r.ActiveActivityID); err == nil && (a.Status == model.ActLive || a.Status == model.ActPaused) {
				if _, err := s.closeActivity(ctx, a); err != nil {
					return err
				}
			}
		}
		set["status"], set["endedAt"] = model.RoomEnded, time.Now().UTC()
	}
	if _, err := s.St.UpdateRoom(ctx, roomID, set); err != nil {
		return err
	}
	if block {
		_ = s.Lv.Publish(ctx, roomID.Hex(), "room.deleted", bson.M{})
	}
	s.Log.Warn("room moderation", "room", roomID.Hex(), "blocked", block)
	return s.St.ResolveReports(ctx, roomID)
}
