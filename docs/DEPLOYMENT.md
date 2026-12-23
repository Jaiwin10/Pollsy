# Deployment guide

**Chosen setup:** one Docker web service on **Render** (Go API + built React app on a single origin) + **Render Key Value** (Redis-compatible, managed) + **MongoDB Atlas** (free M0 replica set). Everything is described in `render.yaml`, so Render creates the service and the Key Value instance in one step.

Why this combination:
- **Single origin**: the Go server serves the React build, so the session cookie is first-party, there's no CORS in production and WebSockets use the same host — the most robust setup for Safari's third-party-cookie rules.
- **Render** supports WebSockets on web services, Docker deploys, health checks, auto-deploy from GitHub and generated secrets. **Render Key Value** supports Pub/Sub and Lua and sits on Render's private network.
- **Atlas** clusters are replica sets, so MongoDB transactions work out of the box.
- The free Key Value plan doesn't persist data across restarts. That's fine by design: live counters are rebuilt from MongoDB automatically.

> Free-plan caveat: Render's free web services sleep after ~15 minutes idle and take about a minute to wake. Open the site a minute before a live session, or switch the web service to a paid instance type (no code changes).

## 0. Put the code on GitHub

Create an **empty public repository** named `pollsy` (no README, .gitignore or licence). Then, from the project folder:

```bash
git remote add origin https://github.com/<your-username>/pollsy.git
git push -u origin main
```

## 1. MongoDB Atlas (≈5 minutes)

1. Create a free account at <https://www.mongodb.com/cloud/atlas> and create an **M0** cluster (any region near your Render region, e.g. AWS `us-west-2` for Render Oregon).
2. **Database Access** → add a database user with a strong password (role: *Read and write to any database*).
3. **Network Access** → add `0.0.0.0/0` (Render's free instances don't have static outbound IPs; the user/password still protects the cluster). With a paid Render plan you can restrict this to Render's outbound IP ranges.
4. **Connect → Drivers** → copy the connection string, e.g.
   `mongodb+srv://pollsy:<password>@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority&appName=pollsy`

Pollsy creates its collections and indexes on startup.

## 2. Render (≈5 minutes)

1. Push this repository to GitHub.
2. In Render: **New → Blueprint** → pick the repository. Render reads `render.yaml` and proposes:
   - `pollsy` web service (Docker, health check `/api/health`)
   - `pollsy-kv` Key Value instance (wired to the service as `REDIS_URL`)
   - a generated `JWT_SECRET`
3. Fill in the prompted values:
   - `MONGO_URI` — the Atlas string from step 1
   - `GEMINI_API_KEY` — optional (see step 3); leave empty for now if you like
4. **Apply**. The first build takes a few minutes (Bun builds the frontend, Go builds the server).
5. Open `https://<your-service>.onrender.com`. Render injects `RENDER_EXTERNAL_URL`, which Pollsy uses as its public URL and allowed origin. If you add a custom domain, set `PUBLIC_URL=https://your.domain` (and `ALLOWED_ORIGINS` if you serve from several hostnames).

## 3. Turning on AI (optional)

1. Create a free API key at <https://aistudio.google.com/app/apikey>.
2. In Render → `pollsy` → **Environment** → set `GEMINI_API_KEY` → **Save, rebuild and deploy** (or *Save and deploy*).
3. `GET /api/meta` now returns `"ai": true` and the Studio/Recap AI buttons turn on.
4. `GEMINI_MODEL` defaults to `gemini-3.8-flash`. If Google retires that name, set it to the current Flash model listed in AI Studio — no code change needed.

## 4. Verify the deployment

```bash
curl https://<host>/api/health    # {"status":"ok",...}
curl https://<host>/api/ready     # {"mongo":"ok","redis":"ok","pendingTallyEvents":0}
cd e2e && BASE_URL=https://<host> bunx playwright test
k6 run -e BASE_URL=https://<host> -e VUS=200 loadtest/vote-storm.js   # warm the instance first
```

