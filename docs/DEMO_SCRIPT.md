# Demo video script (≈4½ minutes)

**Setup before recording:** deployed site warmed up (open it once), host account signed in on a laptop, a second browser window with the presenter link on the right half of the screen, your phone mirrored or a phone-sized window on the left. Pre-create one room with three activities so you don't type on camera. Record at 1080p.

The brief asks for three things — show it working, the one challenge that gave you the most trouble, and an honest answer about AI tools. Those are marked ★.

---

### 0:00 – 0:25 · Hook
*(Landing page, intro playing.)*
“This is Pollsy — a live room for any audience. Watch: the welcome screen is a real fluid simulation; moving the cursor dissolves it and the actual site shows through underneath.” *(Stir, hold to pour, page appears.)* “It's skippable and keyboard-accessible, and people who arrive from a join link never see it.”

### 0:25 – 0:50 · What it is
“A host builds a *room* — a whole session of questions — shares one code, and everyone answers from their phone while results update live. React and TypeScript with Bun on the front end, Go with Gin on the back end, MongoDB for the permanent record, and Redis driving everything live.”
*(Scroll to the live demo section, tap a vote, show the vessel fill.)* “Even this demo on the landing page is a real room.”

### 0:50 – 2:00 · ★ The full flow working
1. *(Dashboard → room → Studio.)* “Here's the poll creator: activity types, options, and the advanced settings — timer, anonymity, who sees results — only when I ask for them. The phone on the right is a live preview.”
2. *(Go live → control centre.)* “Launch.” *(Click Launch.)*
3. *(Phone: scan QR or open link — instantly on the question; tap an answer.)* “No app, no account — I'm in and I've voted.”
4. *(Point at the presenter window and control centre updating.)* “No refresh anywhere: the vote went into MongoDB, then Redis, then out over WebSockets to every screen.”
5. Send a reaction from the phone — it floats up the presenter screen. Ask a question, spotlight it.
6. *(Close voting.)* “When I close it, the final result is computed from the database and the winner is stamped as the room's pick.” *(Show phone: “The room has spoken”.)*
7. Press **N** to launch the next activity — it appears on the phone by itself.
8. *(End session → recap.)* “Afterwards: participation per question, response times, the engagement pulse, and CSV exports.”

### 2:00 – 2:45 · Engineering in one minute
*(Show `docs/ARCHITECTURE.md` diagram or a slide.)*
“The core problem is counting every vote exactly once while staying fast. Each vote is written in a MongoDB transaction together with an outbox event holding the exact change to the counters. A Lua script applies it to Redis only if that event ID hasn't been applied before, so retries and crashes can't double count. If Redis loses its data, the counters rebuild from a MongoDB snapshot. Events carry sequence numbers, so a screen that misses a message reloads the true state.”
*(Show the k6 summary.)* “Load-tested with 200, 500 and 1,000 simultaneous participants, each also sending a duplicate request: every vote counted exactly once, zero failed requests, and Redis matched MongoDB every time.”

### 2:45 – 3:45 · ★ The challenge that gave me the most trouble
*(Tell it as a story — this is the version from this project; say it in your own words.)*
“The hardest moment came from load testing. At 200 participants everything was perfect, so I tried 500 — and the server crashed. The log said ‘send on closed channel’ in my WebSocket hub. The hub copied a room's list of sockets and then delivered to each one — but in between, a socket could disconnect and close its channel. I reproduced it with Go's race detector, fixed it with a per-connection lock and a closed flag, and added a recover so a bug there can never take the server down.
Then at 1,000 people a second problem showed up: only 612 managed to vote. Every join was being announced to every connected phone — that's N-squared, about 155,000 messages — so slow sockets were being dropped. I batched join announcements per room, and the next run had 1,000 out of 1,000 votes, 18,000 messages instead of 155,000, and nothing dropped.”

### 3:45 – 4:30 · ★ Did I use AI tools?
*(Be specific and honest — this is your answer to give. A template:)*
“Yes. I used [name the tools, e.g. Claude Code / ChatGPT / Copilot] for [e.g. scaffolding, drafting components, writing tests, debugging the load-test crash, documentation]. It helped most with [example]. It got in the way when [example — e.g. a suggestion that looked right but broke under concurrency, or design choices I had to push back on]. Everything was run and tested against the real stack, and I can walk through every part of the vote pipeline and real-time design.”
*(The product itself also has optional AI features — drafting questions with Gemini, a wording check for biased questions, and recaps built only from real results.)*

### 4:30 – 4:45 · Close
“Pollsy — your room, your people. The repository has the architecture, API, data model, deployment guide and the full test report. Thanks for watching.”

---

**Tips:** keep the cursor slow and deliberate; zoom the browser to 110–125% for legibility; cut dead time while builds or pages load; keep it under five minutes.
