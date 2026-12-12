/**
 * 自己写: the smallest whole game of each kind, for someone who writes the code
 * by hand. Each one runs as it is (rooms, AI seats, the end screen), so the
 * creator starts from a game that works and changes it, instead of from a
 * blank file and the docs.
 *
 * - turn-based: 抢 21 (rules.js on the game server + index.tsx drawing the table)
 * - realtime:   抢星星 (game.ts run by the server and every browser + index.tsx drawing it)
 */

export type StarterKind = "turns" | "realtime";
type Lang = "zh" | "en";

export interface StarterGame {
  files: Record<string, string>;
  /** The file to open first. */
  open: string;
  /** What the card's multiplayer setting names. */
  setting: { rulesFile: string; realtimeFile: null } | { realtimeFile: string; rulesFile: null };
}

/** A card's index.tsx that is still the platform's plain chat. */
export function isDefaultIndex(code: string | undefined): boolean {
  if (!code) return true;
  return /^export\s+default\s+function\s+\w+\s*\(\s*\)\s*\{\s*return\s*<Chat\s*\/>\s*;?\s*\}\s*$/.test(code.trim());
}

const TEXT = {
  zh: {
    turnsTitle: "抢 21",
    turnsRule: "轮流加 1、2 或 3，谁把总数加到 21 谁赢",
    yourTurn: "轮到你了",
    theirTurn: (n: string) => `等 ${n}`,
    added: (n: string, k: number) => `${n} 加了 ${k}`,
    won: (n: string) => `${n} 赢了`,
    starsTitle: "抢星星",
    starsRule: "方向键或 WASD 移动，先吃到 10 颗星星的人赢",
    summary: "先加到 21",
  },
  en: {
    turnsTitle: "Race to 21",
    turnsRule: "Take turns adding 1, 2 or 3. Whoever makes it 21 wins",
    yourTurn: "Your turn",
    theirTurn: (n: string) => `${n}'s turn`,
    added: (n: string, k: number) => `${n} added ${k}`,
    won: (n: string) => `${n} won`,
    starsTitle: "Star Grab",
    starsRule: "Arrow keys or WASD to move. First to 10 stars wins",
    summary: "Reached 21 first",
  },
};

function turnsRules(lang: Lang): string {
  const x = TEXT[lang];
  const c = lang === "zh"
    ? {
      head: `// ${x.turnsTitle}：${x.turnsRule}。\n// 这个文件在游戏服务器上跑，是唯一的裁判：每个人只看到 view() 给他的东西，\n// AI 座位由服务器上的 AI 按 legal() 和 aiPrompt() 出手。改完点上面的「检查」。\n// 完整写法见「代码文档」。`,
      setup: "// 开局：seats 是座位顺序 [{ id, name, ai }]，返回的 state 必须是普通 JSON",
      turn: "// 现在轮到谁（可以同时好几个人）。返回 null = 游戏结束",
      legal: "// 这个座位现在能走的步：AI 座位只会从这里选",
      apply: "// 有人出手：先验证，再返回新的 state。别人发什么都可能发来，验证不过就返回 { error }",
      timeout: "// 超时（或 AI 出错）时替这个座位走的一步",
      view: "// 这个座位能看到的东西（seat 是 null = 观战的人）",
      result: "// 结束后谁赢：平台的结算页会显示",
      ai: "// 给 AI 座位的玩法说明",
    }
    : {
      head: `// ${x.turnsTitle}: ${x.turnsRule}.\n// This file runs on the game server and is the only judge: each seat sees only what\n// view() gives it, and AI seats are played by the server's AI from legal() and aiPrompt().\n// Press Check above after a change. The full reference is under Code docs.`,
      setup: "// The start: seats in order [{ id, name, ai }]; the state must be plain JSON",
      turn: "// Who moves now (several seats may). null = the game is over",
      legal: "// The moves this seat has now: an AI seat only picks from these",
      apply: "// Someone moved: validate it, then return the new state. Anything can be sent; refuse with { error }",
      timeout: "// The move made for a seat whose time ran out (or whose AI failed)",
      view: "// What this seat may see (seat null = someone watching)",
      result: "// Who won, once it is over: the platform's end screen shows it",
      ai: "// How an AI seat should play",
    };
  return `${c.head}

module.exports = {
  minSeats: 2,
  maxSeats: 6,

  ${c.setup}
  setup(seats) {
    return { total: 0, target: 21, seats: seats.map((s) => ({ id: s.id, name: s.name })), turn: 0, last: null, winner: null };
  },

  ${c.turn}
  turn(state) {
    if (state.winner) return null;
    return { seats: [state.seats[state.turn].id], deadlineMs: 30000 };
  },

  ${c.legal}
  legal(state, seat) {
    if (state.winner || state.seats[state.turn].id !== seat) return [];
    return [1, 2, 3].filter((n) => state.total + n <= state.target);
  },

  ${c.apply}
  apply(state, seat, action) {
    if (state.winner) return { error: "game-over" };
    if (state.seats[state.turn].id !== seat) return { error: "not-your-turn" };
    if (![1, 2, 3].includes(action) || state.total + action > state.target) return { error: "bad-move" };
    const total = state.total + action;
    const next = { ...state, total, last: { seat, add: action } };
    if (total === state.target) next.winner = seat;
    else next.turn = (state.turn + 1) % state.seats.length;
    return { state: next, events: [{ name: "added", body: { seat, add: action, total } }] };
  },

  ${c.timeout}
  timeout(state) {
    return state.total + 1 <= state.target ? 1 : null;
  },

  ${c.view}
  view(state) {
    return { total: state.total, target: state.target, seats: state.seats, turn: state.seats[state.turn].id, last: state.last, winner: state.winner };
  },

  ${c.result}
  result(state) {
    return state.winner ? { winners: [state.winner], summary: ${JSON.stringify(x.summary)} } : null;
  },

  ${c.ai}
  aiPrompt() {
    return "Players take turns adding 1, 2 or 3 to the total; whoever makes it exactly 21 wins. view.total is the total now. Reply with the number to add. Good play: leave the total at 17, 13, 9, 5 or 1 after your move whenever you can.";
  },
};
`;
}

