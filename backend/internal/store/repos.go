package store

import (
	"context"
	"regexp"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
)

// ---------------------------------------------------------------- users

func (s *Store) InsertUser(ctx context.Context, u *model.User) error {
	_, err := s.Users.InsertOne(ctx, u)
	return err
}

func (s *Store) UserByEmail(ctx context.Context, email string) (*model.User, error) {
	return one[model.User](ctx, s.Users, bson.M{"email": email})
}

func (s *Store) UserByID(ctx context.Context, id bson.ObjectID) (*model.User, error) {
	return one[model.User](ctx, s.Users, bson.M{"_id": id})
}

// UpdateUser applies update to one user and returns the new record.
func (s *Store) UpdateUser(ctx context.Context, filter, update bson.M) (*model.User, error) {
	var u model.User
	err := s.Users.FindOneAndUpdate(ctx, filter, update, options.FindOneAndUpdate().SetReturnDocument(options.After)).Decode(&u)
	if err == mongo.ErrNoDocuments {
		return nil, ErrNotFound
	}
	return &u, err
}

func (s *Store) DeleteUser(ctx context.Context, id bson.ObjectID) error {
	_, err := s.Users.DeleteOne(ctx, bson.M{"_id": id})
	return err
}

// TransferRooms moves everything one host owns to another.
func (s *Store) TransferRooms(ctx context.Context, from, to bson.ObjectID) error {
	return s.Tx(ctx, func(ctx context.Context) error {
		if _, err := s.Rooms.UpdateMany(ctx, bson.M{"hostId": from}, bson.M{"$set": bson.M{"hostId": to}}); err != nil {
			return err
		}
		_, err := s.Activities.UpdateMany(ctx, bson.M{"hostId": from}, bson.M{"$set": bson.M{"hostId": to}})
		return err
	})
}

// RoomIDsByHost returns every room a host owns, without a page limit.
func (s *Store) RoomIDsByHost(ctx context.Context, host bson.ObjectID) ([]bson.ObjectID, error) {
	rooms, err := many[model.Room](ctx, s.Rooms, bson.M{"hostId": host}, options.Find().SetProjection(bson.M{"_id": 1}))
	ids := make([]bson.ObjectID, 0, len(rooms))
	for _, r := range rooms {
		ids = append(ids, r.ID)
	}
	return ids, err
}

func (s *Store) CountRooms(ctx context.Context, host bson.ObjectID) (int64, error) {
	return s.Rooms.CountDocuments(ctx, bson.M{"hostId": host})
}

// ExpiredGuests returns guest hosts created before t who never signed up.
func (s *Store) ExpiredGuests(ctx context.Context, t time.Time, limit int64) ([]model.User, error) {
	return many[model.User](ctx, s.Users, bson.M{"guest": true, "createdAt": bson.M{"$lt": t}}, options.Find().SetLimit(limit))
}

// ---------------------------------------------------------------- abuse reports

func (s *Store) InsertReport(ctx context.Context, r *model.AbuseReport) error {
	_, err := s.Reports.InsertOne(ctx, r)
	return err
}

func (s *Store) OpenReports(ctx context.Context) ([]model.AbuseReport, error) {
	return many[model.AbuseReport](ctx, s.Reports, bson.M{"resolved": false},
		options.Find().SetSort(bson.D{{Key: "createdAt", Value: -1}}).SetLimit(300))
}

func (s *Store) ResolveReports(ctx context.Context, room bson.ObjectID) error {
	_, err := s.Reports.UpdateMany(ctx, bson.M{"roomId": room}, bson.M{"$set": bson.M{"resolved": true}})
	return err
}

// ---------------------------------------------------------------- rooms

func (s *Store) InsertRoom(ctx context.Context, r *model.Room) error {
	_, err := s.Rooms.InsertOne(ctx, r)
	return err
}

func (s *Store) RoomByID(ctx context.Context, id bson.ObjectID) (*model.Room, error) {
	return one[model.Room](ctx, s.Rooms, bson.M{"_id": id})
}

func (s *Store) RoomByCode(ctx context.Context, code string) (*model.Room, error) {
	return one[model.Room](ctx, s.Rooms, bson.M{"code": code})
}

type RoomFilter struct {
	HostID bson.ObjectID
	Query  string
	Status string
	Limit  int64
}

func (s *Store) ListRooms(ctx context.Context, f RoomFilter) ([]model.Room, error) {
	q := bson.M{"hostId": f.HostID}
	if f.Status != "" {
		q["status"] = f.Status
	}
	if f.Query != "" {
		q["$or"] = bson.A{
			bson.M{"title": bson.M{"$regex": regexp.QuoteMeta(f.Query), "$options": "i"}},
			bson.M{"code": bson.M{"$regex": "^" + regexp.QuoteMeta(f.Query), "$options": "i"}},
		}
	}
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 100
	}
	return many[model.Room](ctx, s.Rooms, q, options.Find().SetSort(bson.D{{Key: "updatedAt", Value: -1}}).SetLimit(f.Limit))
}

