// Package live wraps Redis, which drives everything real-time in Pollsy:
//
//   - atomic, idempotent live vote counters (Lua: HINCRBY guarded by an
//     applied-event set),
//   - Pub/Sub fan-out of room events across backend instances,
//   - per-room event sequence numbers (gap detection on clients),
//   - participant presence (sorted set scored by last heartbeat),
//   - rate limiting (fixed window counters),
//   - short-lived coordination (rebuild locks, reaction bursts).
package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

const prefix = "pollsy:"

// CounterTTL bounds how long live counters for an activity stay in Redis.
// MongoDB keeps the permanent record; counters can always be rebuilt.
const CounterTTL = 48 * time.Hour

var ErrNotReady = errors.New("live counters not initialised")

type Live struct {
	R *redis.Client
}

func Connect(ctx context.Context, url string) (*Live, error) {
	opt, err := redis.ParseURL(url)
	if err != nil {
		return nil, err
	}
	opt.PoolSize = 50
	opt.MinIdleConns = 4
	opt.DialTimeout = 3 * time.Second
	opt.ReadTimeout = 2 * time.Second
	opt.WriteTimeout = 2 * time.Second
	c := redis.NewClient(opt)
	if err := c.Ping(ctx).Err(); err != nil {
		return &Live{R: c}, fmt.Errorf("redis ping: %w", err)
	}
	return &Live{R: c}, nil
}

func (l *Live) Ping(ctx context.Context) error { return l.R.Ping(ctx).Err() }

// ---------------------------------------------------------------- keys

func countsKey(activityID string) string  { return prefix + "act:" + activityID + ":counts" }
func appliedKey(activityID string) string { return prefix + "act:" + activityID + ":applied" }
func lockKey(activityID string) string    { return prefix + "act:" + activityID + ":rebuild" }
func seqKey(roomID string) string         { return prefix + "room:" + roomID + ":seq" }
func presenceKey(roomID string) string    { return prefix + "room:" + roomID + ":presence" }
func connsKey(roomID string) string       { return prefix + "room:" + roomID + ":conns" }
func ChannelFor(roomID string) string     { return prefix + "room:" + roomID + ":events" }

const ChannelPattern = prefix + "room:*:events"

// RoomFromChannel extracts the room ID from a pub/sub channel name.
func RoomFromChannel(ch string) string {
	s := strings.TrimPrefix(ch, prefix+"room:")
	return strings.TrimSuffix(s, ":events")
}

// ---------------------------------------------------------------- counters

// applyScript atomically applies one tally event exactly once.
// Returns 1 = applied, 0 = already applied (duplicate), -1 = counters missing.
var applyScript = redis.NewScript(`
if redis.call('HEXISTS', KEYS[1], '_ready') == 0 then return -1 end
if redis.call('SADD', KEYS[2], ARGV[1]) == 0 then return 0 end
for i = 3, #ARGV, 2 do
  redis.call('HINCRBY', KEYS[1], ARGV[i], ARGV[i + 1])
end
redis.call('PEXPIRE', KEYS[1], ARGV[2])
redis.call('PEXPIRE', KEYS[2], ARGV[2])
return 1
`)

// ApplyEvent applies a delta for an activity, guarded by eventID.
func (l *Live) ApplyEvent(ctx context.Context, activityID, eventID string, delta map[string]int64) (applied bool, err error) {
	args := make([]any, 0, 2+2*len(delta))
	args = append(args, eventID, CounterTTL.Milliseconds())
	for k, v := range delta {
		args = append(args, k, v)
	}
	res, err := applyScript.Run(ctx, l.R, []string{countsKey(activityID), appliedKey(activityID)}, args...).Int()
	if err != nil {
		return false, err
	}
	switch res {
	case -1:
		return false, ErrNotReady
	case 0:
		return false, nil
	}
	return true, nil
}

// replaceScript swaps in a freshly rebuilt counter hash and applied-set.
// ARGV: ttl, nFields, field1, val1, ..., then event IDs.
var replaceScript = redis.NewScript(`
redis.call('DEL', KEYS[1], KEYS[2])
local n = tonumber(ARGV[2])
redis.call('HSET', KEYS[1], '_ready', 1)
for i = 0, n - 1 do
  redis.call('HSET', KEYS[1], ARGV[3 + i * 2], ARGV[4 + i * 2])
end
for i = 3 + n * 2, #ARGV do
  redis.call('SADD', KEYS[2], ARGV[i])
end
redis.call('PEXPIRE', KEYS[1], ARGV[1])
if redis.call('EXISTS', KEYS[2]) == 1 then redis.call('PEXPIRE', KEYS[2], ARGV[1]) end
return 1
`)

// ReplaceCounters installs counters computed from MongoDB, together with the
// IDs of every tally event already reflected in them.
func (l *Live) ReplaceCounters(ctx context.Context, activityID string, counts map[string]int64, eventIDs []string) error {
	args := make([]any, 0, 2+2*len(counts)+len(eventIDs))
	args = append(args, CounterTTL.Milliseconds(), len(counts))
	for k, v := range counts {
		args = append(args, k, v)
	}
	for _, id := range eventIDs {
		args = append(args, id)
	}
	return replaceScript.Run(ctx, l.R, []string{countsKey(activityID), appliedKey(activityID)}, args...).Err()
}

// Counts returns the live counters for an activity. ErrNotReady if absent.
func (l *Live) Counts(ctx context.Context, activityID string) (map[string]int64, error) {
	raw, err := l.R.HGetAll(ctx, countsKey(activityID)).Result()
	if err != nil {
		return nil, err
	}
	if _, ok := raw["_ready"]; !ok {
		return nil, ErrNotReady
	}
	out := make(map[string]int64, len(raw))
	for k, v := range raw {
		if k == "_ready" {
			continue
		}
		n, _ := strconv.ParseInt(v, 10, 64)
		out[k] = n
	}
	return out, nil
}

