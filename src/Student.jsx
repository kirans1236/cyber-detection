import React, { useRef, useState } from "react";
import { Radar, Shield, ArrowRight, CheckCircle2, XCircle, Clock3, Trophy, Medal, LockKeyhole, Users, Zap } from "lucide-react";
import { api } from "./api.js";
import { useRemaining } from "./live.js";

const statusLabel = { lobby: "Waiting to start", question: "Live now", reveal: "Live now", finished: "Finished" };
const medals = ["🥇", "🥈", "🥉"];

/* ------------------------------------------------------------------ */
/* Home: hero + join                                                   */
/* ------------------------------------------------------------------ */

export function Home({ state, notice, onJoin }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try { await onJoin(name); }
    catch (err) { setError(err.message); setBusy(false); }
  }

  const live = state && (state.phase === "question" || state.phase === "reveal");

  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow"><Radar size={15} /> LIVE CYBER AWARENESS QUIZ</div>
          <h1>Think like a<br /><em>detective.</em><br />Defend like a pro.</h1>
          <p>Join the quiz with everyone in the room. The host sends each question to all players at once, so answer fast and climb the leaderboard.</p>
          <button className="primary big" onClick={() => document.getElementById("play")?.scrollIntoView({ behavior: "smooth" })}>
            Join the quiz <ArrowRight size={18} />
          </button>
          <div className="hero-meta">
            <span><CheckCircle2 size={15} /> Beginner friendly</span>
            <span><Clock3 size={15} /> About 10 minutes</span>
          </div>
        </div>
        <div className="hero-art">
          <div className="orb orb1" /><div className="orb orb2" />
          <div className="radar">
            <div className="radar-ring r1" /><div className="radar-ring r2" /><div className="radar-ring r3" />
            <div className="radar-sweep" />
            <div className="radar-center"><Shield size={54} /></div>
            <span className="ping p1" /><span className="ping p2" /><span className="ping p3" />
          </div>
          <div className="float-card"><span className="dotgreen" /> THREAT SCANNER <b>ACTIVE</b></div>
          <div className="float-score"><Trophy size={17} /> <span>TOP DETECTIVE<br /><b>Could be you.</b></span></div>
        </div>
      </section>

      <section className="stats three">
        <div><b>{state?.totalQuestions ?? "–"}</b><span>QUESTIONS</span></div>
        <div><b>{state?.playersOnline ?? "–"}</b><span>PLAYERS ONLINE</span></div>
        <div><b className="small-stat">{state ? statusLabel[state.phase] : "Connecting"}</b><span>QUIZ STATUS</span></div>
      </section>

      <section className="section" id="play">
        <div className="eyebrow">YOUR MISSION STARTS HERE</div>
        <h2>Join the live quiz</h2>
        <p>Enter your name, then wait for the host to start. Your screen updates by itself.</p>

        <form className="setup join-card" onSubmit={submit}>
          <div className="setup-title">
            <div className="setup-icon"><Zap size={21} /></div>
            <div><h3>Detective briefing</h3><p>Pick a name that others can recognise.</p></div>
          </div>
          {notice && <p className="notice">{notice}</p>}
          {live && <p className="notice">A quiz is live right now. You will join at the current question.</p>}
          <div className="join-row">
            <label>
              Your name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Enter your name" maxLength={30} autoComplete="nickname" />
            </label>
            <button className="primary" type="submit" disabled={busy || name.trim().length < 2}>
              {busy ? "Joining…" : "Join the quiz"} <ArrowRight size={18} />
            </button>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="setup-bottom"><span><LockKeyhole size={15} /> Your name and score appear on the leaderboard.</span></div>
        </form>
      </section>

      <section className="how">
        <h2>How it works</h2>
        <div className="steps">
          <div><span>01</span><b>Enter your name</b><p>Join from your phone or laptop. No account needed.</p></div>
          <div><span>02</span><b>Answer together</b><p>Everyone sees the same question at the same time. Faster correct answers score more.</p></div>
          <div><span>03</span><b>Learn and climb</b><p>See the right answer and an explanation after every question, then check your rank.</p></div>
        </div>
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Game room                                                           */
/* ------------------------------------------------------------------ */