func (s *Store) UpdateRoom(ctx context.Context, id bson.ObjectID, set bson.M) (*model.Room, error) {
	set["updatedAt"] = time.Now().UTC()
	var r model.Room
	err := s.Rooms.FindOneAndUpdate(ctx, bson.M{"_id": id}, bson.M{"$set": set},
		options.FindOneAndUpdate().SetReturnDocument(options.After)).Decode(&r)
	if err == mongo.ErrNoDocuments {
		return nil, ErrNotFound
	}
	return &r, err
}

// UpdateRoomWhere performs a conditional update (compare-and-set on filter).
func (s *Store) UpdateRoomWhere(ctx context.Context, filter bson.M, update bson.M) (*model.Room, error) {
	var r model.Room
	err := s.Rooms.FindOneAndUpdate(ctx, filter, update,
		options.FindOneAndUpdate().SetReturnDocument(options.After)).Decode(&r)
	if err == mongo.ErrNoDocuments {
		return nil, ErrNotFound
	}
	return &r, err
}

func (s *Store) IncRoomStats(ctx context.Context, id bson.ObjectID, inc bson.M) error {
	_, err := s.Rooms.UpdateOne(ctx, bson.M{"_id": id}, bson.M{"$inc": inc})
	return err
}

func (s *Store) MaxPeakOnline(ctx context.Context, id bson.ObjectID, online int64) error {
	_, err := s.Rooms.UpdateOne(ctx, bson.M{"_id": id}, bson.M{"$max": bson.M{"stats.peakOnline": online}})
	return err
}

// DeleteRoom removes a room and everything that belongs to it.
func (s *Store) DeleteRoom(ctx context.Context, id bson.ObjectID) error {
	return s.Tx(ctx, func(ctx context.Context) error {
		qs, err := many[model.Question](ctx, s.Questions, bson.M{"roomId": id}, options.Find().SetProjection(bson.M{"_id": 1}))
		if err != nil {
			return err
		}
		qids := bson.A{}
		for _, q := range qs {
			qids = append(qids, q.ID)
		}
		for _, step := range []struct {
			c *mongo.Collection
			f bson.M
		}{
			{s.Upvotes, bson.M{"questionId": bson.M{"$in": qids}}},
			{s.Questions, bson.M{"roomId": id}},
			{s.Votes, bson.M{"roomId": id}},
			{s.Events, bson.M{"roomId": id}},
			{s.Activities, bson.M{"roomId": id}},
			{s.Participants, bson.M{"roomId": id}},
			{s.Pulse, bson.M{"roomId": id}},
			{s.Reports, bson.M{"roomId": id}},
			{s.Rooms, bson.M{"_id": id}},
		} {
			if _, err := step.c.DeleteMany(ctx, step.f); err != nil {
				return err
			}
		}
		return nil
	})
}

// ---------------------------------------------------------------- activities

func (s *Store) InsertActivity(ctx context.Context, a *model.Activity) error {
	_, err := s.Activities.InsertOne(ctx, a)
	return err
}

func (s *Store) ActivityByID(ctx context.Context, id bson.ObjectID) (*model.Activity, error) {
	return one[model.Activity](ctx, s.Activities, bson.M{"_id": id})
}

func (s *Store) ActivitiesByRoom(ctx context.Context, roomID bson.ObjectID) ([]model.Activity, error) {
	return many[model.Activity](ctx, s.Activities, bson.M{"roomId": roomID},
		options.Find().SetSort(bson.D{{Key: "order", Value: 1}, {Key: "createdAt", Value: 1}}))
}

func (s *Store) CountActivities(ctx context.Context, roomID bson.ObjectID) (int64, error) {
	return s.Activities.CountDocuments(ctx, bson.M{"roomId": roomID})
}

// UpdateActivityWhere performs a conditional update and returns the new document.
func (s *Store) UpdateActivityWhere(ctx context.Context, filter bson.M, update bson.M) (*model.Activity, error) {
	var a model.Activity
	err := s.Activities.FindOneAndUpdate(ctx, filter, update,
		options.FindOneAndUpdate().SetReturnDocument(options.After)).Decode(&a)
	if err == mongo.ErrNoDocuments {
		return nil, ErrNotFound
	}
	return &a, err
}

