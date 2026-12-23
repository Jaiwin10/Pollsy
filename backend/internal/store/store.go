// Package store is the MongoDB data-access layer. MongoDB is the permanent
// source of truth for users, rooms, activities, votes and history.
package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/mongo/readconcern"
	"go.mongodb.org/mongo-driver/v2/mongo/readpref"
	"go.mongodb.org/mongo-driver/v2/mongo/writeconcern"
)

var ErrNotFound = errors.New("not found")

type Store struct {
	Client       *mongo.Client
	DB           *mongo.Database
	Users        *mongo.Collection
	Rooms        *mongo.Collection
	Activities   *mongo.Collection
	Participants *mongo.Collection
	Votes        *mongo.Collection
	Events       *mongo.Collection // tally outbox
	Questions    *mongo.Collection
	Upvotes      *mongo.Collection
	Pulse        *mongo.Collection
	Reports      *mongo.Collection // abuse reports
}

func Connect(ctx context.Context, uri, db string) (*Store, error) {
	opts := options.Client().ApplyURI(uri).
		SetAppName("pollsy").
		SetServerSelectionTimeout(8 * time.Second).
		SetMaxPoolSize(100).
		SetWriteConcern(writeconcern.Majority()).
		SetRetryWrites(true)
	c, err := mongo.Connect(opts)
	if err != nil {
		return nil, err
	}
	if err := c.Ping(ctx, readpref.Primary()); err != nil {
		return nil, fmt.Errorf("mongo ping: %w", err)
	}
	d := c.Database(db)
	s := &Store{
		Client: c, DB: d,
		Users: d.Collection("users"), Rooms: d.Collection("rooms"), Activities: d.Collection("activities"),
		Participants: d.Collection("participants"), Votes: d.Collection("votes"), Events: d.Collection("tally_events"),
		Questions: d.Collection("questions"), Upvotes: d.Collection("question_upvotes"), Pulse: d.Collection("pulse"),
		Reports: d.Collection("abuse_reports"),
	}
	return s, s.ensureIndexes(ctx)
}

func (s *Store) Close(ctx context.Context) error { return s.Client.Disconnect(ctx) }

func (s *Store) Ping(ctx context.Context) error { return s.Client.Ping(ctx, readpref.Primary()) }

func idx(keys bson.D, unique bool) mongo.IndexModel {
	o := options.Index()
	if unique {
		o.SetUnique(true)
	}
	return mongo.IndexModel{Keys: keys, Options: o}
}

func (s *Store) ensureIndexes(ctx context.Context) error {
	plan := map[*mongo.Collection][]mongo.IndexModel{
		s.Users: {
			idx(bson.D{{Key: "email", Value: 1}}, true),
			{Keys: bson.D{{Key: "guest", Value: 1}, {Key: "createdAt", Value: 1}},
				Options: options.Index().SetPartialFilterExpression(bson.M{"guest": true})},
		},
		s.Reports: {
			idx(bson.D{{Key: "roomId", Value: 1}, {Key: "participantId", Value: 1}}, true),
			idx(bson.D{{Key: "resolved", Value: 1}, {Key: "createdAt", Value: -1}}, false),
		},
		s.Rooms: {
			idx(bson.D{{Key: "code", Value: 1}}, true),
			idx(bson.D{{Key: "hostId", Value: 1}, {Key: "updatedAt", Value: -1}}, false),
		},
		s.Activities: {
			idx(bson.D{{Key: "roomId", Value: 1}, {Key: "order", Value: 1}}, false),
			idx(bson.D{{Key: "status", Value: 1}, {Key: "deadline", Value: 1}}, false),
		},
		s.Participants: {idx(bson.D{{Key: "roomId", Value: 1}, {Key: "joinedAt", Value: 1}}, false)},
		s.Votes: {
			// The duplicate-vote guarantee: one vote per participant per activity.
			idx(bson.D{{Key: "activityId", Value: 1}, {Key: "participantId", Value: 1}}, true),
			idx(bson.D{{Key: "roomId", Value: 1}, {Key: "createdAt", Value: 1}}, false),
		},
		s.Events: {
			{
				Keys:    bson.D{{Key: "pending", Value: 1}, {Key: "createdAt", Value: 1}},
				Options: options.Index().SetPartialFilterExpression(bson.M{"pending": true}),
			},
			idx(bson.D{{Key: "activityId", Value: 1}, {Key: "createdAt", Value: 1}}, false),
		},
		s.Questions: {idx(bson.D{{Key: "roomId", Value: 1}, {Key: "createdAt", Value: -1}}, false)},
		s.Upvotes:   {idx(bson.D{{Key: "questionId", Value: 1}, {Key: "participantId", Value: 1}}, true)},
		s.Pulse:     {idx(bson.D{{Key: "roomId", Value: 1}, {Key: "t", Value: 1}}, true)},
	}
	for coll, models := range plan {
		if _, err := coll.Indexes().CreateMany(ctx, models); err != nil {
			return fmt.Errorf("indexes on %s: %w", coll.Name(), err)
		}
	}
	return nil
}

// Tx runs fn inside a majority-committed transaction, retrying transient errors.
func (s *Store) Tx(ctx context.Context, fn func(ctx context.Context) error) error {
	sess, err := s.Client.StartSession()
	if err != nil {
		return err
	}
	defer sess.EndSession(ctx)
	_, err = sess.WithTransaction(ctx, func(ctx context.Context) (any, error) {
		return nil, fn(ctx)
	}, options.Transaction().SetWriteConcern(writeconcern.Majority()))
	return err
}

// SnapshotTx runs read-only fn against a single consistent snapshot.
func (s *Store) SnapshotTx(ctx context.Context, fn func(ctx context.Context) error) error {
	sess, err := s.Client.StartSession()
	if err != nil {
		return err
	}
	defer sess.EndSession(ctx)
	_, err = sess.WithTransaction(ctx, func(ctx context.Context) (any, error) {
		return nil, fn(ctx)
	}, options.Transaction().SetReadConcern(readconcern.Snapshot()))
	return err
}

func one[T any](ctx context.Context, c *mongo.Collection, filter any, opts ...options.Lister[options.FindOneOptions]) (*T, error) {
	var v T
	if err := c.FindOne(ctx, filter, opts...).Decode(&v); err != nil {
		if errors.Is(err, mongo.ErrNoDocuments) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &v, nil
}

func many[T any](ctx context.Context, c *mongo.Collection, filter any, opts ...options.Lister[options.FindOptions]) ([]T, error) {
	cur, err := c.Find(ctx, filter, opts...)
	if err != nil {
		return nil, err
	}
	out := []T{}
	if err := cur.All(ctx, &out); err != nil {
		return nil, err
	}
	return out, nil
}