export function GameRoom({ state, clock, player, onLeave }) {
  if (!state || !state.joined) {
    return <section className="room"><div className="room-card"><p>Connecting to the quiz…</p></div></section>;
  }
  if (state.phase === "question" || state.phase === "reveal") {
    return <QuestionScreen key={`${state.gameId}:${state.question.index}`} state={state} clock={clock} player={player} onLeave={onLeave} />;
  }
  if (state.phase === "finished") return <FinishedScreen state={state} onLeave={onLeave} />;
  return <LobbyScreen state={state} onLeave={onLeave} />;
}

function LobbyScreen({ state, onLeave }) {
  return (
    <section className="room">
      <div className="room-card lobby">
        <div className="lobby-radar"><Radar size={34} /></div>
        <h2>You’re in, {state.me.name}</h2>
        <p>Waiting for the host to start the quiz. This screen changes by itself when the first question is ready.</p>
        <div className="lobby-stats">
          <span><Users size={15} /> {state.playersOnline} online</span>
          <span><Zap size={15} /> {state.totalQuestions} questions</span>
        </div>
        <button className="text-btn" onClick={onLeave}>Leave quiz</button>
      </div>
    </section>
  );
}

function QuestionScreen({ state, clock, player, onLeave }) {
  const q = state.question;
  const isReveal = state.phase === "reveal";
  const remaining = useRemaining(q.endsAt, clock);
  const [picked, setPicked] = useState(null);
  const [error, setError] = useState("");
  const sent = useRef(false);

  const myChoice = state.myAnswer ?? picked;
  const timeUp = remaining <= 0;
  const locked = isReveal || myChoice !== null || timeUp;
  const seconds = Math.ceil(remaining / 1000);
  const pct = Math.min(100, (remaining / (q.timeLimit * 1000)) * 100);
  const counts = state.reveal?.counts || [];
  const totalVotes = counts.reduce((a, b) => a + b, 0);

  async function choose(i) {
    if (locked || sent.current) return;
    sent.current = true;
    setError("");
    setPicked(i);
    try {
      await api("/answer", { method: "POST", body: { playerId: player.id, questionIndex: q.index, choice: i } });
    } catch (e) {
      if (e.status === 409 && /already/i.test(e.message)) return; // first tap went through
      sent.current = false;
      setPicked(null);
      setError(e.message);
    }
  }

  let message;
  if (isReveal) message = "Waiting for the host to continue…";
  else if (myChoice !== null) message = "Answer locked in. Waiting for the timer to finish…";
  else if (timeUp) message = "Time’s up. Waiting for the host to reveal the answer…";
  else message = "Choose one answer";

  return (
    <section className="quiz-wrap">
      <div className="quiz-top">
        <button className="text-btn" onClick={onLeave}>Leave quiz</button>
        <span className="pill">{q.category}</span>
        <span className="quiz-count">QUESTION {q.index + 1} / {state.totalQuestions}</span>
      </div>
      <div className={`progress timer ${!isReveal && seconds <= 5 ? "urgent" : ""}`} aria-hidden="true">
        <i style={{ width: `${isReveal ? 0 : pct}%` }} />
      </div>

      <div className="quiz-card">
        <div className="question-meta">
          <span>{q.difficulty.toUpperCase()} LEVEL</span>
          <span><Clock3 size={14} /> {isReveal ? "TIME’S UP" : `${seconds}s LEFT`}</span>
        </div>
        <h2>{q.text}</h2>

        <div className="options" role="group" aria-label="Answer options">
          {q.options.map((o, i) => {
            const cls = ["option"];
            if (isReveal) {
              if (i === state.reveal.answer) cls.push("correct");
              else if (i === myChoice) cls.push("wrong");
            } else if (i === myChoice) cls.push("selected");
            const share = totalVotes ? (counts[i] / totalVotes) * 100 : 0;
            return (
              <button key={i} className={cls.join(" ")} disabled={locked} onClick={() => choose(i)}>
                {isReveal && <i className="optbar" style={{ width: `${share}%` }} />}
                <span className="option-letter">{String.fromCharCode(65 + i)}</span>
                <span className="option-text">{o}</span>
                {isReveal && <span className="opt-count">{counts[i]}</span>}
                {isReveal && i === state.reveal.answer && <CheckCircle2 size={19} className="answer-icon" />}
                {isReveal && i === myChoice && i !== state.reveal.answer && <XCircle size={19} className="answer-icon" />}
              </button>
            );
          })}
        </div>

        {error && <p className="error" role="alert">{error}</p>}

        {isReveal && (
          <div className={`explanation ${state.myResult.correct ? "good" : "bad"}`}>
            <b>
              {state.myResult.correct ? `Correct! +${state.myResult.points} points`
                : state.myResult.missed ? "No answer recorded." : "Not quite. Here’s the clue."}
            </b>
            {state.reveal.explanation && <p>{state.reveal.explanation}</p>}
          </div>
        )}

        <div className="quiz-footer">
          <span>{message}</span>
          <span className="score-chip">{state.me.score} pts · rank #{state.me.rank}</span>
        </div>
      </div>

      {isReveal && state.leaderboard.length > 0 && (
        <div className="table-card mini-board">
          <div className="table-title"><Trophy size={18} /> TOP 5 <span>AFTER THIS QUESTION</span></div>
          <LeaderRows rows={state.leaderboard.slice(0, 5)} meName={state.me.name} />
        </div>
      )}
    </section>
  );
}