func (s *Store) DeleteActivity(ctx context.Context, id bson.ObjectID) error {
	return s.Tx(ctx, func(ctx context.Context) error {
		if _, err := s.Votes.DeleteMany(ctx, bson.M{"activityId": id}); err != nil {
			return err
		}
		if _, err := s.Events.DeleteMany(ctx, bson.M{"activityId": id}); err != nil {
			return err
		}
		_, err := s.Activities.DeleteOne(ctx, bson.M{"_id": id})
		return err
	})
}

// ExpiredActivities returns live activities whose timer has run out.
func (s *Store) ExpiredActivities(ctx context.Context, now time.Time) ([]model.Activity, error) {
	return many[model.Activity](ctx, s.Activities, bson.M{"status": model.ActLive, "deadline": bson.M{"$lte": now}},
		options.Find().SetLimit(100))
}

func (s *Store) LiveActivities(ctx context.Context) ([]model.Activity, error) {
	return many[model.Activity](ctx, s.Activities, bson.M{"status": bson.M{"$in": bson.A{model.ActLive, model.ActPaused}}},
		options.Find().SetLimit(500))
}

// ---------------------------------------------------------------- participants

func (s *Store) InsertParticipant(ctx context.Context, p *model.Participant) error {
	_, err := s.Participants.InsertOne(ctx, p)
	return err
}

func (s *Store) ParticipantByID(ctx context.Context, id bson.ObjectID) (*model.Participant, error) {
	return one[model.Participant](ctx, s.Participants, bson.M{"_id": id})
}

func (s *Store) ParticipantNames(ctx context.Context, ids []bson.ObjectID) (map[bson.ObjectID]string, error) {
	ps, err := many[model.Participant](ctx, s.Participants, bson.M{"_id": bson.M{"$in": ids}}, options.Find().SetProjection(bson.M{"name": 1}))
	out := make(map[bson.ObjectID]string, len(ps))
	for _, p := range ps {
		out[p.ID] = p.Name
	}
	return out, err
}

func (s *Store) UpdateParticipantName(ctx context.Context, id bson.ObjectID, name string) error {
	_, err := s.Participants.UpdateOne(ctx, bson.M{"_id": id}, bson.M{"$set": bson.M{"name": name}})
	return err
}

func (s *Store) CountParticipants(ctx context.Context, roomID bson.ObjectID) (int64, error) {
	return s.Participants.CountDocuments(ctx, bson.M{"roomId": roomID})
}

// ---------------------------------------------------------------- votes

func (s *Store) VoteFor(ctx context.Context, activityID, participantID bson.ObjectID) (*model.Vote, error) {
	return one[model.Vote](ctx, s.Votes, bson.M{"activityId": activityID, "participantId": participantID})
}

func (s *Store) VotesByActivity(ctx context.Context, activityID bson.ObjectID) ([]model.Vote, error) {
	return many[model.Vote](ctx, s.Votes, bson.M{"activityId": activityID},
		options.Find().SetSort(bson.D{{Key: "createdAt", Value: 1}}))
}

// QuizVotes returns the fields needed to score a set of quiz questions.
func (s *Store) QuizVotes(ctx context.Context, activityIDs []bson.ObjectID) ([]model.Vote, error) {
	return many[model.Vote](ctx, s.Votes, bson.M{"activityId": bson.M{"$in": activityIDs}},
		options.Find().SetProjection(bson.M{"activityId": 1, "participantId": 1, "payload": 1, "elapsedMs": 1}))
}

func (s *Store) CountVotes(ctx context.Context, activityID bson.ObjectID) (int64, error) {
	return s.Votes.CountDocuments(ctx, bson.M{"activityId": activityID})
}

// VoteTimes returns vote creation times for a room (for response-time analytics).
func (s *Store) VotesByRoom(ctx context.Context, roomID bson.ObjectID) ([]model.Vote, error) {
	return many[model.Vote](ctx, s.Votes, bson.M{"roomId": roomID},
		options.Find().SetProjection(bson.M{"activityId": 1, "participantId": 1, "createdAt": 1}))
}

// ---------------------------------------------------------------- tally outbox

func (s *Store) PendingEvents(ctx context.Context, olderThan time.Time, limit int64) ([]model.TallyEvent, error) {
	return many[model.TallyEvent](ctx, s.Events, bson.M{"pending": true, "createdAt": bson.M{"$lte": olderThan}},
		options.Find().SetSort(bson.D{{Key: "createdAt", Value: 1}}).SetLimit(limit))
}

func (s *Store) CountPendingEvents(ctx context.Context) (int64, error) {
	return s.Events.CountDocuments(ctx, bson.M{"pending": true})
}

func (s *Store) MarkEventsApplied(ctx context.Context, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	_, err := s.Events.UpdateMany(ctx, bson.M{"_id": bson.M{"$in": ids}},
		bson.M{"$unset": bson.M{"pending": ""}, "$set": bson.M{"appliedAt": time.Now().UTC()}})
	return err
}

