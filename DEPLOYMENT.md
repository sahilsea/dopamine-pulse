# Deploying Dopamine Pulse (Render + Vercel / Netlify)

This project is split cleanly so you can run the **backend API + PostgreSQL database on Render** and host the **static frontend on Vercel or Netlify**.

---

## Project Structure

- `backend/` — Node.js + Express API (`src/server.js`) and database layer (`PostgreSQL` via `DATABASE_URL` in production, automatic `SQLite` locally)
- `frontend/` — Wired responsive HTML/JS app (`index.html`, `auth.html`, `config.js`, `api.js`) preserving your original Stitch UI
- `render.yaml` — Render Blueprint (Web Service + PostgreSQL database)
- `vercel.json` — Vercel static hosting config for `frontend/`
- `netlify.toml` — Netlify static hosting config for `frontend/`

---

## Step 1 — Run Locally First (Optional Check)

1. Start the backend (uses local SQLite automatically — no Postgres setup needed):
   ```bash
   cd backend
   npm install
   npm run db:seed   # optional: creates demo account clara@stillwater.app / Stillwater123!
   npm run dev
   ```
   The API starts on `http://localhost:4000`. Check `http://localhost:4000/api/health`.

2. Serve the frontend in a second terminal:
   ```bash
   npx serve frontend -l 3000
   # or: python3 -m http.server 3000 --directory frontend
   ```
   Open `http://localhost:3000/auth.html` in your browser.

---

## Step 2 — Deploy Backend & Database on Render

### Option A: One-Click Blueprint (`render.yaml`)
1. Push this repository to GitHub (or GitLab).
2. In the [Render Dashboard](https://dashboard.render.com), click **New +** → **Blueprint**.
3. Connect your repository. Render detects `render.yaml` and creates:
   - `dopamine-pulse-db` (Managed PostgreSQL database)
   - `dopamine-pulse-api` (Node.js Web Service with `rootDir: backend`, auto-generated `JWT_SECRET`, and `DATABASE_URL` linked automatically)
4. Click **Apply**. On first startup, `src/server.js` automatically creates all database tables (`users`, `password_reset_tokens`, `dopamine_logs`, `reminder_settings`).
5. Copy your new Render Web Service URL (e.g. `https://dopamine-pulse-api.onrender.com`) and verify `https://dopamine-pulse-api.onrender.com/api/health` returns `{"status":"ok","database":"postgres",...}`.

### Option B: Manual Render Setup
1. **Create PostgreSQL**: Render Dashboard → **New +** → **PostgreSQL** → copy the **Internal Database URL** (if same region) or **External Database URL**.
2. **Create Web Service**: Render Dashboard → **New +** → **Web Service** → select your repo:
   - **Root Directory**: `backend`
   - **Runtime**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
3. Add **Environment Variables**:
   - `NODE_ENV` = `production`
   - `DATABASE_URL` = *(paste your Render PostgreSQL URL)*
   - `JWT_SECRET` = *(a long random string, 32+ characters)*
   - `ALLOWED_ORIGINS` = `*` *(lock this down in Step 4 after deploying the frontend)*

> **Note on Render Free Tier:** Render free web services spin down after 15 minutes of inactivity, so the very first request after idle may take ~30–50 seconds to wake up. Render free PostgreSQL databases also expire after their free trial window unless upgraded to Starter.

---

## Step 3 — Point Frontend to Your Render URL

Open [`frontend/config.js`](frontend/config.js) and update `PRODUCTION_API_URL` to your exact Render URL:

```js
const PRODUCTION_API_URL = 'https://your-render-service-name.onrender.com';
```

Commit and push that change to GitHub.

---

## Step 4 — Host Frontend on Vercel or Netlify

### Deploy on Vercel
1. Go to [vercel.com/new](https://vercel.com/new) and import your repository.
2. Vercel reads `vercel.json` automatically (`outputDirectory: "frontend"`, with `/auth` rewritten to `/auth.html`).
3. Click **Deploy**. Your app will be live at `https://your-app.vercel.app`.

### Deploy on Netlify
1. Go to [app.netlify.com](https://app.netlify.com) → **Add new site** → **Import an existing project**.
2. Connect your repository. Netlify reads `netlify.toml` (`publish = "frontend"`) automatically.
3. Click **Deploy site** (or simply drag-and-drop the `frontend/` folder into Netlify Drop).

---

## Step 5 — Lock Down CORS on Render

Once you have your live Vercel or Netlify URL (for example `https://dopamine-pulse.vercel.app`), go back to your Render Web Service → **Environment** and update:

```env
ALLOWED_ORIGINS=https://dopamine-pulse.vercel.app
```

(You can include multiple comma-separated origins, e.g. `https://dopamine-pulse.vercel.app,https://dopamine-pulse.netlify.app`.)

---

## Step 6 — Optional: Enable AI Dopamine Insights (Gemini, Groq, or Grok)

On your Render Web Service (`dopamine-pulse-api`) → **Environment**, add one (or more) of these API keys:

- **Google AI Studio (Gemini):**
  - `GEMINI_API_KEY` = *(your key from Google AI Studio)*
  - *(Optional)* `GEMINI_MODEL` = `gemini-2.5-flash`
- **Groq (Fast Inference):**
  - `GROQ_API_KEY` = *(your `gsk_...` key from [console.groq.com/keys](https://console.groq.com/keys))*
  - *(Optional)* `GROQ_MODEL` = `openai/gpt-oss-120b`
- **xAI Grok:**
  - `GROK_API_KEY` = *(your `xai-...` key from xAI Console)*
  - *(Optional)* `GROK_MODEL` = `grok-4.7`

Save changes on Render and your live **AI dopamine insights** panel will analyze your logs, triggers, and notes.

---

## API Endpoint Reference

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Health + DB connectivity check |
| `POST` | `/api/auth/register` | Public | Create user account + return JWT |
| `POST` | `/api/auth/login` | Public | Sign in + return JWT |
| `GET` | `/api/auth/me` | Bearer | Current user profile + reminder settings |
| `PATCH` | `/api/auth/me` | Bearer | Update `firstName` / `timezone` |
| `POST` | `/api/auth/forgot-password` | Public | Issue password reset token |
| `POST` | `/api/auth/reset-password` | Public | Reset password with token |
| `GET` | `/api/logs?date=YYYY-MM-DD` | Bearer | Fetch single-day slots (7a–9p), metrics & recent custom triggers |
| `PUT` | `/api/logs/:date/:hour` | Bearer | Create or update an hour reading (`level`, `triggers`, `note`, `status`) |
| `DELETE` | `/api/logs/:date/:hour` | Bearer | Clear a logged or skipped hour |
| `GET` | `/api/logs/history?from=&to=` | Bearer | Daily summaries across up to 90 days |
| `GET` | `/api/logs/export?range=all\|N&date=` | Bearer | Export logs + chatbot prompt Markdown and stats (`all`, `1`, `2`, `5`, `7`, etc.) |
| `GET` | `/api/reminders` | Bearer | Fetch hourly prompt settings |
| `PUT` | `/api/reminders` | Bearer | Update `enabled`, `startHour`, `endHour`, `snoozedUntil` |
| `POST` | `/api/reminders/snooze` | Bearer | Snooze prompts (`{ minutes: 30 }`) |
| `POST` | `/api/reminders/skip` | Bearer | Mark `{ date, hour }` as skipped |
| `GET` | `/api/insights` | Bearer | Fetch AI configuration status, pattern stats, and latest insight |
| `POST` | `/api/insights/analyze` | Bearer | Analyze logs over `rangeDays` using Gemini, Groq, or Grok and save advice |
