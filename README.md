# Cyber Detective (live quiz)

A live cybersecurity quiz for college events. The admin controls the quiz and every student sees
**the same question at the same moment**. Students need no account, only a name.

## How an event runs
1. Open the site and go to **Admin** (`/#/admin`). Sign in with the admin password.
2. Check or edit the questions in the **Questions** tab.
3. Students open the site on their phones, enter a name and wait in the lobby.
4. In **Live quiz**, press **Start quiz for everyone**. All students get question 1 together.
5. Watch answers arrive live (who answered, how many chose each option). The answer is revealed when the timer
   ends, when everyone online has answered, or when you press **Reveal answer now**.
6. Press **Next question**. After the last one, everyone sees the final leaderboard.
7. Download the results (CSV) or start a new quiz with the same students.

Scoring: a correct answer earns 500 points plus up to 500 more for answering quickly. Wrong or missing answers earn 0.
Correct answers are never sent to students until you reveal them.

## Run on your computer
Requires Node.js 18.18 or newer.

```bash
npm install
npm run dev
```
Open http://localhost:5173. The development admin password is `cyberadmin`.

To test the production build locally:
```bash
npm run build
ADMIN_PASSWORD=choose-a-password npm start     # Windows PowerShell: $env:ADMIN_PASSWORD="choose-a-password"; npm start
```
Then open http://localhost:5000.

## Deploy
The app is one Node service: it serves the built frontend and the API from the same URL.

**Environment variables**

| Variable | Purpose |
| --- | --- |
| `ADMIN_PASSWORD` | **Set this.** Admin password. If missing in production, a random one is printed in the server log. |
| `PORT` | Port to listen on (most hosts set it for you). |
| `DATA_DIR` | Folder for saved questions and results. Use a persistent disk or volume. |
| `MAX_PLAYERS` | Student limit per quiz (default 1000). |
| `TRUST_PROXY` | Number of proxies in front of the app (default 1). |

**Render:** push the project to GitHub, create a Blueprint from `render.yaml` (or a Web Service with build command
`npm ci --include=dev && npm run build` and start command `npm start`), and set `ADMIN_PASSWORD`.

**Docker / Railway / Fly.io / any VPS:** `docker build -t cyber-detective .` then
`docker run -p 5000:5000 -e ADMIN_PASSWORD=choose-a-password -v cd-data:/data -e DATA_DIR=/data cyber-detective`.

Important for deployment:
- Run **one instance only**. The live quiz state (players, current question) is kept in server memory.
- Free hosting tiers that sleep or restart will reset a running quiz. Use an always-on instance on the event day.
  Questions are saved to disk, so keep `DATA_DIR` on a persistent volume or they reset to the sample set on redeploy.
  Export your questions as JSON from the Questions tab as a backup.
- Use HTTPS (hosts provide it automatically). Admin login is rate limited and sessions last 12 hours.
- Check that your host does not buffer `text/event-stream` responses (the app sends `X-Accel-Buffering: no`). If a
  student's network blocks live streams, the page automatically falls back to polling every 4 seconds.

## Test
`npm test` starts a temporary server and checks the whole flow end to end (joining, synchronised questions, hidden
answers, scoring, timers, admin controls, question editing and CSV export).

## API summary
Student: `POST /api/join`, `POST /api/answer`, `POST /api/leave`, `GET /api/stream` (live events), `GET /api/state`, `GET /api/health`.
Admin (Bearer token from `POST /api/admin/login`): `/api/admin/game/{start,reveal,next,finish,reset}`,
`/api/admin/questions` (create, edit, delete, reorder, import), `/api/admin/settings`, `/api/admin/players/:id`,
`/api/admin/stream`, `/api/admin/export.csv`.
