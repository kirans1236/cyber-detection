// End-to-end smoke test: starts the real server, connects simulated students and an admin,
// and checks that everyone gets the same question at the same time and that answers stay hidden.
// Run with: npm test
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = 5600 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cd-test-"));
const PASSWORD = "test-password";

const server = spawn(process.execPath, ["server/index.js"], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, ADMIN_PASSWORD: PASSWORD, NODE_ENV: "test" },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

let passed = 0;
const failures = [];
function check(name, cond, extra = "") {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failures.push(name); console.log(`  FAIL ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, url, { body, token } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  return { status: res.status, data };
}

/** Minimal SSE client built on fetch streaming. */
function listen(url) {
  const ctrl = new AbortController();
  const client = { states: [], last: null, kicked: false, ctrl };
  (async () => {
    try {
      const res = await fetch(BASE + url, { signal: ctrl.signal });
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /event: (.+)/.exec(block)?.[1];
          const data = /data: (.+)/.exec(block)?.[1];
          if (ev === "state" && data) { client.last = JSON.parse(data); client.states.push(client.last); }
          if (ev === "kicked") client.kicked = true;
        }
      }
    } catch { /* aborted */ }
  })();
  return client;
}
async function until(fn, ms = 4000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (fn()) return true; await sleep(25); }
  return false;
}

async function main() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + "/api/health")).ok) break; } catch { /* starting */ }
    await sleep(100);
  }

  console.log("Auth");
  check("admin routes reject missing token", (await api("GET", "/api/admin/questions")).status === 401);
  check("wrong password rejected", (await api("POST", "/api/admin/login", { body: { password: "nope" } })).status === 401);
  const login = await api("POST", "/api/admin/login", { body: { password: PASSWORD } });
  check("correct password accepted", login.status === 200 && !!login.data.token);
  const token = login.data.token;

  console.log("Question bank");
  const bank = await api("GET", "/api/admin/questions", { token });
  check("default questions are seeded", bank.data.questions.length === 10);
  const bad = await api("POST", "/api/admin/questions", { token, body: { question: "Too few options?", options: ["only one"], answer: 0 } });
  check("invalid question rejected", bad.status === 400);
  const added = await api("POST", "/api/admin/questions", {
    token,
    body: { question: "Smoke test: which is HTTPS?", options: ["Plain", "Secure"], answer: 1, explanation: "S = secure.", category: "Test", difficulty: "Hard", timeLimit: 5 },
  });
  check("admin can add a question", added.status === 201);
  const upd = await api("PUT", `/api/admin/questions/${added.data.question.id}`, {
    token, body: { ...added.data.question, explanation: "Updated", timeLimit: 30 },
  });
  check("admin can edit a question", upd.status === 200 && upd.data.question.timeLimit === 30);
  const del = await api("DELETE", `/api/admin/questions/${added.data.question.id}`, { token });
  check("admin can delete a question", del.status === 200);
  // Keep the run short: leave only 2 questions with short timers.
  await api("POST", "/api/admin/questions/import", {
    token,
    body: {
      replace: true,
      questions: [
        { question: "First question?", options: ["A1", "B1", "C1"], answer: 2, explanation: "C is right", timeLimit: 5 },
        { question: "Second question?", options: ["A2", "B2"], answer: 0, explanation: "A is right", timeLimit: 5 },
      ],
    },
  });

  console.log("Students join");
  const names = ["Asha", "Bharat", "Chitra"];
  const joined = [];
  for (const n of names) {
    const r = await api("POST", "/api/join", { body: { name: n } });
    joined.push({ name: n, id: r.data.playerId });
  }
  check("three students joined", joined.every((j) => j.id));
  check("duplicate name rejected while online", await (async () => {
    const live = listen(`/api/stream?playerId=${joined[0].id}`);
    await until(() => live.last?.joined);
    const r = await api("POST", "/api/join", { body: { name: "asha" } });
    live.ctrl.abort();
    return r.status === 409;
  })());
  await sleep(100);

  const clients = joined.map((j) => listen(`/api/stream?playerId=${j.id}`));
  const adminLive = listen(`/api/admin/stream?token=${token}`);
  await until(() => clients.every((c) => c.last?.joined) && adminLive.last);
  check("students see lobby", clients.every((c) => c.last.phase === "lobby"));
  check("admin sees all players", adminLive.last.players.length === 3);

  console.log("Game: same question for everyone");
  const start = await api("POST", "/api/admin/game/start", { token });
  check("admin starts game", start.status === 200);
  await until(() => clients.every((c) => c.last.phase === "question"));
  check("all students got phase=question", clients.every((c) => c.last.phase === "question"));
  const q0 = clients.map((c) => c.last.question);
  check("all students got the identical question", q0.every((q) => q.text === q0[0].text && q.endsAt === q0[0].endsAt));
  check("answer is hidden from students", clients.every((c) => !("answer" in c.last.question) && !c.last.reveal));
  check("admin can see the correct answer", adminLive.last.question.answer === 2);

  console.log("Answering");
  const wrongAnswer = await api("POST", "/api/answer", { body: { playerId: joined[1].id, questionIndex: 0, choice: 0 } });
  check("student answer accepted", wrongAnswer.status === 200);
  check("cannot answer twice", (await api("POST", "/api/answer", { body: { playerId: joined[1].id, questionIndex: 0, choice: 2 } })).status === 409);
  check("cannot answer a future question", (await api("POST", "/api/answer", { body: { playerId: joined[0].id, questionIndex: 1, choice: 0 } })).status === 409);
  check("invalid choice rejected", (await api("POST", "/api/answer", { body: { playerId: joined[0].id, questionIndex: 0, choice: 9 } })).status === 400);
  await api("POST", "/api/answer", { body: { playerId: joined[0].id, questionIndex: 0, choice: 2 } });
  await until(() => adminLive.last.answered === 2);
  check("admin sees live answer count", adminLive.last.answered === 2);
  check("admin sees live distribution", adminLive.last.liveCounts[0] === 1 && adminLive.last.liveCounts[2] === 1);
  check("students do not see anyone else's progress", clients.every((c) => c.last.phase === "question" && !c.last.reveal));

  // Third student answers -> everyone online has answered -> auto reveal.
  await api("POST", "/api/answer", { body: { playerId: joined[2].id, questionIndex: 0, choice: 2 } });
  await until(() => clients.every((c) => c.last.phase === "reveal"));
  check("auto-reveal once all online students answered", clients.every((c) => c.last.phase === "reveal"));
  check("reveal shows correct answer to everyone", clients.every((c) => c.last.reveal.answer === 2));
  check("scoring: correct answers earn points", clients[0].last.myResult.correct && clients[0].last.myResult.points >= 500);
  check("scoring: wrong answer earns 0", !clients[1].last.myResult.correct && clients[1].last.myResult.points === 0);
  check("reveal distribution is correct", JSON.stringify(clients[0].last.reveal.counts) === "[1,0,2]");

  console.log("Next question and finish");
  check("cannot answer after reveal", (await api("POST", "/api/answer", { body: { playerId: joined[0].id, questionIndex: 0, choice: 2 } })).status === 409);
  await api("POST", "/api/admin/game/next", { token });
  await until(() => clients.every((c) => c.last.question?.index === 1 && c.last.phase === "question"));
  check("everyone moves to question 2 together", clients.every((c) => c.last.question?.index === 1));

  // Nobody answers; the timer should end the question by itself.
  const t0 = Date.now();
  await until(() => clients.every((c) => c.last.phase === "reveal"), 9000);
  check("timer auto-closes the question", clients.every((c) => c.last.phase === "reveal") && Date.now() - t0 < 9000);
  check("unanswered is flagged", clients.every((c) => c.last.myResult.missed));

  await api("POST", "/api/admin/game/next", { token });
  await until(() => clients.every((c) => c.last.phase === "finished"));
  check("game finishes for everyone", clients.every((c) => c.last.phase === "finished"));
  const lb = clients[0].last.leaderboard;
  check("leaderboard is ranked", lb.length === 3 && lb[0].score >= lb[1].score && lb[1].score >= lb[2].score);
  check("student sees own rank", clients.every((c) => Number.isInteger(c.last.me.rank)));

  const csv = await fetch(`${BASE}/api/admin/export.csv?token=${token}`);
  const csvText = await csv.text();
  check("CSV export works", csv.status === 200 && csvText.includes("Asha") && csvText.includes("Q2"));
  check("CSV export requires auth", (await fetch(`${BASE}/api/admin/export.csv`)).status === 401);
  check("results archived to disk", fs.existsSync(path.join(dataDir, "results.json")));

  console.log("Admin controls");
  await api("DELETE", `/api/admin/players/${joined[2].id}`, { token });
  await until(() => clients[2].kicked);
  check("admin can remove a student", clients[2].kicked);
  await api("POST", "/api/admin/game/reset", { token, body: {} });
  await until(() => clients[0].last.phase === "lobby");
  check("reset returns everyone to lobby", clients[0].last.phase === "lobby" && clients[0].last.me.score === 0);

  // Late joiner mid-game sees the current question.
  await api("POST", "/api/admin/game/start", { token });
  const late = await api("POST", "/api/join", { body: { name: "Latecomer" } });
  const lateLive = listen(`/api/stream?playerId=${late.data.playerId}`);
  await until(() => lateLive.last?.phase === "question");
  check("late joiner receives the live question", lateLive.last.question.index === 0 && lateLive.last.joined);
  check("settings toggle works", (await api("POST", "/api/admin/settings", { token, body: { autoReveal: false } })).data.settings.autoReveal === false);
  await api("POST", "/api/admin/game/reveal", { token });
  await until(() => lateLive.last.phase === "reveal");
  check("admin can reveal early", lateLive.last.phase === "reveal");
  await api("POST", "/api/admin/game/finish", { token });
  await until(() => lateLive.last.phase === "finished");
  check("admin can end the game early", lateLive.last.phase === "finished");

  for (const c of [...clients, adminLive, lateLive]) c.ctrl.abort();
}

try {
  await main();
} catch (e) {
  failures.push("unexpected error: " + e.stack);
  console.error(e);
} finally {
  server.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log(serverLog); process.exit(1); }
process.exit(0);