function turnsView(lang: Lang): string {
  const x = TEXT[lang];
  return `// ${lang === "zh" ? "游戏画面：从 api.room.onFrame 拿到桌面，用 api.room.act(步) 出手。等人、加 AI、开始、结算由平台的房间负责。" : "The table: api.room.onFrame gives what this player sees, api.room.act(move) moves. The platform's room does the waiting, AI seats, start and end screen."}

export default function Card() {
  const api = useYumina();
  const [table, setTable] = React.useState(null);
  const [error, setError] = React.useState("");
  React.useEffect(() => api.room.onFrame((f) => {
    if (f.t === "snap") setTable(f.body);
  }), []);

  const v = table && table.view;
  const name = (id) => ((table && table.seats.find((s) => s.id === id)) || {}).name || "";
  const mine = !!(table && table.turn && table.turn.seats.includes(table.you));
  const play = async (n) => {
    setError("");
    const r = await api.room.act(n);
    if (r && r.ok === false) setError((r.body && r.body.reason) || "");
  };

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 22, padding: 24, background: "radial-gradient(circle at 50% 35%, #2b2140, #0e0b16)", color: "#f3ecff", fontFamily: "system-ui, sans-serif" }}>
      <div style={{ fontSize: 15, opacity: 0.65 }}>${x.turnsTitle} · ${x.turnsRule}</div>
      <div style={{ fontSize: 120, fontWeight: 800, lineHeight: 1, color: v && v.winner ? "#ffd166" : "#fff" }}>{v ? v.total : 0}<span style={{ fontSize: 32, opacity: 0.4 }}> / 21</span></div>
      <div style={{ minHeight: 22, fontSize: 16 }}>
        {v && (v.winner ? ${lang === "zh" ? "`${name(v.winner)} 赢了`" : "`${name(v.winner)} won`"} : mine ? "${x.yourTurn}" : ${lang === "zh" ? "`等 ${name(v.turn)}`" : "`${name(v.turn)}'s turn`"})}
      </div>
      <div style={{ display: "flex", gap: 12 }}>
        {[1, 2, 3].map((n) => (
          <button key={n} disabled={!mine || !v || v.total + n > 21} onClick={() => play(n)}
            style={{ width: 84, height: 64, borderRadius: 16, border: "none", fontSize: 26, fontWeight: 700, cursor: "pointer", background: mine ? "#ffd166" : "rgba(255,255,255,0.08)", color: mine ? "#2b2140" : "rgba(255,255,255,0.35)" }}>
            +{n}
          </button>
        ))}
      </div>
      <div style={{ minHeight: 20, fontSize: 14, opacity: 0.7 }}>
        {error || (v && v.last ? ${lang === "zh" ? "`${name(v.last.seat)} 加了 ${v.last.add}`" : "`${name(v.last.seat)} added ${v.last.add}`"} : "")}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
        {(v ? v.seats : []).map((s) => (
          <span key={s.id} style={{ padding: "4px 12px", borderRadius: 99, fontSize: 13, background: v.turn === s.id && !v.winner ? "rgba(255,209,102,0.25)" : "rgba(255,255,255,0.06)" }}>
            {s.name}{s.id === table.you ? " ★" : ""}
          </span>
        ))}
      </div>
    </div>
  );
}
`;
}

function starsGame(lang: Lang): string {
  const x = TEXT[lang];
  const head = lang === "zh"
    ? `// ${x.starsTitle}：${x.starsRule}。\n// 这个文件同时在游戏服务器和每个人的浏览器里跑，所以必须是纯的：\n// 不碰 DOM、不用 api、不用 Date.now()，游戏记的所有东西都放在 state 里。\n// 改完点上面的「检查」。完整写法见「代码文档」。`
    : `// ${x.starsTitle}: ${x.starsRule}.\n// This file runs on the game server and in every player's browser, so it must be pure:\n// no DOM, no api, no Date.now(); everything the game remembers lives in state.\n// Press Check above after a change. The full reference is under Code docs.`;
  return `${head}

export const config = { tickRate: 30, smooth: ["x", "y"] };

const W = 800;
const H = 500;
const SPEED = 240;
const GOAL = 10;

function place(random: () => number) {
  return { x: 40 + random() * (W - 80), y: 40 + random() * (H - 80) };
}

export function setup({ players, random }) {
  const p = {};
  players.forEach((pl, i) => {
    p[pl.id] = { x: 120 + (i % 4) * 180, y: 140 + Math.floor(i / 4) * 220, score: 0, name: pl.name, color: i };
  });
  return { p, star: place(random), goal: GOAL, joined: players.length };
}

export function step(state, inputs, { dt, random, emit }) {
  for (const id in state.p) {
    const me = state.p[id];
    const inp = inputs[id] || {};
    const dx = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    const dy = (inp.down ? 1 : 0) - (inp.up ? 1 : 0);
    const len = Math.hypot(dx, dy) || 1;
    me.x = Math.max(16, Math.min(W - 16, me.x + (dx / len) * SPEED * dt));
    me.y = Math.max(16, Math.min(H - 16, me.y + (dy / len) * SPEED * dt));
    if (Math.hypot(me.x - state.star.x, me.y - state.star.y) < 30) {
      me.score++;
      state.star = place(random);
      emit("star", { id });
    }
  }
}

export function join(state, player) {
  state.p[player.id] = { x: W / 2, y: H / 2, score: 0, name: player.name, color: state.joined++ };
}

export function leave(state, player) {
  delete state.p[player.id];
}

export function result(state) {
  const winner = Object.keys(state.p).find((id) => state.p[id].score >= state.goal);
  if (!winner) return null;
  return { winners: [winner], scores: Object.fromEntries(Object.entries(state.p).map(([id, me]) => [id, (me as { score: number }).score])) };
}

${lang === "zh" ? "// AI 座位：房主的浏览器每秒问它 20 次「现在按什么键」，它朝星星走，带一点随机" : "// An AI seat: the host's browser asks it 20 times a second what it holds; it heads for the star, a little unsteadily"}
export function bot(state, id, { random }) {
  const me = state.p[id];
  if (!me) return {};
  const wobble = (random() - 0.5) * 40;
  return {
    left: state.star.x < me.x - 8 + wobble,
    right: state.star.x > me.x + 8 + wobble,
    up: state.star.y < me.y - 8 - wobble,
    down: state.star.y > me.y + 8 - wobble,
  };
}
`;
}

