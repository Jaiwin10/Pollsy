// Package ws runs the WebSocket side of Pollsy.
//
// Each backend instance keeps its own sockets. All instances subscribe to the
// same Redis Pub/Sub pattern, so an event published by any instance (a vote
// accepted on instance A) reaches sockets held by every instance (a projector
// connected to instance B). Pub/Sub is fire-and-forget, so every event carries
// a per-room sequence number; clients that notice a gap, or that reconnect,
// reload an authoritative snapshot over REST.
package ws

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/redis/go-redis/v9"

	"github.com/Jaiwin10/pollsy/backend/internal/live"
	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/service"
)

const (
	writeWait    = 10 * time.Second
	pongWait     = 70 * time.Second
	pingInterval = 25 * time.Second
	sendBuffer   = 256
	maxMsgSize   = 4 << 10
)

type Hub struct {
	svc *service.Service
	lv  *live.Live
	log *slog.Logger

	mu    sync.RWMutex
	rooms map[string]map[*Client]struct{}

	presenceMu      sync.Mutex
	presencePending map[string]bool

	Clients   atomic.Int64
	Delivered atomic.Int64
	Dropped   atomic.Int64
}

func NewHub(svc *service.Service) *Hub {
	return &Hub{svc: svc, lv: svc.Lv, log: svc.Log, rooms: map[string]map[*Client]struct{}{}, presencePending: map[string]bool{}}
}

type Client struct {
	hub    *Hub
	conn   *websocket.Conn
	send   chan []byte
	RoomID string
	Role   string
	PID    string
	who    *service.ParticipantIdentity

	// mu guards send/closed: the hub may deliver to a client from the
	// Pub/Sub goroutine at the same moment its socket is being torn down.
	mu     sync.Mutex
	closed bool
}

// Run consumes the Redis Pub/Sub stream until ctx is done.
func (h *Hub) Run(ctx context.Context) {
	for ctx.Err() == nil {
		h.consume(ctx)
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}

func (h *Hub) consume(ctx context.Context) {
	ps := h.lv.R.PSubscribe(ctx, live.ChannelPattern)
	defer ps.Close()
	subscribed := 0
	for {
		msg, err := ps.Receive(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			h.log.Warn("pubsub receive failed; reconnecting", "err", err)
			return
		}
		switch m := msg.(type) {
		case *redis.Subscription:
			subscribed++
			if subscribed > 1 {
				// go-redis re-subscribed after a dropped connection: anything
				// published meanwhile was lost, so tell everyone to resync.
				h.broadcastAll([]byte(`{"t":"resync"}`))
			}
		case *redis.Message:
			h.safeDispatch(live.RoomFromChannel(m.Channel), []byte(m.Payload))
		case *redis.Pong:
		}
	}
}

func (h *Hub) safeDispatch(roomID string, payload []byte) {
	defer func() {
		if r := recover(); r != nil {
			h.log.Error("hub dispatch panic (recovered)", "room", roomID, "panic", r)
		}
	}()
	h.dispatch(roomID, payload)
}

// dispatch forwards one event to the local sockets of a room, filtering by role.
func (h *Hub) dispatch(roomID string, payload []byte) {
	var head struct {
		Type string          `json:"t"`
		Seq  int64           `json:"seq"`
		TS   int64           `json:"ts"`
		Room string          `json:"room"`
		Data json.RawMessage `json:"d"`
	}
	if err := json.Unmarshal(payload, &head); err != nil {
		return
	}
	h.mu.RLock()
	clients := make([]*Client, 0, len(h.rooms[roomID]))
	for c := range h.rooms[roomID] {
		clients = append(clients, c)
	}
	h.mu.RUnlock()
	if len(clients) == 0 {
		return
	}

	var restricted []byte // results stripped down to the voter count
	if head.Type == "results" {
		var ev service.ResultsEvent
		if json.Unmarshal(head.Data, &ev) == nil {
			stripped := ev
			if ev.Results != nil {
				stripped.Results = &model.Results{Voters: ev.Results.Voters}
			}
			restricted = mustEnvelope(head.Type, head.Room, head.Seq, head.TS, stripped)
			for _, c := range clients {
				switch c.Role {
				case service.RoleHost:
					c.deliver(payload)
				case service.RolePresenter:
					if ev.ScreenHidden {
						c.deliver(restricted)
					} else {
						c.deliver(payload)
					}
				default:
					if service.ParticipantMaySee(ev.Visibility, ev.Status) {
						c.deliver(payload)
					} else {
						c.deliver(restricted)
					}
				}
			}
			return
		}
	}
	hostOnly := len(head.Type) > 5 && head.Type[len(head.Type)-5:] == ".host"
	for _, c := range clients {
		if hostOnly && c.Role != service.RoleHost {
			// Keep sequence numbers contiguous for everyone else.
			c.deliver(mustEnvelope("noop", head.Room, head.Seq, head.TS, struct{}{}))
			continue
		}
		c.deliver(payload)
	}
}

func (h *Hub) broadcastAll(b []byte) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, set := range h.rooms {
		for c := range set {
			c.deliver(b)
		}
	}
}

