import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Optional .env support (Node 20.12+). Ignored silently on older versions.
try { process.loadEnvFile?.(); } catch { /* no .env file */ }

// Imported after .env is loaded so DATA_DIR / MAX_PLAYERS are picked up.
const game = await import("./game.js");
const { DATA_DIR } = await import("./store.js");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, "..", "dist");
const PORT = Number(process.env.PORT) || 5000;
const isProd = process.env.NODE_ENV === "production";

/* ---------------- Admin password ---------------- */

let ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const devScript = ["dev", "server"].includes(process.env.npm_lifecycle_event || "");
if (!ADMIN_PASSWORD) {
  if (devScript && !isProd) {
    ADMIN_PASSWORD = "cyberadmin";
    console.warn("[admin] ADMIN_PASSWORD not set. Using the development password: cyberadmin");
  } else {
    ADMIN_PASSWORD = crypto.randomBytes(9).toString("base64url");
    console.warn("[admin] ADMIN_PASSWORD is not set. A random password was generated for this run:");
    console.warn(`[admin]   ${ADMIN_PASSWORD}`);
    console.warn("[admin] Set the ADMIN_PASSWORD environment variable to choose your own.");
  }
}
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
const passwordMatches = (candidate) => crypto.timingSafeEqual(sha(candidate), sha(ADMIN_PASSWORD));

/* ---------------- App setup ---------------- */

const app = express();
app.disable("x-powered-by");
const tp = process.env.TRUST_PROXY;
app.set("trust proxy", tp === undefined ? 1 : Number.isNaN(Number(tp)) ? tp : Number(tp));

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
  );
  next();
});
app.use(express.json({ limit: "512kb" }));

/* ---------------- Admin sessions ---------------- */

const SESSION_MS = 12 * 60 * 60 * 1000;
const sessions = new Map(); // token -> expiry
const attempts = new Map(); // ip -> { count, resetAt }

setInterval(() => {
  const now = Date.now();
  for (const [t, exp] of sessions) if (exp < now) sessions.delete(t);
  for (const [ip, a] of attempts) if (a.resetAt < now) attempts.delete(ip);
}, 10 * 60 * 1000).unref();

function tokenFrom(req, allowQuery) {
  const h = req.headers.authorization || "";
  if (h.startsWith("Bearer ")) return h.slice(7);
  return allowQuery ? String(req.query.token || "") : "";
}
const validToken = (t) => t && sessions.has(t) && sessions.get(t) > Date.now();
const expired = (res) => res.status(401).json({ error: "Admin session expired. Please sign in again." });
const requireAdmin = (req, res, next) => (validToken(tokenFrom(req, false)) ? next() : expired(res));
const requireAdminQuery = (req, res, next) => (validToken(tokenFrom(req, true)) ? next() : expired(res));

app.post("/api/admin/login", (req, res) => {
  const ip = req.ip;
  const now = Date.now();
  let a = attempts.get(ip);
  if (!a || a.resetAt < now) a = { count: 0, resetAt: now + 15 * 60 * 1000 };
  if (a.count >= 10) {
    return res.status(429).json({ error: "Too many attempts. Try again in a few minutes." });
  }
  if (!passwordMatches(req.body?.password ?? "")) {
    a.count++;
    attempts.set(ip, a);
    return res.status(401).json({ error: "Incorrect admin password." });
  }
  attempts.delete(ip);
  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, now + SESSION_MS);
  res.json({ token });
});

app.post("/api/admin/logout", requireAdmin, (req, res) => {
  sessions.delete(tokenFrom(req, false));
  res.json({ ok: true });
});
app.get("/api/admin/ping", requireAdmin, (_req, res) => res.json({ ok: true }));

/* ---------------- Live streams (Server-Sent Events) ---------------- */

const studentClients = new Set(); // { res, playerId }
const adminClients = new Set();   // { res }

function openStream(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no", // stop nginx-style proxies from buffering
  });
  res.write("retry: 2000\n\n");
}
const send = (res, event, data) => {
  try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* socket gone */ }
};

function pushStudents() {
  if (!studentClients.size) return;
  const base = game.commonState();
  for (const c of studentClients) send(c.res, "state", game.studentState(c.playerId, base));
}
function pushAdmins() {
  if (!adminClients.size) return;
  const state = game.adminState();
  for (const c of adminClients) send(c.res, "state", state);
}

let softTimer = null;
game.events.on("change", () => {
  if (softTimer) { clearTimeout(softTimer); softTimer = null; }
  pushStudents();
  pushAdmins();
});
game.events.on("soft", () => {
  if (softTimer) return;
  softTimer = setTimeout(() => {
    softTimer = null;
    pushAdmins();
    // Students only need minor updates (player count) while waiting in the lobby.
    if (game.commonState().phase === "lobby") pushStudents();
  }, 400);
});
game.events.on("kick", (playerId) => {
  for (const c of [...studentClients]) {
    if (c.playerId === playerId) { send(c.res, "kicked", {}); c.res.end(); studentClients.delete(c); }
  }
});

