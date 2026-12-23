package service

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"net/mail"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"golang.org/x/crypto/bcrypt"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/store"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

const bcryptCost = 12

// dummyHash lets failed logins for unknown emails take the same time as for
// known ones, so response timing doesn't reveal which emails are registered.
var dummyHash, _ = bcrypt.GenerateFromPassword([]byte("pollsy-timing-equaliser"), bcryptCost)

type RegisterInput struct {
	Name     string `json:"name"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

func normEmail(e string) string { return strings.ToLower(strings.TrimSpace(e)) }

// Register creates an account. When guest is set (someone who tried Pollsy
// first), that guest record is upgraded in place and keeps its rooms.
func (s *Service) Register(ctx context.Context, in RegisterInput, guest ...*model.User) (*model.User, error) {
	in.Name = tally.CleanText(in.Name)
	in.Email = normEmail(in.Email)
	if l := utf8.RuneCountInString(in.Name); l < 1 || l > 60 {
		return nil, E(http.StatusBadRequest, "invalid_name", "Tell us your name (up to 60 characters).")
	}
	if a, err := mail.ParseAddress(in.Email); err != nil || a.Address != in.Email || len(in.Email) > 254 {
		return nil, E(http.StatusBadRequest, "invalid_email", "That email address doesn't look right.")
	}
	if l := utf8.RuneCountInString(in.Password); l < 8 || l > 72 {
		return nil, E(http.StatusBadRequest, "weak_password", "Use a password between 8 and 72 characters.")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcryptCost)
	if err != nil {
		return nil, err
	}
	if len(guest) > 0 && guest[0] != nil && guest[0].Guest {
		u, err := s.St.UpdateUser(ctx, bson.M{"_id": guest[0].ID, "guest": true}, bson.M{
			"$set":   bson.M{"email": in.Email, "name": in.Name, "passwordHash": string(hash)},
			"$unset": bson.M{"guest": ""}})
		if mongo.IsDuplicateKeyError(err) {
			return nil, E(http.StatusConflict, "email_taken", "An account with this email already exists. Try signing in.")
		}
		return u, err
	}
	u := &model.User{ID: bson.NewObjectID(), Email: in.Email, Name: in.Name, PasswordHash: string(hash), CreatedAt: time.Now().UTC()}
	if err := s.St.InsertUser(ctx, u); err != nil {
		if mongo.IsDuplicateKeyError(err) {
			return nil, E(http.StatusConflict, "email_taken", "An account with this email already exists. Try signing in.")
		}
		return nil, err
	}
	s.Log.Info("user registered", "user", u.ID.Hex())
	return u, nil
}

func (s *Service) Login(ctx context.Context, email, password string) (*model.User, error) {
	u, err := s.St.UserByEmail(ctx, normEmail(email))
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return nil, err
	}
	hash := dummyHash
	if u != nil {
		hash = []byte(u.PasswordHash)
	}
	if bcrypt.CompareHashAndPassword(hash, []byte(password)) != nil || u == nil {
		return nil, E(http.StatusUnauthorized, "bad_credentials", "Email or password is incorrect.")
	}
	return u, nil
}

// ---------------------------------------------------------------- tokens

type Claims struct {
	Kind string `json:"k"`           // "h" host session, "p" participant
	Room string `json:"r,omitempty"` // participant: room id
	Ver  int    `json:"v,omitempty"` // host: user's token version
	jwt.RegisteredClaims
}

func (s *Service) sign(c Claims) (string, error) {
	return jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString([]byte(s.Cfg.JWTSecret))
}

func (s *Service) parse(tok string) (*Claims, error) {
	c := &Claims{}
	_, err := jwt.ParseWithClaims(tok, c, func(t *jwt.Token) (any, error) {
		return []byte(s.Cfg.JWTSecret), nil
	}, jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer("pollsy"))
	if err != nil {
		return nil, err
	}
	return c, nil
}

func (s *Service) HostToken(u *model.User) (string, error) {
	now := time.Now()
	return s.sign(Claims{Kind: "h", Ver: u.TokenVersion, RegisteredClaims: jwt.RegisteredClaims{
		Subject: u.ID.Hex(), Issuer: "pollsy", IssuedAt: jwt.NewNumericDate(now),
		ExpiresAt: jwt.NewNumericDate(now.Add(s.SessionTTL(u))),
	}})
}

// SessionTTL: guests have no password to sign back in with, so their session
// lasts as long as their data does.
func (s *Service) SessionTTL(u *model.User) time.Duration {
	if u.Guest {
		return GuestLifetime
	}
	return s.Cfg.SessionTTL
}

// HostFromToken validates a session token and loads its user. Tokens issued
// before a password change (older version) or for deleted accounts are refused.
func (s *Service) HostFromToken(ctx context.Context, tok string) (*model.User, error) {
	return s.userFromToken(ctx, tok, "h")
}

func (s *Service) userFromToken(ctx context.Context, tok, kind string) (*model.User, error) {
	c, err := s.parse(tok)
	if err != nil || c.Kind != kind {
		return nil, ErrUnauthorized
	}
	id, err := bson.ObjectIDFromHex(c.Subject)
	if err != nil {
		return nil, ErrUnauthorized
	}
	u, err := s.St.UserByID(ctx, id)
	if err != nil {
		return nil, notFound(err, ErrUnauthorized)
	}
	if u.TokenVersion != c.Ver {
		return nil, ErrUnauthorized
	}
	u.Admin = s.isAdmin(u)
	return u, nil
}

func (s *Service) participantToken(p *model.Participant) (string, error) {
	now := time.Now()
	return s.sign(Claims{Kind: "p", Room: p.RoomID.Hex(), RegisteredClaims: jwt.RegisteredClaims{
		Subject: p.ID.Hex(), Issuer: "pollsy", IssuedAt: jwt.NewNumericDate(now),
		ExpiresAt: jwt.NewNumericDate(now.Add(30 * 24 * time.Hour)),
	}})
}

// ParticipantIdentity is who a participant token says they are.
type ParticipantIdentity struct {
	ID     bson.ObjectID
	RoomID bson.ObjectID
}

func (s *Service) ParseParticipant(tok string) (ParticipantIdentity, error) {
	c, err := s.parse(tok)
	if err != nil || c.Kind != "p" {
		return ParticipantIdentity{}, E(http.StatusUnauthorized, "not_joined", "Join the room first.")
	}
	pid, err1 := bson.ObjectIDFromHex(c.Subject)
	rid, err2 := bson.ObjectIDFromHex(c.Room)
	if err1 != nil || err2 != nil {
		return ParticipantIdentity{}, E(http.StatusUnauthorized, "not_joined", "Join the room first.")
	}
	return ParticipantIdentity{ID: pid, RoomID: rid}, nil
}

// CheckPresenterKey verifies a presenter-screen key in constant time.
func CheckPresenterKey(r *model.Room, key string) bool {
	return key != "" && subtle.ConstantTimeCompare([]byte(r.PresenterKey), []byte(key)) == 1
}