func (h *Hub) register(c *Client) {
	h.mu.Lock()
	set := h.rooms[c.RoomID]
	if set == nil {
		set = map[*Client]struct{}{}
		h.rooms[c.RoomID] = set
	}
	set[c] = struct{}{}
	h.mu.Unlock()
	h.Clients.Add(1)
	if c.Role == service.RoleParticipant {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := h.lv.Connected(ctx, c.RoomID, c.PID); err != nil {
			h.log.Warn("presence connect failed", "err", err)
		}
		h.schedulePresence(c.RoomID)
	}
}

func (h *Hub) unregister(c *Client) {
	h.mu.Lock()
	if set := h.rooms[c.RoomID]; set != nil {
		delete(set, c)
		if len(set) == 0 {
			delete(h.rooms, c.RoomID)
		}
	}
	h.mu.Unlock()
	h.Clients.Add(-1)
	if c.Role == service.RoleParticipant {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = h.lv.Disconnected(ctx, c.RoomID, c.PID)
		h.schedulePresence(c.RoomID)
	}
}

// schedulePresence coalesces join/leave storms into one presence broadcast
// per room every 600ms.
func (h *Hub) schedulePresence(roomID string) {
	h.presenceMu.Lock()
	if h.presencePending[roomID] {
		h.presenceMu.Unlock()
		return
	}
	h.presencePending[roomID] = true
	h.presenceMu.Unlock()
	time.AfterFunc(600*time.Millisecond, func() {
		h.presenceMu.Lock()
		delete(h.presencePending, roomID)
		h.presenceMu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		n, err := h.lv.Online(ctx, roomID)
		if err != nil {
			return
		}
		_ = h.lv.Publish(ctx, roomID, "presence", map[string]int64{"online": n})
		h.svc.RecordPeak(ctx, roomID, n)
	})
}

func (c *Client) deliver(b []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return
	}
	select {
	case c.send <- b:
		c.hub.Delivered.Add(1)
	default:
		// Slow consumer: drop the socket rather than stall the room. The
		// client reconnects and reloads a snapshot.
		c.hub.Dropped.Add(1)
		c.closed = true
		close(c.send)
	}
}

func (c *Client) close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.closed {
		c.closed = true
		close(c.send)
	}
}

// Serve runs the read and write pumps for an upgraded connection and blocks
// until the socket closes.
//
// The client is registered before the snapshot ("hello") is computed, so no
// event can fall between the two; clients ignore events whose seq is not
// newer than the snapshot's.
func (h *Hub) Serve(conn *websocket.Conn, roomID, role string, who *service.ParticipantIdentity, hello func() ([]byte, error)) {
	c := &Client{hub: h, conn: conn, send: make(chan []byte, sendBuffer), RoomID: roomID, Role: role, who: who}
	if who != nil {
		c.PID = who.ID.Hex()
	}
	h.register(c)
	go c.writePump()
	if b, err := hello(); err != nil {
		h.log.Warn("ws hello failed", "err", err)
		c.close()
	} else {
		c.deliver(b)
	}
	c.readPump()
	h.unregister(c)
	c.close()
}

func (c *Client) readPump() {
	defer c.conn.Close()
	c.conn.SetReadLimit(maxMsgSize)
	_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(pongWait))
	})
	for {
		_, msg, err := c.conn.ReadMessage()
		if err != nil {
			return
		}
		_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
		var in struct {
			T string `json:"t"`
			E string `json:"e"`
		}
		if json.Unmarshal(msg, &in) != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		switch in.T {
		case "ping":
			if c.PID != "" {
				_ = c.hub.lv.Touch(ctx, c.RoomID, c.PID)
			}
			c.deliver([]byte(`{"t":"pong"}`))
		case "react":
			if c.who != nil {
				if err := c.hub.svc.React(ctx, *c.who, in.E); err != nil {
					if se, ok := err.(*service.Error); ok {
						c.deliver(mustEnvelope("error", c.RoomID, 0, time.Now().UnixMilli(), se))
					}
				}
			}
		}
		cancel()
	}
}

func (c *Client) writePump() {
	ticker := time.NewTicker(pingInterval)
	defer func() {
		ticker.Stop()
		c.conn.Close()
	}()
	for {
		select {
		case msg, ok := <-c.send:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				_ = c.conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseTryAgainLater, "reconnect"))
				return
			}
			if err := c.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

func mustEnvelope(t, room string, seq, ts int64, data any) []byte {
	d, _ := json.Marshal(data)
	b, _ := json.Marshal(live.Envelope{Type: t, RoomID: room, Seq: seq, TS: ts, Data: d})
	return b
}