// Lock acquires a short-lived mutex. The returned func releases it.
func (l *Live) Lock(ctx context.Context, activityID string, ttl time.Duration) (func(), bool, error) {
	token := strconv.FormatInt(time.Now().UnixNano(), 36)
	ok, err := l.R.SetNX(ctx, lockKey(activityID), token, ttl).Result()
	if err != nil || !ok {
		return func() {}, false, err
	}
	return func() {
		unlockScript.Run(context.Background(), l.R, []string{lockKey(activityID)}, token)
	}, true, nil
}

var unlockScript = redis.NewScript(`
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`)

// ---------------------------------------------------------------- pub/sub

// Envelope is what travels over Redis Pub/Sub and, unchanged, over WebSockets.
type Envelope struct {
	Type   string          `json:"t"`
	RoomID string          `json:"room"`
	Seq    int64           `json:"seq"`
	TS     int64           `json:"ts"`
	Data   json.RawMessage `json:"d"`
}

// Publish stamps the event with the room's next sequence number and
// broadcasts it to every backend instance.
func (l *Live) Publish(ctx context.Context, roomID, typ string, data any) error {
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	seq, err := l.R.Incr(ctx, seqKey(roomID)).Result()
	if err != nil {
		return err
	}
	l.R.Expire(ctx, seqKey(roomID), 7*24*time.Hour)
	env := Envelope{Type: typ, RoomID: roomID, Seq: seq, TS: time.Now().UnixMilli(), Data: raw}
	b, _ := json.Marshal(env)
	return l.R.Publish(ctx, ChannelFor(roomID), b).Err()
}

// Seq returns the room's current sequence number.
func (l *Live) Seq(ctx context.Context, roomID string) int64 {
	n, _ := l.R.Get(ctx, seqKey(roomID)).Int64()
	return n
}

// ---------------------------------------------------------------- presence

const PresenceWindow = 45 * time.Second

// Touch marks a participant as online now.
func (l *Live) Touch(ctx context.Context, roomID, pid string) error {
	pipe := l.R.Pipeline()
	pipe.ZAdd(ctx, presenceKey(roomID), redis.Z{Score: float64(time.Now().UnixMilli()), Member: pid})
	pipe.Expire(ctx, presenceKey(roomID), 24*time.Hour)
	_, err := pipe.Exec(ctx)
	return err
}

// Connected/Disconnected track open sockets per participant so a participant
// with two tabs stays online when one closes.
func (l *Live) Connected(ctx context.Context, roomID, pid string) error {
	pipe := l.R.Pipeline()
	pipe.HIncrBy(ctx, connsKey(roomID), pid, 1)
	pipe.Expire(ctx, connsKey(roomID), 24*time.Hour)
	pipe.ZAdd(ctx, presenceKey(roomID), redis.Z{Score: float64(time.Now().UnixMilli()), Member: pid})
	pipe.Expire(ctx, presenceKey(roomID), 24*time.Hour)
	_, err := pipe.Exec(ctx)
	return err
}

var disconnectScript = redis.NewScript(`
local n = redis.call('HINCRBY', KEYS[1], ARGV[1], -1)
if n <= 0 then
  redis.call('HDEL', KEYS[1], ARGV[1])
  redis.call('ZREM', KEYS[2], ARGV[1])
end
return n`)

func (l *Live) Disconnected(ctx context.Context, roomID, pid string) error {
	return disconnectScript.Run(ctx, l.R, []string{connsKey(roomID), presenceKey(roomID)}, pid).Err()
}

// Online counts participants seen within the presence window and prunes stale ones.
func (l *Live) Online(ctx context.Context, roomID string) (int64, error) {
	cutoff := time.Now().Add(-PresenceWindow).UnixMilli()
	pipe := l.R.Pipeline()
	pipe.ZRemRangeByScore(ctx, presenceKey(roomID), "-inf", "("+strconv.FormatInt(cutoff, 10))
	card := pipe.ZCard(ctx, presenceKey(roomID))
	if _, err := pipe.Exec(ctx); err != nil {
		return 0, err
	}
	return card.Val(), nil
}

// ---------------------------------------------------------------- rate limiting

var limitScript = redis.NewScript(`
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n`)

// Allow implements a fixed-window limiter: at most `limit` hits per `window`
// for `key`. Returns (allowed, retryAfter).
func (l *Live) Allow(ctx context.Context, key string, limit int, window time.Duration) (bool, time.Duration, error) {
	bucket := time.Now().UnixMilli() / window.Milliseconds()
	k := fmt.Sprintf("%srl:%s:%d", prefix, key, bucket)
	n, err := limitScript.Run(ctx, l.R, []string{k}, window.Milliseconds()).Int()
	if err != nil {
		return true, 0, err // fail open: availability over strictness, logged by caller
	}
	if n > limit {
		next := time.UnixMilli((bucket + 1) * window.Milliseconds())
		return false, time.Until(next), nil
	}
	return true, 0, nil
}

// ---------------------------------------------------------------- misc counters

// Incr bumps a generic counter (used for reaction totals by emoji).
func (l *Live) HIncr(ctx context.Context, key, field string, by int64) error {
	return l.R.HIncrBy(ctx, prefix+key, field, by).Err()
}

func (l *Live) HGetAll(ctx context.Context, key string) (map[string]int64, error) {
	raw, err := l.R.HGetAll(ctx, prefix+key).Result()
	if err != nil {
		return nil, err
	}
	out := map[string]int64{}
	for k, v := range raw {
		n, _ := strconv.ParseInt(v, 10, 64)
		out[k] = n
	}
	return out, nil
}