Then, by hand: sign up → create a room → open the presenter link in another browser → join from a phone with the QR → vote → watch both screens update.

## 5. Opening it to the public

| Do this | Why |
|---|---|
| Move the web service off Render's free plan | Free instances sleep after about 15 minutes, and a 100-person test there took about 8 s per vote |
| Set `RESEND_API_KEY` and `MAIL_FROM` ([resend.com](https://resend.com), needs a domain you own) | Turns on password reset by email. Without it, people who forget a password are locked out |
| Create your own account, **then** set `ADMIN_EMAILS` to its address | Unlocks `/app/admin` for reports and take-downs. Emails aren't verified, so claim the address first |
| Add a custom domain and set `PUBLIC_URL` to it | Used in share links, previews and reset emails |
| Watch storage on Atlas | The free tier holds 512 MB. Guest data is removed after 30 days |

## Troubleshooting

| Symptom | Fix |
|---|---|
| Build fails on Render | Open the deploy log; the Dockerfile builds the frontend first, so a frontend type error shows there. Re-run after fixing and pushing. |
| `/api/ready` shows a `mongo` error | Wrong password in `MONGO_URI` (special characters must be URL-encoded — easiest is an alphanumeric password), or Atlas *Network Access* doesn't include `0.0.0.0/0`. |
| Log says `JWT_SECRET is required in production` | The Blueprint generates it; if you created the service by hand, add a 32+ character random value. |
| AI buttons say “off” | `GEMINI_API_KEY` missing or the service wasn't redeployed after adding it. `/api/meta` must show `"ai": true`. |
| First load takes ~1 minute | Free instances sleep when idle. Open the site a minute before presenting, or upgrade the instance type. |
| Share links/QR point to the wrong host | Set `PUBLIC_URL` to the address people should use (needed for custom domains). |

## Environment variables

See `.env.example` for the full list. Production essentials:

| Variable | Required | Notes |
|---|---|---|
| `APP_ENV` | yes | `production` (secure cookies, HSTS, release mode) |
| `MONGO_URI` | yes | Must be a replica set (Atlas is) |
| `REDIS_URL` | yes | `redis://` or `rediss://` |
| `JWT_SECRET` | yes | ≥32 chars; the server refuses to start without it |
| `PUBLIC_URL` | on custom domains | Defaults to `RENDER_EXTERNAL_URL` |
| `ALLOWED_ORIGINS` | optional | Comma-separated; defaults to `PUBLIC_URL` |
| `GEMINI_API_KEY` | optional | Enables AI features |
| `STATIC_DIR` | set in the image | `/app/public` |

Optional for a public site: `RESEND_API_KEY` and `MAIL_FROM` (reset email), `ADMIN_EMAILS` (who can open `/app/admin`), `RL_QUICK_PER_HOUR` (guest sessions and instant polls per IP, default 60).

## Other ways to run it

- **Docker Compose (local, full stack):** `docker compose up --build` → <http://localhost:8080>.
- **Any container host** (Fly.io, Railway, Koyeb, a VM): build the root `Dockerfile`, provide the variables above, expose port 8080, and point a health check at `/api/health`. Use a managed Redis that supports Pub/Sub and `EVAL` (Upstash, Redis Cloud, ElastiCache, Render Key Value).
- **Separate frontend hosting** is supported (set `ALLOWED_ORIGINS` and serve `frontend/dist` from a CDN), but you'd then need `SameSite=None` cookies across sites; the single-origin setup above is recommended.

## Operating it

- **Logs:** one JSON line per request (`rid`, route, status, ms, ip) plus lifecycle events (`activity launched/closed`, `live counters rebuilt`, `reconciled pending tally events`, `counter drift detected`).
- **Health:** `/api/ready` shows MongoDB/Redis status and the outbox backlog; `/api/stats` shows vote and socket counters.
- **Redis restart:** nothing to do — counters rebuild on the next vote or within 30 s via the watchdog.
- **Scaling out:** run more instances behind the load balancer; they coordinate through Redis Pub/Sub, the outbox and conditional updates. No sticky sessions needed.
