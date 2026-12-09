import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { readJson, writeJson } from "./store.js";
import { DEFAULT_QUESTIONS } from "./defaultQuestions.js";

/**
 * Live quiz engine. One game runs at a time and every student sees the same
 * question at the same moment, controlled by the admin.
 *
 * Emits on `events`:
 *   "change"  - phase changed; push to everyone immediately
 *   "soft"    - minor change (player joined/answered); push throttled
 *   "kick"    - a player was removed, payload = playerId
 */
export const events = new EventEmitter();

export const LIMITS = {
  maxPlayers: Number(process.env.MAX_PLAYERS) || 1000,
  maxQuestions: 200,
};

const BASE_POINTS = 500;   // for any correct answer
const SPEED_POINTS = 500;  // extra for answering quickly
const DIFFICULTIES = ["Easy", "Medium", "Hard"];

/* ------------------------------------------------------------------ */
/* Question bank (editable by admin, persisted to disk)                */
/* ------------------------------------------------------------------ */

const clean = (v) =>
  String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

export function sanitizeQuestion(input) {
  if (!input || typeof input !== "object") return { error: "Invalid question." };

  const question = clean(input.question);
  if (question.length < 5) return { error: "Question must be at least 5 characters." };
  if (question.length > 500) return { error: "Question must be 500 characters or fewer." };

  if (!Array.isArray(input.options)) return { error: "Options are required." };
  const options = input.options.map(clean);
  if (options.length < 2 || options.length > 6) return { error: "A question needs 2 to 6 options." };
  if (options.some((o) => !o)) return { error: "Options cannot be empty." };
  if (options.some((o) => o.length > 200)) return { error: "Each option must be 200 characters or fewer." };
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length)
    return { error: "Options must be different from each other." };

  if (input.answer === null || input.answer === undefined || input.answer === "")
    return { error: "Choose the correct answer." };
  const answer = Number(input.answer);
  if (!Number.isInteger(answer) || answer < 0 || answer >= options.length)
    return { error: "The correct answer must be one of the options." };

  const explanation = clean(input.explanation);
  if (explanation.length > 600) return { error: "Explanation must be 600 characters or fewer." };

  const category = clean(input.category) || "General";
  if (category.length > 40) return { error: "Category must be 40 characters or fewer." };

  const difficulty = DIFFICULTIES.includes(input.difficulty) ? input.difficulty : "Easy";

  const rawTime = input.timeLimit === undefined || input.timeLimit === "" ? 20 : Number(input.timeLimit);
  if (!Number.isInteger(rawTime) || rawTime < 5 || rawTime > 300)
    return { error: "Time limit must be a whole number from 5 to 300 seconds." };

  return { value: { question, options, answer, explanation, category, difficulty, timeLimit: rawTime } };
}

const newQuestionId = () => "q_" + crypto.randomBytes(5).toString("hex");

function loadQuestions() {
  const stored = readJson("questions.json", null);
  if (Array.isArray(stored)) {
    const valid = [];
    for (const q of stored) {
      const r = sanitizeQuestion(q);
      if (r.value) valid.push({ id: typeof q.id === "string" && q.id ? q.id : newQuestionId(), ...r.value });
    }
    return valid;
  }
  const seeded = DEFAULT_QUESTIONS.map((q, i) => ({ id: `q${i + 1}`, ...sanitizeQuestion(q).value }));
  writeJson("questions.json", seeded);
  return seeded;
}

let questions = loadQuestions();
const saveQuestions = () => writeJson("questions.json", questions);

export const getQuestions = () => questions.map((q) => ({ ...q, options: [...q.options] }));

export function addQuestion(input) {
  if (questions.length >= LIMITS.maxQuestions) return { status: 400, error: `Limit of ${LIMITS.maxQuestions} questions reached.` };
  const r = sanitizeQuestion(input);
  if (r.error) return { status: 400, error: r.error };
  const q = { id: newQuestionId(), ...r.value };
  questions.push(q);
  saveQuestions();
  return { question: q };
}

export function updateQuestion(id, input) {
  const i = questions.findIndex((q) => q.id === id);
  if (i < 0) return { status: 404, error: "Question not found." };
  const r = sanitizeQuestion(input);
  if (r.error) return { status: 400, error: r.error };
  questions[i] = { id, ...r.value };
  saveQuestions();
  return { question: questions[i] };
}

