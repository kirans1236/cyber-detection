import fs from "fs";
import path from "path";
import crypto from "crypto";

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");

const QUESTIONS_FILE = path.join(DATA_DIR, "questions.json");
const PLAYERS_FILE = path.join(DATA_DIR, "players.json");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");

const BASE_POINTS = 500;

const LIMITS = {
  question: 1000,
  option: 300,
  explanation: 2000,
  category: 100,
  difficulty: 30,
  options: 8
};

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJson(file, fallback) {
  ensureDataDir();

  try {
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify(fallback, null, 2));
      return fallback;
    }

    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    console.error(`Error reading ${file}:`, error);
    return fallback;
  }
}

function writeJson(file, data) {
  ensureDataDir();
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function makeId() {
  return crypto.randomUUID();
}

function cleanString(value, maxLength) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function sanitizeQuestion(input) {
  const question = cleanString(input.question, LIMITS.question);

  const options = Array.isArray(input.options)
    ? input.options
        .slice(0, LIMITS.options)
        .map(option => cleanString(option, LIMITS.option))
    : [];

  const answer = Number(input.answer);

  if (!question) {
    throw new Error("Question is required");
  }

  if (options.length < 2) {
    throw new Error("At least two options are required");
  }

  if (options.some(option => !option)) {
    throw new Error("Options cannot be empty");
  }

  if (
    !Number.isInteger(answer) ||
    answer < 0 ||
    answer >= options.length
  ) {
    throw new Error("Invalid correct answer");
  }

  return {
    id: input.id || makeId(),
    question,
    options,
    answer,
    explanation: cleanString(input.explanation, LIMITS.explanation),
    category: cleanString(input.category || "General", LIMITS.category),
    difficulty: cleanString(input.difficulty || "Easy", LIMITS.difficulty)
  };
}

function getQuestions() {
  return readJson(QUESTIONS_FILE, []);
}

function saveQuestions(questions) {
  writeJson(QUESTIONS_FILE, questions);
}

function getPlayers() {
  return readJson(PLAYERS_FILE, []);
}

function savePlayers(players) {
  writeJson(PLAYERS_FILE, players);
}

function getSettings() {
  return readJson(SETTINGS_FILE, {
    autoReveal: true
  });
}

function saveSettings(settings) {
  writeJson(SETTINGS_FILE, settings);
}

let questions = getQuestions();
let players = getPlayers();
let settings = getSettings();

let io = null;

const game = {
  status: "waiting",
  currentIndex: -1,
  questionOpen: false,
  startedAt: 0,
  answers: {},
  revealed: false,
  finishedAt: null
};

function emit(event, data) {
  if (io) {
    io.emit(event, data);
  }
}

function getOnlinePlayers() {
  return players.filter(player => player.online);
}

function getLeaderboard() {
  return [...players]
    .sort((a, b) => {
      if (b.points !== a.points) {
        return b.points - a.points;
      }

      return a.timeMs - b.timeMs;
    })
    .map((player, index) => ({
      rank: index + 1,
      id: player.id,
      name: player.name,
      points: player.points,
      answered: player.answered,
      online: player.online
    }));
}

function getCurrentQuestion() {
  if (
    game.currentIndex < 0 ||
    game.currentIndex >= questions.length
  ) {
    return null;
  }

  return questions[game.currentIndex];
}

function commonState() {
  const question = getCurrentQuestion();

  return {
    status: game.status,
    questionOpen: game.questionOpen,
    revealed: game.revealed,

    question: question
      ? {
          index: game.currentIndex,
          category: question.category,
          difficulty: question.difficulty,
          text: question.question,
          options: question.options
        }
      : null,

    leaderboard: getLeaderboard(),

    totalQuestions: questions.length,
    currentQuestionNumber:
      game.currentIndex >= 0 ? game.currentIndex + 1 : 0,

    answeredCount: Object.keys(game.answers).length,
    totalPlayers: getOnlinePlayers().length
  };
}

function adminState() {
  const question = getCurrentQuestion();

  return {
    ...commonState(),

    question: question
      ? {
          ...commonState().question,
          answer: question.answer,
          explanation: question.explanation
        }
      : null,

    answers: Object.entries(game.answers).map(([playerId, answer]) => {
      const player = players.find(p => p.id === playerId);

      return {
        playerId,
        playerName: player?.name || "Unknown",
        selectedAnswer: answer.selectedAnswer,
        correct: answer.correct,
        points: answer.points
      };
    }),

    settings,
    questions: questions.map((question, index) => ({
      id: question.id,
      index,
      question: question.question,
      category: question.category,
      difficulty: question.difficulty,
      options: question.options,
      answer: question.answer,
      explanation: question.explanation
    }))
  };
}

function emitState() {
  emit("change", commonState());
  emit("leaderboard", getLeaderboard());
}

function emitAdminState() {
  emit("admin-change", adminState());
}

function resetGame() {
  game.status = "waiting";
  game.currentIndex = -1;
  game.questionOpen = false;
  game.startedAt = 0;
  game.answers = {};
  game.revealed = false;
  game.finishedAt = null;

  players = players.map(player => ({
    ...player,
    points: 0,
    answered: 0,
    timeMs: 0,
    online: player.online
  }));

  savePlayers(players);

  emitState();
  emitAdminState();
}

function addPlayer(name, socketId) {
  const cleanName = cleanString(name, 40);

  if (!cleanName) {
    throw new Error("Player name is required");
  }

  let player = players.find(
    p => p.name.toLowerCase() === cleanName.toLowerCase()
  );

  if (player) {
    player.online = true;
    player.socketId = socketId;
  } else {
    player = {
      id: makeId(),
      name: cleanName,
      socketId,
      points: 0,
      answered: 0,
      timeMs: 0,
      online: true
    };

    players.push(player);
  }

  savePlayers(players);

  emitState();
  emitAdminState();

  return player;
}

function disconnectPlayer(socketId) {
  const player = players.find(p => p.socketId === socketId);

  if (!player) return;

  player.online = false;
  player.socketId = null;

  savePlayers(players);

  emitState();
  emitAdminState();
}

function openQuestion(index) {
  if (index < 0 || index >= questions.length) {
    throw new Error("Invalid question index");
  }

  game.currentIndex = index;
  game.questionOpen = true;
  game.startedAt = Date.now();
  game.answers = {};
  game.revealed = false;
  game.status = "playing";

  emitState();
  emitAdminState();
}

function closeQuestion() {
  if (!game.questionOpen) return;

  const question = getCurrentQuestion();

  if (!question) return;

  game.questionOpen = false;

  for (const [playerId, answer] of Object.entries(game.answers)) {
    const player = players.find(p => p.id === playerId);

    if (!player) continue;

    if (answer.correct) {
      answer.points = BASE_POINTS;
      player.points += BASE_POINTS;
    } else {
      answer.points = 0;
    }

    player.answered += 1;
    player.timeMs += answer.elapsed;
  }

  savePlayers(players);

  game.revealed = true;

  emit("answer-reveal", {
    correctAnswer: question.answer,
    explanation: question.explanation,
    answers: game.answers
  });

  emitState();
  emitAdminState();
}

function maybeAutoReveal() {
  if (!settings.autoReveal) return;

  if (!game.questionOpen) return;

  const onlinePlayers = getOnlinePlayers();

  if (onlinePlayers.length === 0) return;

  const allAnswered = onlinePlayers.every(
    player => Boolean(game.answers[player.id])
  );

  if (allAnswered) {
    closeQuestion();
  }
}

function submitAnswer(playerId, selectedAnswer) {
  if (!game.questionOpen) {
    throw new Error("Question is not open");
  }

  const player = players.find(p => p.id === playerId);

  if (!player) {
    throw new Error("Player not found");
  }

  if (game.answers[playerId]) {
    throw new Error("You have already answered this question");
  }

  const question = getCurrentQuestion();

  if (!question) {
    throw new Error("No active question");
  }

  const selected = Number(selectedAnswer);

  if (
    !Number.isInteger(selected) ||
    selected < 0 ||
    selected >= question.options.length
  ) {
    throw new Error("Invalid option selected");
  }

  const correct = selected === question.answer;

  const elapsed = Math.max(Date.now() - game.startedAt, 0);

  game.answers[playerId] = {
    selectedAnswer: selected,
    correct,
    points: 0,
    elapsed
  };

  emit("player-answered", {
    playerId,
    playerName: player.name
  });

  emitState();
  emitAdminState();

  maybeAutoReveal();

  return {
    success: true,
    correct: game.revealed ? correct : undefined
  };
}

function nextQuestion() {
  if (game.questionOpen) {
    closeQuestion();
  }

  const nextIndex = game.currentIndex + 1;

  if (nextIndex >= questions.length) {
    finishGame();
    return;
  }

  openQuestion(nextIndex);
}

function finishGame() {
  game.questionOpen = false;
  game.status = "finished";
  game.finishedAt = Date.now();
  game.revealed = true;

  emit("game-finished", {
    leaderboard: getLeaderboard()
  });

  emitState();
  emitAdminState();
}

function startGame() {
  if (questions.length === 0) {
    throw new Error("Add questions before starting the game");
  }

  resetGame();
  openQuestion(0);
}

function setSettings(newSettings) {
  settings = {
    ...settings,
    ...newSettings
  };

  saveSettings(settings);

  emitAdminState();
}

function addQuestion(input) {
  const question = sanitizeQuestion(input);

  questions.push(question);
  saveQuestions(questions);

  emitAdminState();

  return question;
}

function updateQuestion(id, input) {
  const index = questions.findIndex(q => q.id === id);

  if (index === -1) {
    throw new Error("Question not found");
  }

  questions[index] = sanitizeQuestion({
    ...input,
    id
  });

  saveQuestions(questions);

  emitAdminState();

  return questions[index];
}

function deleteQuestion(id) {
  questions = questions.filter(q => q.id !== id);

  saveQuestions(questions);

  emitAdminState();
}

function reorderQuestions(order) {
  if (!Array.isArray(order)) {
    throw new Error("Invalid question order");
  }

  const reordered = [];

  for (const id of order) {
    const question = questions.find(q => q.id === id);

    if (question) {
      reordered.push(question);
    }
  }

  for (const question of questions) {
    if (!reordered.some(q => q.id === question.id)) {
      reordered.push(question);
    }
  }

  questions = reordered;

  saveQuestions(questions);

  emitAdminState();
}

function importQuestions(input) {
  if (!Array.isArray(input)) {
    throw new Error("Questions must be an array");
  }

  const imported = input.map(sanitizeQuestion);

  questions.push(...imported);

  saveQuestions(questions);

  emitAdminState();

  return imported.length;
}

function replaceQuestions(input) {
  if (!Array.isArray(input)) {
    throw new Error("Questions must be an array");
  }

  questions = input.map(sanitizeQuestion);

  saveQuestions(questions);

  emitAdminState();

  return questions.length;
}

function exportQuestions() {
  return questions;
}

function removePlayer(playerId) {
  players = players.filter(p => p.id !== playerId);

  delete game.answers[playerId];

  savePlayers(players);

  emitState();
  emitAdminState();
}

function clearPlayers() {
  players = [];

  savePlayers(players);

  game.answers = {};

  emitState();
  emitAdminState();
}

function exportResultsCsv() {
  const leaderboard = getLeaderboard();

  const headers = [
    "Rank",
    "Name",
    "Points",
    "Answered",
    "Online"
  ];

  const rows = leaderboard.map(player => [
    player.rank,
    player.name,
    player.points,
    player.answered,
    player.online ? "Yes" : "No"
  ]);

  return [
    headers.join(","),
    ...rows.map(row =>
      row.map(value =>
        `"${String(value).replaceAll('"', '""')}"`
      ).join(",")
    )
  ].join("\n");
}

function getPlayerState(playerId) {
  const player = players.find(p => p.id === playerId);

  if (!player) {
    return null;
  }

  return {
    player,
    ...commonState(),

    hasAnswered: Boolean(game.answers[playerId]),

    selectedAnswer: game.answers[playerId]?.selectedAnswer ?? null
  };
}

function initialize(socketServer) {
  io = socketServer;

  return {
    getState: commonState,
    getAdminState: adminState,

    addPlayer,
    disconnectPlayer,
    submitAnswer,

    startGame,
    openQuestion,
    closeQuestion,
    nextQuestion,
    finishGame,
    resetGame,

    setSettings,

    addQuestion,
    updateQuestion,
    deleteQuestion,
    reorderQuestions,
    importQuestions,
    replaceQuestions,
    exportQuestions,

    removePlayer,
    clearPlayers,

    getLeaderboard,
    getPlayerState,
    exportResultsCsv
  };
}

export {
  initialize,
  commonState,
  adminState,
  getLeaderboard
};