func (s *Store) EventsByActivity(ctx context.Context, activityID bson.ObjectID) ([]model.TallyEvent, error) {
	return many[model.TallyEvent](ctx, s.Events, bson.M{"activityId": activityID},
		options.Find().SetProjection(bson.M{"_id": 1, "delta": 1, "activityId": 1, "roomId": 1, "createdAt": 1}))
}

// ---------------------------------------------------------------- questions

func (s *Store) InsertQuestion(ctx context.Context, q *model.Question) error {
	_, err := s.Questions.InsertOne(ctx, q)
	return err
}

func (s *Store) QuestionByID(ctx context.Context, id bson.ObjectID) (*model.Question, error) {
	return one[model.Question](ctx, s.Questions, bson.M{"_id": id})
}

func (s *Store) QuestionsByRoom(ctx context.Context, roomID bson.ObjectID, includeHidden bool) ([]model.Question, error) {
	f := bson.M{"roomId": roomID}
	if !includeHidden {
		f["status"] = bson.M{"$in": bson.A{model.QOpen, model.QAnswered}}
	}
	return many[model.Question](ctx, s.Questions, f,
		options.Find().SetSort(bson.D{{Key: "upvotes", Value: -1}, {Key: "createdAt", Value: 1}}).SetLimit(300))
}

func (s *Store) UpdateQuestion(ctx context.Context, filter bson.M, update bson.M) (*model.Question, error) {
	var q model.Question
	err := s.Questions.FindOneAndUpdate(ctx, filter, update,
		options.FindOneAndUpdate().SetReturnDocument(options.After)).Decode(&q)
	if err == mongo.ErrNoDocuments {
		return nil, ErrNotFound
	}
	return &q, err
}

// Upvote records one upvote per participant per question and bumps the
// counter atomically in a transaction. Returns false if already upvoted.
func (s *Store) Upvote(ctx context.Context, qid, pid bson.ObjectID) (*model.Question, bool, error) {
	var out *model.Question
	added := false
	err := s.Tx(ctx, func(ctx context.Context) error {
		out, added = nil, false
		n, err := s.Upvotes.CountDocuments(ctx, bson.M{"questionId": qid, "participantId": pid})
		if err != nil {
			return err
		}
		if n > 0 {
			out, err = s.QuestionByID(ctx, qid)
			return err
		}
		// A duplicate-key error here aborts the transaction; it is handled below.
		if _, err := s.Upvotes.InsertOne(ctx, model.Upvote{QuestionID: qid, ParticipantID: pid, CreatedAt: time.Now().UTC()}); err != nil {
			return err
		}
		q, err := s.UpdateQuestion(ctx, bson.M{"_id": qid}, bson.M{"$inc": bson.M{"upvotes": 1}})
		out, added = q, true
		return err
	})
	if mongo.IsDuplicateKeyError(err) { // a concurrent double-tap won the race
		q, qerr := s.QuestionByID(ctx, qid)
		return q, false, qerr
	}
	return out, added, err
}

func (s *Store) UpvotedBy(ctx context.Context, roomQuestions []bson.ObjectID, pid bson.ObjectID) (map[string]bool, error) {
	ups, err := many[model.Upvote](ctx, s.Upvotes, bson.M{"questionId": bson.M{"$in": roomQuestions}, "participantId": pid})
	if err != nil {
		return nil, err
	}
	m := map[string]bool{}
	for _, u := range ups {
		m[u.QuestionID.Hex()] = true
	}
	return m, nil
}

// ---------------------------------------------------------------- pulse

func (s *Store) FlushPulse(ctx context.Context, buckets []model.PulseBucket) error {
	if len(buckets) == 0 {
		return nil
	}
	ops := make([]mongo.WriteModel, 0, len(buckets))
	for _, b := range buckets {
		ops = append(ops, mongo.NewUpdateOneModel().
			SetFilter(bson.M{"roomId": b.RoomID, "t": b.T}).
			SetUpdate(bson.M{"$inc": bson.M{"votes": b.Votes, "reactions": b.Reactions, "joins": b.Joins, "questions": b.Questions}}).
			SetUpsert(true))
	}
	_, err := s.Pulse.BulkWrite(ctx, ops, options.BulkWrite().SetOrdered(false))
	return err
}

func (s *Store) PulseByRoom(ctx context.Context, roomID bson.ObjectID) ([]model.PulseBucket, error) {
	return many[model.PulseBucket](ctx, s.Pulse, bson.M{"roomId": roomID},
		options.Find().SetSort(bson.D{{Key: "t", Value: 1}}).SetLimit(5000))
}