setInterval(() => {
  const ping = { serverNow: Date.now() };
  for (const c of studentClients) send(c.res, "ping", ping);
  for (const c of adminClients) send(c.res, "ping", ping);
}, 15000).unref();

app.get("/api/stream", (req, res) => {
  const playerId = String(req.query.playerId || "");
  openStream(res);
  const client = { res, playerId };
  studentClients.add(client);
  const counted = game.hasPlayer(playerId);
  if (counted) game.touchConn(playerId, +1);
  send(res, "state", game.studentState(playerId));
  req.on("close", () => {
    studentClients.delete(client);
    if (counted) game.touchConn(playerId, -1);
  });
});

// Polling fallback for networks that block event streams.
app.get("/api/state", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(game.studentState(String(req.query.playerId || "")));
});

app.get("/api/admin/stream", requireAdminQuery, (req, res) => {
  openStream(res);
  const client = { res };
  adminClients.add(client);
  send(res, "state", game.adminState());
  req.on("close", () => adminClients.delete(client));
});

/* ---------------- Student API ---------------- */

app.get("/api/health", (_req, res) => {
  const s = game.commonState();
  res.json({ ok: true, phase: s.phase, players: s.playersJoined });
});

app.post("/api/join", (req, res) => {
  const r = game.joinPlayer(req.body?.name, typeof req.body?.playerId === "string" ? req.body.playerId : "");
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json({ playerId: r.player.id, name: r.player.name });
});

app.post("/api/leave", (req, res) => {
  game.removePlayer(String(req.body?.playerId || ""));
  res.json({ ok: true });
});

app.post("/api/answer", (req, res) => {
  const { playerId, questionIndex, choice } = req.body || {};
  const r = game.submitAnswer(String(playerId || ""), questionIndex, choice);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json({ ok: true });
});

/* ---------------- Admin API ---------------- */

const done = (res, r) =>
  r.error ? res.status(r.status || 400).json({ error: r.error }) : res.json({ ok: true, ...r, state: game.adminState() });

app.post("/api/admin/game/start", requireAdmin, (_req, res) => done(res, game.startGame()));
app.post("/api/admin/game/reveal", requireAdmin, (_req, res) => done(res, game.revealNow()));
app.post("/api/admin/game/next", requireAdmin, (_req, res) => done(res, game.nextQuestion()));
app.post("/api/admin/game/finish", requireAdmin, (_req, res) => done(res, game.finishGame()));
app.post("/api/admin/game/reset", requireAdmin, (req, res) =>
  done(res, game.resetGame({ clearPlayers: req.body?.clearPlayers === true })));
app.post("/api/admin/settings", requireAdmin, (req, res) => res.json({ settings: game.updateSettings(req.body) }));
app.delete("/api/admin/players/:id", requireAdmin, (req, res) =>
  game.removePlayer(req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: "Player not found." }));

app.get("/api/admin/questions", requireAdmin, (_req, res) => res.json({ questions: game.getQuestions() }));
app.post("/api/admin/questions", requireAdmin, (req, res) => {
  const r = game.addQuestion(req.body);
  r.error ? res.status(r.status).json({ error: r.error }) : res.status(201).json(r);
});
app.post("/api/admin/questions/import", requireAdmin, (req, res) =>
  done(res, game.importQuestions(req.body?.questions, req.body?.replace === true)));
app.post("/api/admin/questions/reorder", requireAdmin, (req, res) => done(res, game.reorderQuestions(req.body?.ids)));
app.put("/api/admin/questions/:id", requireAdmin, (req, res) => {
  const r = game.updateQuestion(req.params.id, req.body);
  r.error ? res.status(r.status).json({ error: r.error }) : res.json(r);
});
app.delete("/api/admin/questions/:id", requireAdmin, (req, res) => done(res, game.deleteQuestion(req.params.id)));

app.get("/api/admin/export.csv", requireAdminQuery, (_req, res) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="cyber-detective-results.csv"');
  res.send(game.exportCsv());
});

app.use("/api", (_req, res) => res.status(404).json({ error: "Not found." }));

/* ---------------- Static frontend (production) ---------------- */

if (fs.existsSync(path.join(distDir, "index.html"))) {
  app.use(express.static(distDir, {
    index: false,
    setHeaders(res, file) {
      if (file.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
      else if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    },
  }));
  app.get("*", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(distDir, "index.html"));
  });
} else {
  app.get("/", (_req, res) =>
    res.type("text").send("API is running. Build the frontend with `npm run build`, or use `npm run dev` and open http://localhost:5173"));
}

app.use((err, _req, res, _next) => {
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON." });
  if (err.type === "entity.too.large") return res.status(413).json({ error: "Request too large." });
  console.error(err);
  res.status(500).json({ error: "Server error." });
});

const server = app.listen(PORT, () => {
  console.log(`Cyber Detective running on port ${PORT} (data: ${DATA_DIR})`);
});

function shutdown() {
  console.log("Shutting down...");
  for (const c of studentClients) c.res.end();
  for (const c of adminClients) c.res.end();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
