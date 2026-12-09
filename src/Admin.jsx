import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  LockKeyhole, ChevronRight, Users, Play, SkipForward, Eye, Flag, RotateCcw, Download, Trash2, Plus,
  Pencil, ArrowUp, ArrowDown, Upload, X, CheckCircle2, Clock3, UserX, Link2,
} from "lucide-react";
import { api, loadAdminToken, saveAdminToken } from "./api.js";
import { useRemaining } from "./live.js";

export function AdminPage() {
  const [token, setToken] = useState(loadAdminToken);
  const signOut = useCallback(() => { saveAdminToken(""); setToken(""); }, []);

  if (!token) return <AdminLogin onLogin={(t) => { saveAdminToken(t); setToken(t); }} />;
  return <AdminDashboard token={token} onSignOut={signOut} />;
}

/* ------------------------------------------------------------------ */

function AdminLogin({ onLogin }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const r = await api("/admin/login", { method: "POST", body: { password } });
      onLogin(r.token);
    } catch (err) { setError(err.message); setBusy(false); }
  }

  return (
    <section className="section page-section">
      <div className="eyebrow">EVENT CONTROL CENTRE</div>
      <h2>Admin dashboard</h2>
      <p>Run the live quiz, watch students in real time and edit the questions.</p>
      <form className="admin-login" onSubmit={submit}>
        <div className="setup-icon"><LockKeyhole size={22} /></div>
        <h3>Administrator access</h3>
        <p>Enter the admin password to continue.</p>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Admin password" autoComplete="current-password" />
        <button className="primary" type="submit" disabled={busy || !password}>Sign in <ChevronRight size={17} /></button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------ */

function useAdminStream(token, onAuthLost) {
  const [state, setState] = useState(null);
  const [connected, setConnected] = useState(false);
  const clock = useRef(0);
  const lostRef = useRef(onAuthLost);
  lostRef.current = onAuthLost;

  useEffect(() => {
    const es = new EventSource(`/api/admin/stream?token=${encodeURIComponent(token)}`);
    es.onopen = () => setConnected(true);
    es.onerror = async () => {
      setConnected(false);
      try { await api("/admin/ping", { token }); }
      catch (e) { if (e.status === 401) { es.close(); lostRef.current(); } }
    };
    es.addEventListener("state", (e) => {
      const d = JSON.parse(e.data);
      clock.current = d.serverNow - Date.now();
      setState(d);
      setConnected(true);
    });
    es.addEventListener("ping", (e) => { clock.current = JSON.parse(e.data).serverNow - Date.now(); });
    return () => es.close();
  }, [token]);

  return { state, setState, connected, clock };
}

function AdminDashboard({ token, onSignOut }) {
  const [tab, setTab] = useState("live");
  const { state, setState, connected, clock } = useAdminStream(token, onSignOut);

  async function logout() {
    try { await api("/admin/logout", { method: "POST", token }); } catch { /* already expired */ }
    onSignOut();
  }

  return (
    <section className="section page-section admin-page">
      <div className="admin-head">
        <div>
          <div className="eyebrow">EVENT CONTROL CENTRE</div>
          <h2>Admin dashboard</h2>
        </div>
        <div className="admin-head-right">
          <span className={`conn ${connected ? "on" : ""}`}><i /> {connected ? "Live" : "Reconnecting…"}</span>
          <button className="text-btn" onClick={logout}>Sign out</button>
        </div>
      </div>

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "live"} className={tab === "live" ? "active" : ""} onClick={() => setTab("live")}>Live quiz</button>
        <button role="tab" aria-selected={tab === "questions"} className={tab === "questions" ? "active" : ""} onClick={() => setTab("questions")}>Questions</button>
      </div>

      {!state ? <p>Loading…</p> : tab === "live"
        ? <LiveControl token={token} state={state} setState={setState} clock={clock} onAuthLost={onSignOut} />
        : <QuestionManager token={token} phase={state.phase} onAuthLost={onSignOut} />}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Live control                                                        */
/* ------------------------------------------------------------------ */

const phaseText = { lobby: "Lobby: waiting to start", question: "Question open", reveal: "Answer revealed", finished: "Quiz finished" };

function LiveControl({ token, state, setState, clock, onAuthLost }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const q = state.question;
  const remaining = useRemaining(state.phase === "question" ? q?.endsAt : 0, clock);
  const isLast = q && q.index + 1 >= state.totalQuestions;

  async function act(path, body = {}) {
    setBusy(true); setError("");
    try {
      const r = await api(path, { method: "POST", body, token });
      if (r?.state) setState(r.state);
    } catch (e) {
      if (e.status === 401) onAuthLost(); else setError(e.message);
    } finally { setBusy(false); }
  }

  async function removePlayer(p) {
    if (!window.confirm(`Remove ${p.name} from the quiz?`)) return;
    try { await api(`/admin/players/${p.id}`, { method: "DELETE", token }); }
    catch (e) { if (e.status === 401) onAuthLost(); else setError(e.message); }
  }

  const confirmThen = (msg, fn) => () => { if (window.confirm(msg)) fn(); };
  const counts = state.phase === "reveal" ? state.reveal?.counts : state.liveCounts;
  const totalVotes = (counts || []).reduce((a, b) => a + b, 0);
  const joinUrl = window.location.origin;

  return (
    <>
      <div className="admin-metrics">
        <div className={`metric phase ${state.phase}`}><span>STATUS</span><b>{phaseText[state.phase]}</b></div>
        <div className="metric"><span>STUDENTS ONLINE</span><b><Users size={18} /> {state.playersOnline} <small>of {state.playersJoined}</small></b></div>
        <div className="metric"><span>QUESTION</span><b>{q ? `${q.index + 1} / ${state.totalQuestions}` : `${state.totalQuestions} ready`}</b></div>
        <div className="metric">
          <span>{state.phase === "question" ? "TIME LEFT" : "ANSWERED"}</span>
          <b>
            {state.phase === "question" ? <><Clock3 size={18} /> {Math.ceil(remaining / 1000)}s <small>· {state.answered}/{state.playersOnline}</small></>
              : q ? `${state.answered} / ${state.playersJoined}` : "–"}
          </b>
        </div>
      </div>

      <div className="admin-controls">
        {state.phase === "lobby" && (
          <button className="primary" disabled={busy || state.bankSize === 0} onClick={() => act("/admin/game/start")}>
            <Play size={17} /> Start quiz for everyone
          </button>
        )}
        {state.phase === "question" && (
          <button className="primary" disabled={busy} onClick={() => act("/admin/game/reveal")}><Eye size={17} /> Reveal answer now</button>
        )}
        {state.phase === "reveal" && (
          <button className="primary" disabled={busy} onClick={() => act("/admin/game/next")}>
            <SkipForward size={17} /> {isLast ? "Show final results" : "Next question"}
          </button>
        )}
        {(state.phase === "question" || state.phase === "reveal") && (
          <button className="secondary" disabled={busy} onClick={confirmThen("End the quiz now and show final results?", () => act("/admin/game/finish"))}>
            <Flag size={16} /> End quiz
          </button>
        )}
        {state.phase === "finished" && (
          <button className="primary" disabled={busy} onClick={() => act("/admin/game/reset", { clearPlayers: false })}>
            <RotateCcw size={16} /> New quiz with the same students
          </button>
        )}
        {state.phase !== "lobby" && state.phase !== "finished" && (
          <button className="danger" disabled={busy} onClick={confirmThen("Cancel this quiz and discard all scores?", () => act("/admin/game/reset", { clearPlayers: false }))}>
            <RotateCcw size={16} /> Cancel and reset
          </button>
        )}
        <a className="secondary linkbtn" href={`/api/admin/export.csv?token=${encodeURIComponent(token)}`}><Download size={16} /> Download results (CSV)</a>
        {state.playersJoined > 0 && (
          <button className="danger" disabled={busy} onClick={confirmThen("Remove ALL students and reset the quiz?", () => act("/admin/game/reset", { clearPlayers: true }))}>
            <UserX size={16} /> Remove all students
          </button>
        )}
      </div>
      {state.phase === "lobby" && state.bankSize === 0 && <p className="error">Add at least one question in the Questions tab before starting.</p>}
      {error && <p className="error" role="alert">{error}</p>}

      <label className="toggle">
        <input type="checkbox" checked={state.settings.autoReveal}
          onChange={(e) => api("/admin/settings", { method: "POST", body: { autoReveal: e.target.checked }, token }).catch((er) => setError(er.message))} />
        Reveal the answer early when every online student has answered
      </label>

      <div className="admin-grid">
        <div className="panel">
          {!q ? (
            <>
              <h3>{state.phase === "finished" ? "Quiz finished" : "Ready to start"}</h3>
              <p className="muted">
                {state.phase === "finished"
                  ? "Download the results or start a new quiz."
                  : `${state.totalQuestions} questions are ready. Ask students to open the link below and enter their name.`}
              </p>
              <div className="joinlink"><Link2 size={16} /> <code>{joinUrl}</code></div>
            </>
          ) : (
            <>
              <div className="panel-meta"><span className="pill">{q.category}</span><span>{q.difficulty} · {q.timeLimit}s</span></div>
              <h3 className="q-text">{q.text}</h3>
              <div className="bars">
                {q.options.map((o, i) => {
                  const n = counts?.[i] ?? 0;
                  const w = totalVotes ? (n / totalVotes) * 100 : 0;
                  return (
                    <div key={i} className={`bar-row ${i === q.answer ? "right" : ""}`}>
                      <i style={{ width: `${w}%` }} />
                      <span className="option-letter">{String.fromCharCode(65 + i)}</span>
                      <span className="bar-text">{o}</span>
                      {i === q.answer && <CheckCircle2 size={17} className="answer-icon" />}
                      <b>{n}</b>
                    </div>
                  );
                })}
              </div>
              {q.explanation && <p className="muted">Explanation: {q.explanation}</p>}
              <p className="muted small">Only you can see the correct answer until it is revealed.</p>
            </>
          )}
        </div>

        <div className="panel">
          <h3>Students ({state.playersJoined})</h3>
          {state.players.length === 0 ? <p className="muted">No students yet. Share the link to get started.</p> : (
            <div className="plist">
              {state.players.map((p) => (
                <div className="prow" key={p.id}>
                  <span className="rank">#{p.rank}</span>
                  <span className={`dot ${p.online ? "on" : ""}`} title={p.online ? "Online" : "Offline"} />
                  <b className="pname">{p.name}</b>
                  {state.phase === "question" && <span className={`tick ${p.answered ? "yes" : ""}`}>{p.answered ? "Answered" : "Thinking"}</span>}
                  <strong>{p.score}</strong>
                  <button className="icon-btn" onClick={() => removePlayer(p)} aria-label={`Remove ${p.name}`}><X size={15} /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Question manager                                                    */
/* ------------------------------------------------------------------ */

const blankDraft = () => ({ id: null, question: "", options: ["", "", "", ""], answer: 0, explanation: "", category: "General", difficulty: "Easy", timeLimit: 20 });

function QuestionManager({ token, phase, onAuthLost }) {
  const [list, setList] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const [pendingImport, setPendingImport] = useState(null);
  const fileRef = useRef(null);

  const guard = useCallback((e) => { if (e.status === 401) onAuthLost(); else setError(e.message); }, [onAuthLost]);
  const load = useCallback(async () => {
    try { setList((await api("/admin/questions", { token })).questions); } catch (e) { guard(e); }
  }, [token, guard]);
  useEffect(() => { load(); }, [load]);

  async function remove(q) {
    if (!window.confirm("Delete this question?")) return;
    try { await api(`/admin/questions/${q.id}`, { method: "DELETE", token }); load(); } catch (e) { guard(e); }
  }
  async function move(i, dir) {
    const ids = list.map((q) => q.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setList(ids.map((id) => list.find((q) => q.id === id)));
    try { await api("/admin/questions/reorder", { method: "POST", body: { ids }, token }); } catch (e) { guard(e); load(); }
  }
  function exportJson() {
    const data = list.map(({ id, ...rest }) => rest);
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "cyber-detective-questions.json" });
    a.click();
    URL.revokeObjectURL(url);
  }
  async function pickFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError("");
    try {
      const parsed = JSON.parse(await file.text());
      const arr = Array.isArray(parsed) ? parsed : parsed.questions;
      if (!Array.isArray(arr) || arr.length === 0) throw new Error();
      setPendingImport(arr);
    } catch { setError("That file is not a valid question list. Use a JSON export from this page."); }
  }
  async function doImport(replace) {
    try {
      await api("/admin/questions/import", { method: "POST", body: { questions: pendingImport, replace }, token });
      setPendingImport(null); setError(""); load();
    } catch (e) { guard(e); }
  }

  if (!list) return <p>Loading questions…</p>;
  const running = phase === "question" || phase === "reveal";

  return (
    <>
      {running && <p className="notice">A quiz is running. Changes here apply from the next quiz, not the current one.</p>}
      <div className="admin-controls">
        <button className="primary" onClick={() => { setError(""); setDraft(blankDraft()); }}><Plus size={17} /> Add question</button>
        <button className="secondary" onClick={() => fileRef.current?.click()}><Upload size={16} /> Import JSON</button>
        <button className="secondary" onClick={exportJson} disabled={!list.length}><Download size={16} /> Export JSON</button>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={pickFile} />
      </div>

      {pendingImport && (
        <div className="panel import-box">
          <b>{pendingImport.length} questions found in the file.</b>
          <div className="admin-controls">
            <button className="primary" onClick={() => doImport(false)}>Add to my questions</button>
            <button className="danger" onClick={() => doImport(true)}>Replace all existing questions</button>
            <button className="text-btn" onClick={() => setPendingImport(null)}>Cancel</button>
          </div>
        </div>
      )}
      {error && !draft && <p className="error" role="alert">{error}</p>}

      {draft && <QuestionForm key={draft.id || "new"} initial={draft} categories={[...new Set(list.map((q) => q.category))]} token={token}
        onCancel={() => setDraft(null)} onSaved={() => { setDraft(null); load(); }} onAuthLost={onAuthLost} />}

      {list.length === 0 ? (
        <div className="panel"><p className="muted">No questions yet. Add one to get started.</p></div>
      ) : (
        <div className="qlist">
          {list.map((q, i) => (
            <div className="qitem" key={q.id}>
              <div className="qnum">{i + 1}</div>
              <div className="qbody">
                <div className="panel-meta"><span className="pill">{q.category}</span><span>{q.difficulty} · {q.timeLimit}s</span></div>
                <b>{q.question}</b>
                <ol className="qopts" type="A">
                  {q.options.map((o, k) => <li key={k} className={k === q.answer ? "right" : ""}>{o}{k === q.answer && <CheckCircle2 size={14} />}</li>)}
                </ol>
                {q.explanation && <p className="muted small">{q.explanation}</p>}
              </div>
              <div className="qactions">
                <button className="icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up"><ArrowUp size={16} /></button>
                <button className="icon-btn" onClick={() => move(i, 1)} disabled={i === list.length - 1} aria-label="Move down"><ArrowDown size={16} /></button>
                <button className="icon-btn" onClick={() => { setError(""); setDraft({ ...q }); }} aria-label="Edit"><Pencil size={16} /></button>
                <button className="icon-btn danger-i" onClick={() => remove(q)} aria-label="Delete"><Trash2 size={16} /></button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function QuestionForm({ initial, categories, token, onCancel, onSaved, onAuthLost }) {
  const [d, setD] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (patch) => setD((cur) => ({ ...cur, ...patch }));
  const setOption = (i, v) => set({ options: d.options.map((o, k) => (k === i ? v : o)) });
  const addOption = () => d.options.length < 6 && set({ options: [...d.options, ""] });
  const removeOption = (i) => {
    if (d.options.length <= 2) return;
    const options = d.options.filter((_, k) => k !== i);
    set({ options, answer: d.answer === i ? 0 : d.answer > i ? d.answer - 1 : d.answer });
  };

  async function save(e) {
    e.preventDefault();
    setBusy(true); setError("");
    const body = { question: d.question, options: d.options, answer: d.answer, explanation: d.explanation, category: d.category, difficulty: d.difficulty, timeLimit: Number(d.timeLimit) };
    try {
      if (d.id) await api(`/admin/questions/${d.id}`, { method: "PUT", body, token });
      else await api("/admin/questions", { method: "POST", body, token });
      onSaved();
    } catch (err) {
      if (err.status === 401) onAuthLost(); else { setError(err.message); setBusy(false); }
    }
  }

  return (
    <form className="panel qform" onSubmit={save}>
      <h3>{d.id ? "Edit question" : "New question"}</h3>
      <label>Question
        <textarea rows={3} value={d.question} onChange={(e) => set({ question: e.target.value })} maxLength={500} placeholder="Type the question students will see" />
      </label>

      <fieldset>
        <legend>Answer options (select the correct one)</legend>
        {d.options.map((o, i) => (
          <div className="optrow" key={i}>
            <input type="radio" name="correct" checked={d.answer === i} onChange={() => set({ answer: i })} aria-label={`Option ${String.fromCharCode(65 + i)} is correct`} />
            <span className="option-letter">{String.fromCharCode(65 + i)}</span>
            <input value={o} onChange={(e) => setOption(i, e.target.value)} maxLength={200} placeholder={`Option ${String.fromCharCode(65 + i)}`} />
            <button type="button" className="icon-btn" onClick={() => removeOption(i)} disabled={d.options.length <= 2} aria-label="Remove option"><X size={15} /></button>
          </div>
        ))}
        {d.options.length < 6 && <button type="button" className="text-btn" onClick={addOption}><Plus size={15} /> Add option</button>}
      </fieldset>

      <label>Explanation shown after the answer is revealed (optional)
        <textarea rows={2} value={d.explanation} onChange={(e) => set({ explanation: e.target.value })} maxLength={600} />
      </label>

      <div className="form3">
        <label>Category
          <input list="cats" value={d.category} onChange={(e) => set({ category: e.target.value })} maxLength={40} />
          <datalist id="cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
        </label>
        <label>Difficulty
          <select value={d.difficulty} onChange={(e) => set({ difficulty: e.target.value })}>
            <option>Easy</option><option>Medium</option><option>Hard</option>
          </select>
        </label>
        <label>Time limit (seconds)
          <input type="number" min={5} max={300} value={d.timeLimit} onChange={(e) => set({ timeLimit: e.target.value })} />
        </label>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      <div className="admin-controls">
        <button className="primary" type="submit" disabled={busy}>{d.id ? "Save changes" : "Add question"}</button>
        <button className="text-btn" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
