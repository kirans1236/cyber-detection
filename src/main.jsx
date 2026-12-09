import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Shield } from "lucide-react";
import "./style.css";
import { api, loadPlayer, savePlayer, clearPlayer } from "./api.js";
import { useLiveState, useHashRoute, go } from "./live.js";
import { Home, GameRoom, LeaderboardPage } from "./Student.jsx";
import { AdminPage } from "./Admin.jsx";

function App() {
  const route = useHashRoute();
  const [player, setPlayer] = useState(loadPlayer);
  const [notice, setNotice] = useState("");

  const onKicked = useCallback(() => {
    clearPlayer(); setPlayer(null);
    setNotice("The host removed you from the quiz. You can join again.");
  }, []);
  const { state, forId, connected, clock } = useLiveState(player?.id || "", onKicked);

  // If the server no longer knows this student (for example after a restart), start over.
  useEffect(() => {
    if (player && state && forId === player.id && state.joined === false) {
      clearPlayer(); setPlayer(null);
      setNotice("The quiz was restarted on the server. Please join again.");
    }
  }, [state, forId, player]);

  async function join(name) {
    const r = await api("/join", { method: "POST", body: { name } });
    const p = { id: r.playerId, name: r.name };
    savePlayer(p); setPlayer(p); setNotice("");
    go("home");
  }
  async function leave() {
    if (!window.confirm("Leave the quiz? Your score will be removed.")) return;
    try { await api("/leave", { method: "POST", body: { playerId: player.id } }); } catch { /* offline: still leave locally */ }
    clearPlayer(); setPlayer(null);
  }

  const view = state && forId === (player?.id || "") ? state : null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" onClick={() => go("home")}>
          <div className="brandmark"><Shield size={22} /></div>
          <div><b>CYBER<span>DETECTIVE</span></b><small>LEARN · DETECT · DEFEND</small></div>
        </div>
        <nav>
          <button className={route === "home" ? "active" : ""} onClick={() => go("home")}>{player ? "Quiz" : "Home"}</button>
          <button className={route === "leaderboard" ? "active" : ""} onClick={() => go("leaderboard")}>Leaderboard</button>
          <button className={route === "admin" ? "active" : ""} onClick={() => go("admin")}>Admin</button>
        </nav>
        <div className="live"><i className={connected ? "" : "off"} /> {connected ? "LIVE" : "CONNECTING"}</div>
      </header>

      <main>
        {route === "admin" && <AdminPage />}
        {route === "leaderboard" && <LeaderboardPage state={view} meName={player?.name} />}
        {route === "home" && (player
          ? <GameRoom state={view} clock={clock} player={player} onLeave={leave} />
          : <Home state={view} notice={notice} onJoin={join} />)}
      </main>

      <footer>
        <div className="brand">
          <div className="brandmark"><Shield size={18} /></div>
          <div><b>CYBER<span>DETECTIVE</span></b><small>LEARN · DETECT · DEFEND</small></div>
        </div>
        <span>Build safer digital habits, one challenge at a time.</span>
        <span>© 2026 Cyber Detective</span>
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