function FinishedScreen({ state, onLeave }) {
  const { me } = state;
  return (
    <section className="result-wrap">
      <div className="result-card">
        <div className="result-medal"><Trophy size={38} /></div>
        <div className="eyebrow center">QUIZ COMPLETE</div>
        <h2>Well done, {me.name}!</h2>
        <div className="score-circle"><strong>{me.correct}</strong><span>OF {state.totalQuestions} CORRECT</span></div>
        <h3>Rank #{me.rank} of {state.playersJoined} · {me.score} points</h3>
        <p className="result-note">The host will start a new quiz when everyone is ready.</p>
        <div className="table-card embedded">
          <LeaderRows rows={state.leaderboard.slice(0, 10)} meName={me.name} />
        </div>
        <div className="result-actions">
          <button className="secondary" onClick={onLeave}>Leave quiz</button>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Leaderboard                                                         */
/* ------------------------------------------------------------------ */

function LeaderRows({ rows, meName }) {
  return (
    <div className="score-table">
      <div className="lb-row table-head"><span>RANK</span><span>DETECTIVE</span><span>CORRECT</span><span>SCORE</span></div>
      {rows.map((s) => (
        <div className={`lb-row ${s.name === meName ? "me" : ""}`} key={`${s.rank}-${s.name}`}>
          <span className={`rank rank${s.rank}`}>{s.rank <= 3 ? medals[s.rank - 1] : `#${s.rank}`}</span>
          <b>{s.name}</b>
          <span>{s.correct}</span>
          <strong>{s.score}</strong>
        </div>
      ))}
    </div>
  );
}

export function LeaderboardPage({ state, meName }) {
  const rows = (state?.leaderboard || []).filter((r) => r.score > 0 || state?.phase !== "lobby");
  return (
    <section className="section page-section">
      <div className="eyebrow">THE TOP INVESTIGATORS</div>
      <h2>Leaderboard</h2>
      <p>Standings update after every question.</p>
      <div className="table-card">
        <div className="table-title"><Trophy size={20} /> TOP DETECTIVES <span>LIVE SCORES</span></div>
        {rows.length === 0 ? (
          <div className="empty"><Medal size={36} /><b>No scores yet</b><p>Scores appear here once the quiz is under way.</p></div>
        ) : (
          <LeaderRows rows={rows} meName={meName} />
        )}
      </div>
    </section>
  );
}