export function deleteQuestion(id) {
  const i = questions.findIndex((q) => q.id === id);
  if (i < 0) return { status: 404, error: "Question not found." };
  questions.splice(i, 1);
  saveQuestions();
  return { ok: true };
}

export function reorderQuestions(ids) {
  if (!Array.isArray(ids) || ids.length !== questions.length ||
      new Set(ids).size !== ids.length || !ids.every((id) => questions.some((q) => q.id === id)))
    return { status: 400, error: "Invalid question order." };
  questions = ids.map((id) => questions.find((q) => q.id === id));
  saveQuestions();
  return { ok: true };
}

export function importQuestions(list, replace) {
  if (!Array.isArray(list) || list.length === 0) return { status: 400, error: "Provide a non-empty list of questions." };
  const next = [];
  for (let i = 0; i < list.length; i++) {
    const r = sanitizeQuestion(list[i]);
    if (r.error) return { status: 400, error: `Question ${i + 1}: ${r.error}` };
    next.push({ id: newQuestionId(), ...r.value });
  }
  const merged = replace ? next : [...questions, ...next];
  if (merged.length > LIMITS.maxQuestions) return { status: 400, error: `Limit of ${LIMITS.maxQuestions} questions exceeded.` };
  questions = merged;
  saveQuestions();
  return { ok: true, count: next.length };
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

const settings = { autoReveal: true, ...(readJson("settings.json", {}) || {}) };
settings.autoReveal = settings.autoReveal !== false;

export const getSettings = () => ({ ...settings });
export function updateSettings(patch) {
  if (typeof patch?.autoReveal === "boolean") settings.autoReveal = patch.autoReveal;
  writeJson("settings.json", settings);
  events.emit("change");
  maybeAutoReveal();
  return getSettings();
}

/* ------------------------------------------------------------------ */
/* Players                                                             */
/* ------------------------------------------------------------------ */

const players = new Map(); // id -> player
let rankVersion = 0;
let rankCache = { version: -1, map: new Map(), sorted: [] };

const bumpRanks = () => { rankVersion++; };

const compare = (a, b) =>
  b.score - a.score || b.correct - a.correct || a.timeMs - b.timeMs || a.name.localeCompare(b.name);

function ranks() {
  if (rankCache.version !== rankVersion) {
    const sorted = [...players.values()].sort(compare);
    const map = new Map();
    sorted.forEach((p, i) => map.set(p.id, i + 1));
    rankCache = { version: rankVersion, map, sorted };
  }
  return rankCache;
}

const onlineCount = () => { let n = 0; for (const p of players.values()) if (p.conns > 0) n++; return n; };

export const hasPlayer = (id) => players.has(id);

export function joinPlayer(rawName, existingId) {
  if (existingId && players.has(existingId)) return { player: players.get(existingId) };

  const name = clean(rawName);
  if (name.length < 2) return { status: 400, error: "Enter a name with at least 2 characters." };
  if (name.length > 30) return { status: 400, error: "Name must be 30 characters or fewer." };

  const dup = [...players.values()].find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (dup) {
    // Allow a student whose phone refreshed or lost its saved session to reclaim an offline name.
    if (dup.conns === 0) return { player: dup };
    return { status: 409, error: "That name is already in use. Add your surname or a number." };
  }
  if (players.size >= LIMITS.maxPlayers) return { status: 503, error: "This game is full." };

  const player = {
    id: crypto.randomBytes(16).toString("hex"),
    name, score: 0, correct: 0, timeMs: 0, answers: {}, conns: 0, joinedAt: Date.now(),
  };
  players.set(player.id, player);
  bumpRanks();
  events.emit("soft");
  return { player };
}

export function removePlayer(id) {
  if (!players.delete(id)) return false;
  bumpRanks();
  events.emit("kick", id);
  events.emit("soft");
  maybeAutoReveal();
  return true;
}

/** Called by the stream layer as browser connections open/close. */
export function touchConn(id, delta) {
  const p = players.get(id);
  if (!p) return;
  p.conns = Math.max(0, p.conns + delta);
  events.emit("soft");
  maybeAutoReveal();
}

/* ------------------------------------------------------------------ */
/* Game state machine: lobby -> question <-> reveal -> finished        */
/* ------------------------------------------------------------------ */

const game = {
  id: 1,
  phase: "lobby",
  questions: [],   // snapshot taken at start; edits don't affect a running game
  index: -1,
  startedAt: 0,
  endsAt: 0,
  counts: [],
  timer: null,
};

const clearTimer = () => { if (game.timer) { clearTimeout(game.timer); game.timer = null; } };

function openQuestion(i) {
  clearTimer();
  game.index = i;
  game.phase = "question";
  const q = game.questions[i];
  game.startedAt = Date.now();
  game.endsAt = game.startedAt + q.timeLimit * 1000;
  game.counts = new Array(q.options.length).fill(0);
  game.timer = setTimeout(() => {
    if (game.phase === "question" && game.index === i) { closeQuestion(); events.emit("change"); }
  }, q.timeLimit * 1000 + 100);
  events.emit("change");
}

/** Scores the open question and moves to the reveal phase. Does not emit. */
function closeQuestion() {
  if (game.phase !== "question") return;
  clearTimer();
  const q = game.questions[game.index];
  const limitMs = q.timeLimit * 1000;
  game.counts = new Array(q.options.length).fill(0);
  for (const p of players.values()) {
    const a = p.answers[game.index];
    if (!a) continue;
    game.counts[a.choice]++;
    if (a.choice === q.answer) {
      const speed = 1 - Math.min(a.elapsed, limitMs) / limitMs;
      a.points = BASE_POINTS + Math.round(SPEED_POINTS * speed);
      p.score += a.points;
      p.correct += 1;
      p.timeMs += a.elapsed;
    } else {
      a.points = 0;
    }
  }
  game.phase = "reveal";
  bumpRanks();
}

function archiveGame() {
  const { sorted } = ranks();
  const history = readJson("results.json", []) || [];
  history.push({
    gameId: game.id,
    finishedAt: new Date().toISOString(),
    questionCount: game.questions.length,
    players: sorted.map((p, i) => ({ rank: i + 1, name: p.name, score: p.score, correct: p.correct })),
  });
  writeJson("results.json", history.slice(-50));
}

function maybeAutoReveal() {
  if (!settings.autoReveal || game.phase !== "question") return;
  const online = [...players.values()].filter((p) => p.conns > 0);
  if (online.length > 0 && online.every((p) => p.answers[game.index])) {
    closeQuestion();
    events.emit("change");
  }
}

export function startGame() {
  if (game.phase !== "lobby") return { status: 409, error: "A game is already running. Reset it first." };
  if (questions.length === 0) return { status: 400, error: "Add at least one question before starting." };
  game.questions = getQuestions();
  for (const p of players.values()) p.answers = {};
  openQuestion(0);
  return { ok: true };
}

export function revealNow() {
  if (game.phase !== "question") return { status: 409, error: "No question is open." };
  closeQuestion();
  events.emit("change");
  return { ok: true };
}

export function nextQuestion() {
  if (game.phase !== "reveal") return { status: 409, error: "Reveal the answer before moving on." };
  if (game.index + 1 < game.questions.length) openQuestion(game.index + 1);
  else finishGame();
  return { ok: true };
}

export function finishGame() {
  if (game.phase !== "question" && game.phase !== "reveal") return { status: 409, error: "No game is running." };
  if (game.phase === "question") closeQuestion();
  clearTimer();
  game.phase = "finished";
  bumpRanks();
  archiveGame();
  events.emit("change");
  return { ok: true };
}

export function resetGame({ clearPlayers = false } = {}) {
  clearTimer();
  game.id += 1;
  game.phase = "lobby";
  game.questions = [];
  game.index = -1;
  game.counts = [];
  if (clearPlayers) {
    for (const id of [...players.keys()]) { players.delete(id); events.emit("kick", id); }
  } else {
    for (const p of players.values()) { p.score = 0; p.correct = 0; p.timeMs = 0; p.answers = {}; }
  }
  bumpRanks();
  events.emit("change");
  return { ok: true };
}

export function submitAnswer(playerId, questionIndex, choice) {
  const p = players.get(playerId);
  if (!p) return { status: 404, error: "You are not in this game. Rejoin and try again." };
  if (game.phase !== "question") return { status: 409, error: "No question is open right now." };
  if (questionIndex !== game.index) return { status: 409, error: "That question has already closed." };
  const now = Date.now();
  if (now > game.endsAt + 750) return { status: 409, error: "Time is up for this question." };
  const q = game.questions[game.index];
  if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length)
    return { status: 400, error: "Invalid answer." };
  if (p.answers[game.index]) return { status: 409, error: "You already answered this question." };

  p.answers[game.index] = { choice, elapsed: Math.min(Math.max(now - game.startedAt, 0), q.timeLimit * 1000) };
  events.emit("soft");
  maybeAutoReveal();
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* State snapshots sent to clients                                     */
/* ------------------------------------------------------------------ */

const currentQuestion = () =>
  game.phase === "question" || game.phase === "reveal" ? game.questions[game.index] : null;

/** Fields identical for every student. Never includes the answer while a question is open. */
export function commonState() {
  const q = currentQuestion();
  const { sorted } = ranks();
  const base = {
    serverNow: Date.now(),
    phase: game.phase,
    gameId: game.id,
    totalQuestions: game.phase === "lobby" ? questions.length : game.questions.length,
    playersJoined: players.size,
    playersOnline: onlineCount(),
    leaderboard: sorted.slice(0, 20).map((p, i) => ({ rank: i + 1, name: p.name, score: p.score, correct: p.correct })),
  };
  if (q) {
    base.question = {
      index: game.index, category: q.category, difficulty: q.difficulty, text: q.question,
      options: q.options, timeLimit: q.timeLimit, startedAt: game.startedAt, endsAt: game.endsAt,
    };
    if (game.phase === "reveal") base.reveal = { answer: q.answer, explanation: q.explanation, counts: game.counts };
  }
  return base;
}

export function studentState(playerId, base = commonState()) {
  const p = players.get(playerId);
  if (!p) return { ...base, joined: false };
  const a = base.question ? p.answers[base.question.index] : undefined;
  const out = {
    ...base,
    joined: true,
    me: { name: p.name, score: p.score, correct: p.correct, rank: ranks().map.get(p.id) },
    myAnswer: a ? a.choice : null,
  };
  if (base.phase === "reveal") {
    const q = currentQuestion();
    out.myResult = a ? { correct: a.choice === q.answer, points: a.points || 0 } : { correct: false, points: 0, missed: true };
  }
  return out;
}

export function adminState() {
  const q = currentQuestion();
  const base = commonState();
  const { map } = ranks();
  const idx = game.index;

  let liveCounts = null;
  let answered = 0;
  if (q) {
    liveCounts = new Array(q.options.length).fill(0);
    for (const p of players.values()) {
      const a = p.answers[idx];
      if (a) { liveCounts[a.choice]++; answered++; }
    }
  }
  if (q) {
    base.question.answer = q.answer;
    base.question.explanation = q.explanation;
  }
  return {
    ...base,
    settings: getSettings(),
    bankSize: questions.length,
    answered,
    liveCounts,
    players: [...players.values()]
      .sort(compare)
      .map((p) => ({
        id: p.id, name: p.name, online: p.conns > 0, score: p.score, correct: p.correct, rank: map.get(p.id),
        answered: q ? Boolean(p.answers[idx]) : false,
      })),
  };
}

/* ------------------------------------------------------------------ */
/* CSV export                                                          */
/* ------------------------------------------------------------------ */

const csvCell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formulas
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function exportCsv() {
  const qs = game.questions;
  const head = ["Rank", "Name", "Score", "Correct", ...qs.map((_, i) => `Q${i + 1}`)];
  const rows = [head];
  const { sorted } = ranks();
  sorted.forEach((p, i) => {
    rows.push([
      i + 1, p.name, p.score, p.correct,
      ...qs.map((q, qi) => {
        const a = p.answers[qi];
        if (!a) return "No answer";
        return `${String.fromCharCode(65 + a.choice)} (${a.choice === q.answer ? "correct" : "wrong"})`;
      }),
    ]);
  });
  return "\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}