function starsView(lang: Lang): string {
  const x = TEXT[lang];
  return `// ${lang === "zh" ? "游戏画面：rt.input() 说按着什么键，每一帧从 rt.state() 画。等人、加 AI、开始、结算由平台的房间负责。" : "The screen: rt.input() says what is held, every frame draws rt.state(). The platform's room does the waiting, AI seats, start and end screen."}
import * as game from "./game";

const COLORS = ["#ffd166", "#06d6a0", "#4cc9f0", "#f72585", "#b5179e", "#fb8500", "#90be6d", "#e0e0e0"];
const KEYS = { ArrowUp: "up", KeyW: "up", ArrowDown: "down", KeyS: "down", ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right" };

export default function Card() {
  const api = useYumina();
  const rt = api.room.realtime("game.ts", game);
  const canvas = React.useRef(null);
  const held = React.useRef({ up: false, down: false, left: false, right: false });

  const set = (key, down) => {
    if (held.current[key] === down) return;
    held.current = { ...held.current, [key]: down };
    rt.input(held.current);
  };

  React.useEffect(() => {
    const onDown = (e) => { const k = KEYS[e.code]; if (k) { e.preventDefault(); set(k, true); } };
    const onUp = (e) => { const k = KEYS[e.code]; if (k) set(k, false); };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    let frame = 0;
    const draw = () => {
      const el = canvas.current;
      if (el) paint(el, rt.state(), rt.me);
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => { window.removeEventListener("keydown", onDown); window.removeEventListener("keyup", onUp); cancelAnimationFrame(frame); };
  }, []);

  const pad = (key, label) => (
    <button
      onPointerDown={(e) => { e.preventDefault(); set(key, true); }}
      onPointerUp={() => set(key, false)} onPointerLeave={() => set(key, false)} onPointerCancel={() => set(key, false)}
      style={{ width: 56, height: 56, borderRadius: 14, border: "none", background: "rgba(255,255,255,0.12)", color: "#fff", fontSize: 22, touchAction: "none" }}>
      {label}
    </button>
  );

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", background: "#0b1020", color: "#fff", fontFamily: "system-ui, sans-serif" }}>
      <canvas ref={canvas} style={{ flex: 1, minHeight: 0, width: "100%" }} />
      <div style={{ padding: "8px 16px 0", fontSize: 13, opacity: 0.6, textAlign: "center" }}>${x.starsTitle} · ${x.starsRule}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 56px)", gap: 6, justifyContent: "center", padding: 12 }}>
        <span />{pad("up", "↑")}<span />
        {pad("left", "←")}{pad("down", "↓")}{pad("right", "→")}
      </div>
    </div>
  );
}

function paint(el, s, me) {
  const dpr = window.devicePixelRatio || 1;
  const w = el.clientWidth, h = el.clientHeight;
  if (el.width !== w * dpr || el.height !== h * dpr) { el.width = w * dpr; el.height = h * dpr; }
  const g = el.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const k = Math.min(w / 800, h / 500);
  const ox = (w - 800 * k) / 2, oy = (h - 500 * k) / 2;
  g.fillStyle = "#121a33";
  g.fillRect(ox, oy, 800 * k, 500 * k);
  if (!s) return;
  g.font = "24px system-ui";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("⭐", ox + s.star.x * k, oy + s.star.y * k);
  let row = 0;
  for (const id in s.p) {
    const p = s.p[id];
    const color = COLORS[p.color % COLORS.length];
    g.fillStyle = color;
    g.beginPath();
    g.arc(ox + p.x * k, oy + p.y * k, 14 * k + 2, 0, Math.PI * 2);
    g.fill();
    if (id === me) { g.strokeStyle = "#fff"; g.lineWidth = 2; g.stroke(); }
    g.font = "13px system-ui";
    g.textAlign = "left";
    g.fillText(p.name + "  " + p.score, ox + 10, oy + 16 + row * 18);
    g.textAlign = "center";
    row++;
  }
}
`;
}

export function starterGame(kind: StarterKind, language: string | undefined): StarterGame {
  const lang: Lang = language?.startsWith("zh") ? "zh" : "en";
  if (kind === "turns") {
    return { files: { "rules.js": turnsRules(lang), "index.tsx": turnsView(lang) }, open: "rules.js", setting: { rulesFile: "rules.js", realtimeFile: null } };
  }
  return { files: { "game.ts": starsGame(lang), "index.tsx": starsView(lang) }, open: "game.ts", setting: { realtimeFile: "game.ts", rulesFile: null } };
}
