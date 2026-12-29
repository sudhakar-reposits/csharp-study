/* C# Study app.
   - Content pack (notes, flashcards, quiz, interview, fill-in) comes from content.json, a file picked on the PC, or Google Drive.
   - Progress lives in localStorage and is merged with one JSON file in the user's Google Drive on Sync.
   - Only the days marked "yahan tak padh liya" are unlocked.
   - Practice modes: MCQ quiz, likh ke jawab (fill-in), interview (say it, then self-rate), timed mock test, flashcards.
   - Daily target (questions + due cards) drives the streak. Doubts can be flagged anywhere and copied as one list. */
(function () {
  "use strict";

  const LS_STATE = "studyapp.state.v1", LS_CONTENT = "studyapp.content.v1", LS_CFG = "studyapp.cfg.v1";
  const DRIVE_FILE = "csharp-study-app-data.json";
  const SCOPE = "https://www.googleapis.com/auth/drive.file";
  const NEXT_DAYS = { 1: 1, 2: 3, 3: 7, 4: 14, 5: 30 };   // flashcard box -> days until it comes back
  const GOAL_Q = 10, GOAL_C = 20;                          // daily target: questions, and due cards (at most)
  const GOAL_FROM = "2026-12-30";                          // before this date any activity counted for the streak
  const MOCK_N = 20, MOCK_SEC = 15 * 60;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const KIND = { q: "Quiz sawal", c: "Card", n: "Notes", i: "Interview sawal", f: "Likho sawal" };
  const RUN_NAME = { quiz: "Quiz", cards: "Cards", iv: "Interview", fill: "Likho", mock: "Mock test" };

  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const plain = h => { const d = document.createElement("div"); d.innerHTML = h; return d.textContent || ""; };
  const iso = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const today = () => iso(new Date());
  const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); return iso(new Date(y, m - 1, d + n)); };
  const dm = t => { const d = new Date(t); return d.getDate() + " " + MONTHS[d.getMonth()]; };
  const mmss = sec => Math.floor(sec / 60) + ":" + String(Math.floor(sec % 60)).padStart(2, "0");
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  function load(key, fallback) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } }
  function store(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch { return false; } }

  const blankState = () => ({ v: 2, doneThrough: null, doneAt: 0, cards: {}, quiz: {}, fill: {}, iv: {}, doubts: {}, daily: {}, mock: [], log: [], days: {}, updatedAt: 0 });
  let state = Object.assign(blankState(), load(LS_STATE, {}));
  let content = load(LS_CONTENT, null);
  let cfg = Object.assign({ clientId: "", lastSync: 0, dirty: false }, load(LS_CFG, {}));
  let run = null;          // practice session in progress (memory only)
  let timer = 0;           // mock test clock
  let syncMsg = null;      // { kind: "ok" | "bad" | "info", text }
  let syncing = false;
  let quizPick = { mode: "quiz", scope: "mix", n: 10 };
  let doubtEdit = null;    // key of the doubt whose note box is open
  let mockSel = null;      // bar picked in the mock history chart

  function saveState() { state.updatedAt = Date.now(); cfg.dirty = true; store(LS_STATE, state); store(LS_CFG, cfg); paintChip(); }
  function touchDay() { const t = today(); state.days[t] = (state.days[t] || 0) + 1; }

  /* ---------- content + progress helpers ---------- */
  const units = () => (content && content.units) || [];
  function unlocked() { const i = units().findIndex(u => u.id === state.doneThrough); return i < 0 ? [] : units().slice(0, i + 1); }
  const unitById = id => units().find(u => u.id === id);
  const unitName = id => { const u = unitById(id); return u ? u.label + " " + u.title : id; };
  function stats(us) { let r = 0, w = 0, seen = 0, total = 0; for (const u of us) for (const q of u.quiz) { total++; const s = state.quiz[q.id]; if (s) { seen++; r += s.r || 0; w += s.w || 0; } } return { r, w, seen, total, pct: r + w ? Math.round(100 * r / (r + w)) : null }; }
  function dueCards(us = unlocked()) { const t = today(), out = []; for (const u of us) for (const c of u.cards) { const s = state.cards[c.id]; if (!s || s.due <= t) out.push({ ...c, unit: u.id }); } return out; }
  function wrongQs(us = unlocked()) { const out = []; for (const u of us) for (const q of u.quiz) { const s = state.quiz[q.id]; if (s && s.last === 0) out.push({ ...q, unit: u.id }); } return out; }
  function poolOf(field, scope) { const un = unlocked(); return (scope === "mix" ? un : un.filter(u => u.id === scope)).flatMap(u => (u[field] || []).map(x => ({ ...x, unit: u.id }))); }
  function weighted(pool, weight, n) { return shuffle(pool.map(x => ({ x, k: Math.pow(Math.random(), 1 / weight(x)) })).sort((a, b) => b.k - a.k).slice(0, n).map(o => o.x)); }
  function ago(ms) { if (!ms) return "kabhi nahi"; const m = Math.floor((Date.now() - ms) / 60000); if (m < 1) return "abhi"; if (m < 60) return m + " min pehle"; const h = Math.floor(m / 60); if (h < 24) return h + " ghante pehle"; return Math.floor(h / 24) + " din pehle"; }
  const clientId = () => ((window.STUDY_CONFIG && window.STUDY_CONFIG.googleClientId) || cfg.clientId || "").trim();

  /* ---------- daily target + streak ---------- */
  function dayRec() {
    const t = today();
    if (!state.daily[t]) state.daily[t] = { q: 0, c: 0, ct: Math.min(GOAL_C, dueCards().length), done: 0 };
    return state.daily[t];
  }
  function bump(field, n = 1) {   // field: "q" (any question answered) or "c" (a card reviewed)
    const d = dayRec(); d[field] += n;
    if (!d.done && d.q >= GOAL_Q && d.c >= d.ct) { d.done = 1; setTimeout(() => toast(`Aaj ka target poora! Streak: ${streak()} din.`), 50); }
  }
  function dayOk(d) { const r = state.daily[d]; return !!(r && r.done) || (d < GOAL_FROM && !!state.days[d]); }
  function streak() { let d = today(), n = 0; if (!dayOk(d)) d = addDays(d, -1); while (dayOk(d)) { n++; d = addDays(d, -1); } return n; }

  /* ---------- merge (this device + Drive copy) ---------- */
  function mergeState(a, b) {
    const m = blankState(), newer = (b.doneAt || 0) > (a.doneAt || 0) ? b : a;
    m.doneThrough = newer.doneThrough || null; m.doneAt = newer.doneAt || 0;
    for (const k of ["cards", "quiz", "fill", "iv", "doubts"]) {   // per item: the newer record wins
      const A = a[k] || {}, B = b[k] || {};
      for (const id of new Set([...Object.keys(A), ...Object.keys(B)])) m[k][id] = !A[id] ? B[id] : !B[id] ? A[id] : ((B[id].t || 0) > (A[id].t || 0) ? B[id] : A[id]);
    }
    const A = a.daily || {}, B = b.daily || {};
    for (const d of new Set([...Object.keys(A), ...Object.keys(B)])) {
      const x = A[d] || {}, y = B[d] || {};
      m.daily[d] = { q: Math.max(x.q || 0, y.q || 0), c: Math.max(x.c || 0, y.c || 0), ct: Math.max(x.ct || 0, y.ct || 0), done: x.done || y.done ? 1 : 0 };
    }
    const byTime = (list, key, keep) => { const seen = new Map(); for (const e of list) seen.set(key(e), e); return [...seen.values()].sort((p, q) => p.t - q.t).slice(-keep); };
    m.log = byTime([...(a.log || []), ...(b.log || [])], e => e.t + "|" + e.k, 300);
    m.mock = byTime([...(a.mock || []), ...(b.mock || [])], e => e.t, 60);
    for (const d of new Set([...Object.keys(a.days || {}), ...Object.keys(b.days || {})])) m.days[d] = Math.max((a.days || {})[d] || 0, (b.days || {})[d] || 0);
    m.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0);
    return m;
  }
  const validPack = p => p && typeof p.pack === "string" && Array.isArray(p.units) && p.units.every(u => u.id && u.title && Array.isArray(u.quiz) && Array.isArray(u.cards) && Array.isArray(u.notes));
  function takeContent(p) { if (!validPack(p)) return false; if (content && content.pack >= p.pack) return false; content = p; store(LS_CONTENT, content); return true; }

  /* ---------- small UI bits ---------- */
  let toastTimer = 0;
  function toast(text) { const t = $("#toast"); t.textContent = text; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 3200); }
  function paintChip() {
    const c = $("#syncChip"); if (!c) return;
    c.className = "chip";
    if (!clientId()) { c.textContent = "Drive: setup baaki"; return; }
    if (cfg.dirty || !cfg.lastSync) { c.textContent = "Sync baaki"; c.classList.add("warn"); return; }
    c.textContent = "Synced"; c.classList.add("ok");
  }
  const meter = pct => `<div class="meter"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>`;
  const whenBox = u => `<span class="when"><b>${esc(u.label)}</b>${esc(u.day || "")}</span>`;
  const pctText = s => s.pct == null ? "-" : s.pct + "%";
  const progBar = () => `<div class="prog"><span>${run.i + 1} / ${run.items.length}</span>${meter(100 * run.i / run.items.length)}<button class="link" data-act="quit">Band karo</button></div>`;

  /* ---------- doubts ---------- */
  const activeDoubts = () => Object.entries(state.doubts).filter(([, d]) => !d.del).sort((a, b) => a[1].t - b[1].t);
  function findItem(k, id) {
    for (const u of units()) {
      if (k === "n") { const [uid, ix] = id.split("#"); if (u.id === uid && u.notes[ix]) return { unit: u.id, text: u.notes[ix].h, code: "", ans: "" }; continue; }
      const list = k === "q" ? u.quiz : k === "c" ? u.cards : k === "i" ? (u.iv || []) : (u.fill || []);
      const it = list.find(x => x.id === id);
      if (it) return { unit: u.id, text: plain(it.q), code: it.code || "", ans: k === "q" ? plain(it.opts[it.ans]) : k === "f" ? it.ans[0] : plain(it.a) };
    }
    return null;
  }
  function doubtBtn(k, id) {
    const d = state.doubts[k + ":" + id], on = !!(d && !d.del);
    return `<button class="dbt${on ? " on" : ""}" data-act="doubt" data-k="${k}" data-id="${esc(id)}" aria-pressed="${on}">${on ? "Doubt &#10003;" : "Doubt?"}</button>`;
  }
  function doubtBox(k, id) {
    const key = k + ":" + id, d = state.doubts[key];
    if (doubtEdit !== key || !d || d.del) return "";
    return `<div class="dbox"><label class="small mute" for="doubtNote">Kya samajh nahi aaya? (likhna zaroori nahi)</label>
      <textarea class="field" id="doubtNote" rows="2" placeholder="jaise: ye False kyun aaya?">${esc(d.note || "")}</textarea>
      <div class="btn-row"><button class="btn" data-act="doubtDel" data-key="${esc(key)}">Doubt hatao</button><button class="btn pri" data-act="doubtSave">Save</button></div></div>`;
  }
  function doubtsText() {
    const list = activeDoubts();
    return `C# Study: mere doubts (${list.length})\n\n` + list.map(([, d], i) =>
      `${i + 1}. [${unitName(d.unit)} · ${KIND[d.k] || ""}] ${d.text}` + (d.code ? `\nCode:\n${d.code}` : "") + (d.ans ? `\nApp ka jawab: ${d.ans}` : "") + `\nMera sawal: ${d.note || "(ye samajh nahi aaya, samjhao)"}`).join("\n\n");
  }
  function copyText(text) {
    const fallback = () => { const t = document.createElement("textarea"); t.value = text; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); let ok = false; try { ok = document.execCommand("copy"); } catch { /* not allowed */ } t.remove(); return ok; };
    const done = ok => toast(ok ? "Copy ho gaya. Ab Claude me paste karo." : "Copy nahi ho paya. Neeche se text select karke copy karo.");
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => done(true), () => done(fallback())); else done(fallback());
  }

  /* ---------- views ---------- */
  function viewHome() {
    const all = units(), un = unlocked();
    if (!all.length) return `<div class="empty">Content nahi mila. Internet on karke app dobara kholo, ya Sync tab se content file chuno.</div>`;
    if (!un.length) return `<div class="stack">
      <div class="card stack"><h1>Shuru karein</h1>
        <p class="mute">Pehle batao kahan tak padh liya hai. Utne dino ke notes, cards aur quiz khul jaayenge.</p>
        <a class="btn pri block" href="#/sync">Kahan tak padha, mark karo</a></div></div>`;
    const due = dueCards().length, st = stats(un), wrong = wrongQs().length, sk = streak(), d = dayRec(), nd = activeDoubts().length;
    const qp = Math.min(d.q, GOAL_Q), cp = Math.min(d.c, d.ct);
    const weak = un.map(u => ({ u, s: stats([u]) })).filter(x => x.s.r + x.s.w >= 5 && x.s.pct < 80).sort((a, b) => a.s.pct - b.s.pct).slice(0, 3);
    const fresh = un.filter(u => stats([u]).seen === 0);
    const last = state.log.slice(-4).reverse();
    return `<div class="stack">
      <div class="card stack"><div class="card-h"><h2>Aaj ka target</h2>${d.done ? `<span class="tag ok">Poora &#10003;</span>` : ""}</div>
        <div class="goal-row"><span>Sawal</span>${meter(100 * qp / GOAL_Q)}<b>${qp} / ${GOAL_Q}</b></div>
        ${d.ct ? `<div class="goal-row"><span>Cards</span>${meter(100 * cp / d.ct)}<b>${cp} / ${d.ct}</b></div>` : ""}
        <p class="small mute" style="margin:0">${d.done ? "Aaj ka din streak me gin liya gaya." : "Target poora hone pe hi aaj ka din streak me ginega. Sawal me quiz, likho, interview aur mock sab ginte hain."}</p></div>
      <div class="tiles">
        <div class="tile"><b>${sk}</b><span>din ki streak</span></div>
        <div class="tile"><b>${un.length}<span> / ${all.length}</span></b><span>din padh liye</span>${meter(100 * un.length / all.length)}</div>
        <div class="tile"><b>${due}</b><span>cards aaj ke liye</span></div>
        <div class="tile"><b>${pctText(st)}</b><span>quiz me sahi (${st.seen}/${st.total} dekhe)</span></div>
      </div>
      <div class="card stack"><h2>Aaj ka revision</h2>
        <button class="btn pri block" data-act="cardsStart" ${due ? "" : "disabled"}>${due ? `Aaj ke cards (${Math.min(due, 20)})` : "Aaj ke cards ho gaye"}</button>
        <div class="btn-row">
          <button class="btn" data-act="quickQuiz">10 sawal ka quiz</button>
          <button class="btn" data-act="wrongQuiz" ${wrong ? "" : "disabled"}>Galtiyan dobara (${wrong})</button>
        </div>
        <div class="btn-row">
          <button class="btn" data-act="quickIv">Interview (5)</button>
          <button class="btn" data-act="quickFill">Likh ke jawab (5)</button>
        </div></div>
      <div class="card"><ul class="list"><li><a class="item" href="#/doubts"><span class="body"><b>Mere doubts</b><span>${nd ? "Raat ko copy karke Claude se poocho" : "Kahin bhi \"Doubt?\" dabao, yahan jama honge"}</span></span><span class="end">${nd}</span></a></li></ul></div>
      ${weak.length ? `<div class="card"><h2>Kamzor topics</h2><ul class="list">${weak.map(x => `<li><a class="item" href="#/read/${x.u.id}">${whenBox(x.u)}<span class="body"><b>${esc(x.u.title)}</b><span>${x.s.r} sahi, ${x.s.w} galat</span></span><span class="end">${x.s.pct}%</span></a></li>`).join("")}</ul></div>` : ""}
      ${fresh.length ? `<div class="card"><h2>Abhi tak quiz nahi diya</h2><ul class="list">${fresh.slice(0, 3).map(u => `<li><button class="item" data-act="unitQuiz" data-unit="${u.id}">${whenBox(u)}<span class="body"><b>${esc(u.title)}</b><span>${u.quiz.length} sawal</span></span><span class="end">Shuru</span></button></li>`).join("")}</ul></div>` : ""}
      ${last.length ? `<div class="card"><h2>Pichhla kaam</h2><ul class="list">${last.map(e => `<li><div class="item" style="cursor:default"><span class="body"><b>${RUN_NAME[e.k] || "Quiz"}: ${esc(scopeName(e.u))}</b><span>${ago(e.t)}</span></span><span class="end">${e.s} / ${e.n}</span></div></li>`).join("")}</ul></div>` : ""}
    </div>`;
  }
  function scopeName(id) { if (id === "mix") return "sab topics"; if (id === "wrong") return "galtiyan"; if (id === "due") return "aaj ke cards"; if (id === "mock") return "sab topics"; return unitName(id); }

  function unitRows(render) {
    let html = "", wk = null, open = false;
    for (const u of units()) {
      if (u.week !== wk) { if (open) html += "</ul></div>"; wk = u.week; open = true; html += `<div class="wk">${esc(wk)}</div><div class="card"><ul class="list">`; }
      html += `<li>${render(u)}</li>`;
    }
    return html + (open ? "</ul></div>" : "");
  }

  function viewRead() {
    if (!units().length) return viewHome();
    const open = new Set(unlocked().map(u => u.id));
    return `<div class="stack"><h1>Padho</h1>${unitRows(u => {
      const s = stats([u]);
      return open.has(u.id)
        ? `<a class="item" href="#/read/${u.id}">${whenBox(u)}<span class="body"><b>${esc(u.title)}</b><span>${esc(u.topics)}</span></span><span class="end">${pctText(s)}</span></a>`
        : `<button class="item locked" data-act="lockedMsg">${whenBox(u)}<span class="body"><b>${esc(u.title)}</b><span>Lock: abhi padha nahi</span></span><span class="end">Lock</span></button>`;
    })}</div>`;
  }

  function viewUnit(id) {
    const u = unitById(id);
    if (!u || !unlocked().includes(u)) return `<div class="empty">Ye din abhi lock hai. <a href="#/sync">Sync tab</a> me marker badlo.</div>`;
    const nf = (u.fill || []).length, ni = (u.iv || []).length;
    return `<div class="stack">
      <a class="link" href="#/read" style="text-decoration:none">&larr; Saare din</a>
      <div><h1>${esc(u.title)}</h1><div class="mute small">${esc(u.label)} ${esc(u.day || "")} &middot; ${esc(u.week)}</div></div>
      <div class="btn-row"><button class="btn pri" data-act="unitQuiz" data-unit="${u.id}">Quiz (${u.quiz.length})</button><button class="btn" data-act="unitCards" data-unit="${u.id}">Cards (${u.cards.length})</button></div>
      ${nf || ni ? `<div class="btn-row"><button class="btn" data-act="unitFill" data-unit="${u.id}" ${nf ? "" : "disabled"}>Likho (${nf})</button><button class="btn" data-act="unitIv" data-unit="${u.id}" ${ni ? "" : "disabled"}>Interview (${ni})</button></div>` : ""}
      ${u.notes.map((n, i) => `<div class="card note"><div class="card-h"><h3>${esc(n.h)}</h3>${doubtBtn("n", u.id + "#" + i)}</div>${doubtBox("n", u.id + "#" + i)}${n.html}</div>`).join("")}
      ${u.links && u.links.length ? `<div class="card"><h2>Aur padhna ho to (free)</h2><div class="links">${u.links.map(l => `<a href="${esc(l.u)}" target="_blank" rel="noopener">${esc(l.t)}<span>${esc(l.s)} &nearr;</span></a>`).join("")}</div></div>` : ""}
    </div>`;
  }

  function viewDoubts() {
    const list = activeDoubts();
    if (!list.length) return `<div class="stack"><h1>Mere doubts</h1><div class="card stack"><p class="mute">Abhi koi doubt nahi. Kisi sawal, card ya notes ke hisse pe <b>Doubt?</b> dabao, wo yahan jama ho jaayega.</p><a class="btn block" href="#/home">Home</a></div></div>`;
    return `<div class="stack"><h1>Mere doubts (${list.length})</h1>
      <div class="card stack"><p class="mute small">Raat ko ye list copy karke Claude me paste karo. Jo samajh aa jaaye use "Samajh aa gaya" se hata do.</p>
        <button class="btn pri block" data-act="doubtCopy">Sab copy karo</button></div>
      ${list.map(([key, d]) => `<div class="card stack"><div class="tag">${esc(unitName(d.unit))} &middot; ${KIND[d.k] || ""} &middot; ${dm(d.t)}</div>
        <div><b>${esc(d.text)}</b></div>${d.code ? `<pre>${esc(d.code)}</pre>` : ""}
        ${d.note ? `<div class="why"><b>Mera sawal:</b> ${esc(d.note)}</div>` : ""}
        <div class="btn-row"><a class="btn" href="#/read/${esc(d.unit)}">Notes kholo</a><button class="btn" data-act="doubtDel" data-key="${esc(key)}">Samajh aa gaya</button></div></div>`).join("")}
      <details class="card"><summary>Copy na ho to yahan se select karo</summary><pre style="white-space:pre-wrap;margin-top:8px">${esc(doubtsText())}</pre></details>
    </div>`;
  }

  /* ---------- practice hub ---------- */
  function viewQuiz() {
    const un = unlocked();
    if (!un.length) return viewHome();
    const mode = quizPick.mode, wrong = wrongQs().length;
    const modes = [["quiz", "MCQ quiz"], ["fill", "Likh ke jawab"], ["iv", "Interview"], ["mock", "Mock test"]];
    const head = `<h1>Practice</h1><div class="card stack"><h2>Kaise?</h2><div class="seg">${modes.map(([id, name]) => `<button data-act="pickMode" data-mode="${id}" aria-pressed="${mode === id}">${name}</button>`).join("")}</div>
      <p class="small mute" style="margin:0">${{ quiz: "4 option me se sahi chuno. Turant pata chalta hai kyun.", fill: "Code me khaali jagah ka shabd khud type karo.", iv: "Sawal ka jawab bolke do, phir model jawab se milao aur khud number do.", mock: `${MOCK_N} sawal, ${MOCK_SEC / 60} minute. Jawab aakhir me dikhte hain. Hafte me ek baar do.` }[mode]}</p></div>`;
    if (mode === "mock") return `<div class="stack">${head}${mockPanel()}</div>`;
    const field = mode === "quiz" ? "quiz" : mode;
    const scopes = [["mix", "Sab topics"], ...un.filter(u => (u[field] || []).length).map(u => [u.id, u.label + " " + u.title]), ...(mode === "quiz" && wrong ? [["wrong", `Meri galtiyan (${wrong})`]] : [])];
    if (!scopes.some(s => s[0] === quizPick.scope)) quizPick.scope = "mix";
    const sizes = mode === "quiz" ? [5, 10, 20] : [5, 10];
    if (!sizes.includes(quizPick.n)) quizPick.n = sizes[sizes.length - 1];
    return `<div class="stack">${head}
      <div class="card stack"><h2>Kis topic ka?</h2><div class="seg">${scopes.map(([id, name]) => `<button data-act="pickScope" data-scope="${id}" aria-pressed="${quizPick.scope === id}">${esc(name)}</button>`).join("")}</div></div>
      <div class="card stack"><h2>Kitne sawal?</h2><div class="seg">${sizes.map(n => `<button data-act="pickN" data-n="${n}" aria-pressed="${quizPick.n === n}">${n}</button>`).join("")}</div></div>
      <button class="btn pri block" data-act="quizStart">Shuru karo</button></div>`;
  }

  function viewQuizRun() {
    if (!run || run.kind === "cards") return viewQuiz();
    if (run.kind === "mock") return run.result ? viewMockDone() : viewMockRun();
    if (run.i >= run.items.length) return run.kind === "iv" ? viewIvDone() : viewQuizDone();
    return run.kind === "iv" ? viewIvRun() : run.kind === "fill" ? viewFillRun() : viewMcqRun();
  }

  function viewMcqRun() {
    const q = run.items[run.i], picked = run.picked;
    return `<div class="stack">${progBar()}
      <div class="card stack"><div class="card-h"><div class="q">${q.q}</div>${doubtBtn("q", q.id)}</div>${q.code ? `<pre>${esc(q.code)}</pre>` : ""}${doubtBox("q", q.id)}</div>
      <div class="opts">${q.opts.map((o, k) => `<button class="opt ${picked == null ? "" : k === q.ans ? "right" : k === picked ? "wrong" : ""}" data-act="answer" data-k="${k}" ${picked == null ? "" : "disabled"}><span class="k">${"ABCD"[k]}</span><span>${o}</span></button>`).join("")}</div>
      ${picked == null ? "" : `<div class="why ${picked === q.ans ? "good" : "bad"}"><b>${picked === q.ans ? "Sahi!" : "Galat."}</b> ${q.why}</div>
        <button class="btn pri block" data-act="next">${run.i + 1 < run.items.length ? "Agla sawal" : "Result dekho"}</button>`}
    </div>`;
  }

  function viewFillRun() {
    const q = run.items[run.i], c = run.checked;
    const code = c ? q.code.replace("____", q.ans[0]) : q.code;
    return `<div class="stack">${progBar()}
      <div class="card stack"><div class="card-h"><div class="q">${q.q}</div>${doubtBtn("f", q.id)}</div><pre>${esc(code)}</pre>${doubtBox("f", q.id)}</div>
      ${c ? `<div class="why ${c.ok ? "good" : "bad"}"><b>${c.ok ? "Sahi!" : "Galat."}</b> ${c.ok ? "" : `Tumne likha <code>${esc(c.typed)}</code>. `}Sahi jawab: <code>${esc(q.ans[0])}</code>.${c.loose ? " (C# me chhota / bada akshar matter karta hai, dhyan se.)" : ""}<br>${q.why}</div>
        <button class="btn pri block" data-act="next">${run.i + 1 < run.items.length ? "Agla sawal" : "Result dekho"}</button>`
        : `<label class="small mute" for="fillIn">Khaali jagah (<code>____</code>) me kya aayega?</label>
        <input class="field fillin" id="fillIn" value="${esc(run.typed || "")}" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done">
        <button class="btn pri block" data-act="fillCheck">Check karo</button>`}
    </div>`;
  }

  function viewQuizDone() {
    const n = run.items.length, s = run.right, k = run.kind === "fill" ? "f" : "q", miss = run.items.filter((q, i) => run.results[i] === 0);
    const line = s === n ? "Poore sahi. Shabash!" : s / n >= 0.8 ? "Bahut badhiya." : s / n >= 0.5 ? "Theek hai. Galat wale neeche dekho." : "Is topic ke notes ek baar dobara padho.";
    return `<div class="stack">
      <div class="card score"><b>${s} / ${n}</b><span class="mute">${line}</span></div>
      ${miss.length ? `<div class="card stack"><h2>Galat hue (${miss.length})</h2>${miss.map(q => missed(q, k)).join("")}</div>` : ""}
      <div class="btn-row"><button class="btn" data-act="wrongQuiz" ${wrongQs().length ? "" : "disabled"}>Galtiyan dobara</button><button class="btn pri" data-act="go" data-to="#/quiz">Aur practice</button></div>
      <a class="btn block" href="#/home">Home</a></div>`;
  }
  const missed = (q, k) => `<div class="stack" style="border-top:1px solid var(--line);padding-top:10px"><div class="card-h"><div><b>${q.q}</b></div>${doubtBtn(k, q.id)}</div>${q.code ? `<pre>${esc(q.code)}</pre>` : ""}${doubtBox(k, q.id)}<div class="why good"><b>Sahi jawab:</b> ${k === "f" ? `<code>${esc(q.ans[0])}</code>` : q.opts[q.ans]}<br>${q.why}</div></div>`;

  function viewIvRun() {
    const q = run.items[run.i], u = unitById(q.unit);
    return `<div class="stack">${progBar()}
      <div class="card stack"><div class="card-h"><div class="tag">${u ? esc(u.label + " " + u.title) : ""}</div>${doubtBtn("i", q.id)}</div>
        <div class="q">${q.q}</div>${doubtBox("i", q.id)}
        ${run.shown ? `<div class="why"><b>Model jawab:</b> ${q.a}</div>` : `<p class="small mute" style="margin:0">Pehle bolke jawab do (jaise interview me), phir dekho.</p>`}</div>
      ${run.shown ? `<p class="small mute" style="margin:0;text-align:center">Tumhara jawab kaisa tha?</p><div class="btn-row3"><button class="btn" data-act="ivRate" data-s="0">Nahi aaya</button><button class="btn" data-act="ivRate" data-s="1">Aadha</button><button class="btn pri" data-act="ivRate" data-s="2">Aata hai</button></div>`
        : `<button class="btn pri block" data-act="ivShow">Jawab dekho</button>`}
    </div>`;
  }
  function viewIvDone() {
    const c = run.counts, n = run.items.length;
    return `<div class="stack"><div class="card score"><b>${c[2]} / ${n}</b><span class="mute">poore aate hain. Aadhe: ${c[1]}, nahi aaye: ${c[0]}.</span></div>
      <div class="card"><p class="mute small" style="margin:0">Jo nahi aaye ya aadhe aaye, wo agli baar pehle aayenge.</p></div>
      <div class="btn-row"><button class="btn" data-act="go" data-to="#/quiz">Aur practice</button><a class="btn pri" href="#/home">Home</a></div></div>`;
  }

  /* ---------- mock test ---------- */
  function mockPanel() {
    const pool = poolOf("quiz", "mix").length, ms = state.mock.slice(-10).reverse();
    return `<div class="card stack"><h2>Mock test</h2>
        <p class="mute small" style="margin:0">Saare khule topics se ${Math.min(MOCK_N, pool)} sawal. Beech me jawab nahi dikhega, aakhir me topic wise result milega.</p>
        <button class="btn pri block" data-act="mockStart">Test shuru karo (${MOCK_SEC / 60} min)</button></div>
      ${ms.length ? `<div class="card stack"><h2>Pichhle test</h2>${mockChart()}
        <div class="tw"><table><tr><th>Din</th><th>Score</th><th>%</th><th>Time</th></tr>${ms.map(m => `<tr><td>${dm(m.t)}</td><td>${m.s} / ${m.n}</td><td>${Math.round(100 * m.s / m.n)}%</td><td>${mmss(m.sec)}</td></tr>`).join("")}</table></div></div>` : ""}`;
  }
  function mockChart() {   // one series: score % of the last tests, oldest on the left
    const ms = state.mock.slice(-10); if (ms.length < 2) return "";
    const W = 320, H = 132, L = 30, B = 20, T = 16, pw = (W - L - 6) / ms.length, bw = Math.min(18, pw - 6), ph = H - B - T;
    const y = p => T + ph * (1 - p / 100), sel = mockSel != null && ms[mockSel] ? mockSel : ms.length - 1;
    let g = [0, 50, 100].map(p => `<line class="grid" x1="${L}" x2="${W - 4}" y1="${y(p)}" y2="${y(p)}"/><text x="${L - 5}" y="${y(p) + 3}" text-anchor="end">${p}%</text>`).join("");
    ms.forEach((m, i) => {
      const p = Math.round(100 * m.s / m.n), x = L + pw * i + (pw - bw) / 2, h = Math.max(2, y(0) - y(p)), top = y(0) - h, r = Math.min(4, h);
      g += `<path class="bar${i === sel ? " on" : ""}" d="M${x},${y(0)} V${top + r} q0,${-r} ${r},${-r} H${x + bw - r} q${r},0 ${r},${r} V${y(0)} Z"/>`;
      if (i === sel) g += `<text class="val" x="${x + bw / 2}" y="${top - 4}" text-anchor="middle">${p}%</text>`;
      if (i === 0 || i === ms.length - 1) g += `<text x="${x + bw / 2}" y="${H - 5}" text-anchor="middle">${dm(m.t)}</text>`;
      g += `<rect x="${L + pw * i}" y="${T}" width="${pw}" height="${ph + B}" fill="transparent" data-act="mockPick" data-i="${i}" style="cursor:pointer"><title>${dm(m.t)}: ${m.s} / ${m.n}</title></rect>`;
    });
    const m = ms[sel];
    return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Pichhle ${ms.length} mock test ke score, percent me">${g}</svg>
      <p class="small mute" style="margin:0">${dm(m.t)}: <b>${m.s} / ${m.n}</b> (${Math.round(100 * m.s / m.n)}%), ${mmss(m.sec)} min. Doosra test dekhne ke liye bar pe tap karo.</p></div>`;
  }
  const mockLeft = () => Math.max(0, MOCK_SEC - Math.floor((Date.now() - run.start) / 1000));
  function viewMockRun() {
    const q = run.items[run.i], n = run.items.length, pick = run.picks[run.i], left = mockLeft(), blank = run.picks.filter(p => p == null).length;
    return `<div class="stack">
      <div class="prog"><span>Sawal ${run.i + 1} / ${n}</span><span style="flex:1"></span><span class="timer${left < 120 ? " low" : ""}" id="mockTime" aria-label="Bacha hua time">${mmss(left)}</span><button class="link" data-act="quit">Chhod do</button></div>
      <div class="card stack"><div class="q">${q.q}</div>${q.code ? `<pre>${esc(q.code)}</pre>` : ""}</div>
      <div class="opts">${q.opts.map((o, k) => `<button class="opt${pick === k ? " sel" : ""}" data-act="mockAnswer" data-k="${k}" aria-pressed="${pick === k}"><span class="k">${"ABCD"[k]}</span><span>${o}</span></button>`).join("")}</div>
      <div class="btn-row"><button class="btn" data-act="mockGo" data-i="${run.i - 1}" ${run.i ? "" : "disabled"}>Pichhla</button><button class="btn" data-act="mockGo" data-i="${run.i + 1}" ${run.i + 1 < n ? "" : "disabled"}>Agla</button></div>
      <div class="grid20">${run.items.map((_, i) => `<button class="${run.picks[i] != null ? "done" : ""}${i === run.i ? " cur" : ""}" data-act="mockGo" data-i="${i}" aria-label="Sawal ${i + 1}${run.picks[i] != null ? ", jawab diya" : ""}">${i + 1}</button>`).join("")}</div>
      ${run.confirm ? `<div class="banner">${blank ? `${blank} sawal khaali hain. ` : ""}Jama karne ke baad jawab nahi badal sakte.</div><div class="btn-row"><button class="btn" data-act="mockBack">Wapas</button><button class="btn pri" data-act="mockSubmit">Haan, jama karo</button></div>`
        : `<button class="btn pri block" data-act="mockAsk">Test jama karo</button>`}
    </div>`;
  }
  function viewMockDone() {
    const r = run.result, miss = run.items.filter((q, i) => run.picks[i] !== q.ans);
    return `<div class="stack">
      <div class="card score"><b>${r.s} / ${r.n}</b><span class="mute">${Math.round(100 * r.s / r.n)}% &middot; ${mmss(r.sec)} min${r.timeUp ? " &middot; time khatam ho gaya tha" : ""}</span></div>
      <div class="card"><h2>Topic wise</h2><div class="tw"><table><tr><th>Topic</th><th>Sahi</th></tr>${units().filter(u => r.per[u.id]).map(u => `<tr><td>${esc(u.label + " " + u.title)}</td><td>${r.per[u.id][0]} / ${r.per[u.id][1]}</td></tr>`).join("")}</table></div>
        <p class="small mute" style="margin:8px 0 0">Jis topic me aadhe se kam sahi hain, uske notes is hafte dobara padho.</p></div>
      ${state.mock.length > 1 ? `<div class="card stack"><h2>Ab tak ke test</h2>${mockChart()}</div>` : ""}
      ${miss.length ? `<div class="card stack"><h2>Galat ya khaali (${miss.length})</h2>${miss.map(q => missed(q, "q")).join("")}</div>` : ""}
      <div class="btn-row"><button class="btn" data-act="go" data-to="#/quiz">Practice</button><a class="btn pri" href="#/home">Home</a></div></div>`;
  }

  /* ---------- cards ---------- */
  function viewCards() {
    const un = unlocked();
    if (!un.length) return viewHome();
    const due = dueCards().length, total = un.reduce((n, u) => n + u.cards.length, 0);
    const boxes = [0, 0, 0, 0, 0, 0];
    for (const u of un) for (const c of u.cards) boxes[(state.cards[c.id] || { b: 0 }).b]++;
    return `<div class="stack"><h1>Flashcards</h1>
      <div class="card stack"><p class="mute">Sawal dekho, jawab socho, phir check karo. Jo aata hai wo der se wapas aayega, jo nahi aata wo kal phir.</p>
        <button class="btn pri block" data-act="cardsStart" ${due ? "" : "disabled"}>${due ? `Aaj ke cards (${Math.min(due, 20)})` : "Aaj ke cards ho gaye"}</button>
        <button class="btn block" data-act="cardsPractice">Practice: koi bhi 10 cards</button></div>
      <div class="card"><h2>Cards ki haalat (${total})</h2>
        <div class="tw"><table><tr><th>Naye</th><th>Kal</th><th>3 din</th><th>7 din</th><th>14 din</th><th>30 din</th></tr><tr>${boxes.map(b => `<td>${b}</td>`).join("")}</tr></table></div>
        <p class="mute small" style="margin:0">Har sahi jawab pe card agle dabbe me jaata hai (zyada din baad aayega).</p></div></div>`;
  }

  function viewCardsRun() {
    if (!run || run.kind !== "cards") return viewCards();
    if (run.i >= run.items.length) return `<div class="stack"><div class="card score"><b>${run.right} / ${run.total}</b><span class="mute">cards aate the. Baaki kal phir aayenge.</span></div>
      <div class="btn-row"><a class="btn" href="#/cards">Cards</a><a class="btn pri" href="#/home">Home</a></div></div>`;
    const c = run.items[run.i], u = unitById(c.unit);
    return `<div class="stack">${progBar()}
      <div class="card flash"><div class="card-h"><div class="tag">${u ? esc(u.label + " " + u.title) : ""}</div>${doubtBtn("c", c.id)}</div><div class="q">${c.q}</div>${run.shown ? `<div class="a">${c.a}</div>` : ""}${doubtBox("c", c.id)}</div>
      ${run.shown ? `<div class="btn-row"><button class="btn" data-act="cardNo">Nahi aata</button><button class="btn pri" data-act="cardYes">Aata hai</button></div>` : `<button class="btn pri block" data-act="cardShow">Jawab dekho</button>`}
    </div>`;
  }

  /* ---------- sync screen ---------- */
  function viewSync() {
    const all = units(), idx = all.findIndex(u => u.id === state.doneThrough), cid = clientId();
    const st = content ? `${all.length} din, ${all.reduce((n, u) => n + u.quiz.length, 0)} sawal, ${all.reduce((n, u) => n + u.cards.length, 0)} cards` : "-";
    return `<div class="stack"><h1>Progress + Sync</h1>
      <div class="card stack"><h2>Kahan tak padh liya?</h2><p class="mute small">Jis din tak padhai ho gayi us din pe tap karo. Utne dino ka quiz aur revision khul jaayega.</p></div>
      ${all.length ? unitRows(u => { const i = all.indexOf(u); return `<button class="item" data-act="mark" data-unit="${u.id}" aria-pressed="${i === idx}"><span class="dot ${i <= idx ? "on" : ""} ${i === idx ? "here" : ""}">&#10003;</span>${whenBox(u)}<span class="body"><b>${esc(u.title)}</b><span>${i === idx ? "Yahan tak padh liya" : i < idx ? "Ho gaya" : "Baaki"}</span></span></button>`; }) : `<div class="empty">Content nahi mila.</div>`}
      ${idx >= 0 ? `<button class="link" data-act="mark" data-unit="">Marker hatao (kuch nahi padha)</button>` : ""}

      <div class="card stack"><h2>Google Drive</h2>
        ${syncMsg ? `<div class="banner ${syncMsg.kind === "info" ? "" : syncMsg.kind}">${esc(syncMsg.text)}</div>` : ""}
        ${cid ? `<p class="mute small">Progress aur content tumhari Drive ki file <code>${DRIVE_FILE}</code> me rehta hai. Last sync: <b>${ago(cfg.lastSync)}</b>${cfg.dirty ? " &middot; naye badlaav sync hone baaki hain" : ""}.</p>
          <button class="btn pri block" data-act="sync" ${syncing ? "disabled" : ""}>${syncing ? "Sync ho raha hai..." : "Sync karo"}</button>`
        : `<div class="banner">Drive ka setup abhi baaki hai. Tab tak app is device pe poora chalega, bas doosre device pe sync nahi hoga.</div>
          <label class="small mute" for="cid">Google OAuth Client ID (SETUP.md, Part B, step 4)</label>
          <input class="field" id="cid" placeholder="1234567890-abc...apps.googleusercontent.com" autocomplete="off" spellcheck="false">
          <button class="btn block" data-act="saveCid">Client ID save karo</button>`}
        ${cfg.clientId ? `<button class="link" data-act="clearCid">Client ID hatao</button>` : ""}
      </div>

      <div class="card stack"><h2>Naya content (PC se)</h2>
        <p class="mute small">Abhi: ${st}${content ? `, pack ${esc(content.pack.replace("T", " ").slice(0, 16))}` : ""}. Naya content internet on hone pe app kholte hi aa jaata hai. Bina internet ke: PC par <code>E:\\Personal\\Plan\\app\\content.json</code> chuno, phir Sync dabao.</p>
        <label class="btn block" for="packFile">content.json chuno</label><input type="file" id="packFile" accept=".json,application/json" hidden></div>

      <div class="card stack"><h2>Backup</h2>
        <div class="btn-row"><button class="btn" data-act="backup">Backup download</button><label class="btn" for="restoreFile">Backup se wapas lao</label></div>
        <input type="file" id="restoreFile" accept=".json,application/json" hidden></div>

      <div class="card"><details><summary>Phone pe install kaise karein</summary><ol>
        <li><b>Android (Chrome):</b> upar ke 3 dots &rarr; "Add to Home screen" / "Install app".</li>
        <li><b>iPhone (Safari):</b> Share button &rarr; "Add to Home Screen".</li>
        <li>Ek baar khul gaya to bina internet ke bhi chalega. Sync ke liye internet chahiye.</li></ol></details></div>
    </div>`;
  }

  /* ---------- practice logic ---------- */
  function endRun() { clearInterval(timer); timer = 0; run = null; doubtEdit = null; }
  function begin(r, hash = "#/quiz/run") { endRun(); run = r; go(hash); }
  function logRun(s, n) {
    state.log.push({ t: Date.now(), k: run.kind, u: run.scope, s, n });
    state.log = state.log.slice(-300); touchDay(); saveState();
  }
  function startQuiz(scope, n) {
    const pool = scope === "wrong" ? wrongQs() : poolOf("quiz", scope);
    const items = weighted(pool, q => { const s = state.quiz[q.id]; return !s ? 3 : s.last === 0 ? 4 : 1; }, n);
    if (!items.length) return toast("Is topic me sawal nahi mile.");
    begin({ kind: "quiz", scope, items, i: 0, picked: null, right: 0, results: [] });
  }
  function startFill(scope, n) {
    const items = weighted(poolOf("fill", scope), q => { const s = state.fill[q.id]; return !s ? 3 : s.last === 0 ? 4 : 1; }, n);
    if (!items.length) return toast("Is topic me likhne wale sawal nahi hain.");
    begin({ kind: "fill", scope, items, i: 0, checked: null, typed: "", right: 0, results: [] });
  }
  function startIv(scope, n) {
    const items = weighted(poolOf("iv", scope), q => { const s = state.iv[q.id]; return !s ? 3 : s.s === 0 ? 4 : s.s === 1 ? 3 : 1; }, n);
    if (!items.length) return toast("Is topic me interview sawal nahi hain.");
    begin({ kind: "iv", scope, items, i: 0, shown: false, counts: [0, 0, 0] });
  }
  function startMock() {
    const items = shuffle(poolOf("quiz", "mix")).slice(0, MOCK_N);
    if (items.length < 5) return toast("Mock test ke liye kam se kam 5 sawal chahiye.");
    begin({ kind: "mock", scope: "mock", items, i: 0, picks: items.map(() => null), start: Date.now(), confirm: false, result: null });
    timer = setInterval(() => {
      if (!run || run.kind !== "mock" || run.result) return clearInterval(timer);
      const left = mockLeft(), el = $("#mockTime");
      if (el) { el.textContent = mmss(left); el.classList.toggle("low", left < 120); }
      if (left <= 0) submitMock(true);
    }, 1000);
  }
  function submitMock(timeUp) {
    clearInterval(timer); timer = 0;
    const per = {}, now = Date.now(); let s = 0, answered = 0;
    run.items.forEach((q, i) => {
      const pick = run.picks[i], ok = pick === q.ans;
      per[q.unit] = per[q.unit] || [0, 0]; per[q.unit][1]++;
      if (ok) { s++; per[q.unit][0]++; }
      if (pick != null) {   // a blank counts against the score, but is not recorded as a wrong answer
        answered++;
        const st = state.quiz[q.id] || { r: 0, w: 0 };
        state.quiz[q.id] = { r: (st.r || 0) + (ok ? 1 : 0), w: (st.w || 0) + (ok ? 0 : 1), last: ok ? 1 : 0, t: now };
      }
    });
    run.result = { s, n: run.items.length, sec: Math.min(MOCK_SEC, Math.round((now - run.start) / 1000)), per, timeUp: !!timeUp };
    state.mock.push({ t: now, s, n: run.items.length, sec: run.result.sec, per }); state.mock = state.mock.slice(-60); mockSel = null;
    if (answered) bump("q", answered);
    logRun(s, run.items.length);
    render(); window.scrollTo(0, 0);
    if (timeUp) toast("Time khatam. Test jama ho gaya.");
  }
  function startCards(list, scope) {
    if (!list.length) return toast("Abhi koi card baaki nahi.");
    const items = shuffle(list.slice()).slice(0, 20);
    begin({ kind: "cards", scope, items, i: 0, shown: false, right: 0, total: items.length, again: new Set() }, "#/cards/run");
  }
  function gradeCard(knew) {
    const c = run.items[run.i], prev = state.cards[c.id] || { b: 0 }, first = !run.again.has(c.id);
    if (first) {
      const b = knew ? Math.min(5, Math.max(2, (prev.b || 0) + 1)) : 1;   // known: at least box 2 (3 days); missed: box 1 (tomorrow)
      state.cards[c.id] = { b, due: addDays(today(), knew ? NEXT_DAYS[b] : 1), t: Date.now() };
      bump("c");
      if (knew) run.right++; else { run.again.add(c.id); run.items.push(c); }   // show a missed card once more this session
    }
    run.i++; run.shown = false; doubtEdit = null;
    if (run.i >= run.items.length) logRun(run.right, run.total); else saveState();
    render();
  }
  function fillCheck() {
    if (!run || run.kind !== "fill" || run.checked) return;
    const q = run.items[run.i], norm = s => String(s).replace(/\s+/g, ""), typed = norm(($("#fillIn") || {}).value || "");
    if (!typed) return toast("Pehle jawab likho.");
    const exact = q.ans.some(a => norm(a) === typed), loose = !exact && q.ans.some(a => norm(a).toLowerCase() === typed.toLowerCase()), ok = exact || loose;
    const s = state.fill[q.id] || { r: 0, w: 0 };
    state.fill[q.id] = { r: (s.r || 0) + (ok ? 1 : 0), w: (s.w || 0) + (ok ? 0 : 1), last: ok ? 1 : 0, t: Date.now() };
    run.checked = { ok, loose, typed }; run.results[run.i] = ok ? 1 : 0; if (ok) run.right++;
    bump("q"); saveState(); render();
  }

  /* ---------- Google Drive ---------- */
  let token = null, tokenExp = 0, gisLoading = null;
  function loadGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (!gisLoading) gisLoading = new Promise((res, rej) => { const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client"; s.async = true; s.onload = res; s.onerror = () => { gisLoading = null; rej(new Error("Google ka script load nahi hua. Internet check karo.")); }; document.head.appendChild(s); });
    return gisLoading;
  }
  async function getToken() {
    if (token && Date.now() < tokenExp - 60000) return token;
    await loadGis();
    return new Promise((res, rej) => {
      const tc = google.accounts.oauth2.initTokenClient({
        client_id: clientId(), scope: SCOPE,
        callback: r => { if (r.error) return rej(new Error(r.error_description || r.error)); token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000; res(token); },
        error_callback: e => rej(new Error(e && e.type === "popup_closed" ? "Sign-in window band ho gayi." : e && e.type === "popup_failed_to_open" ? "Popup block ho gaya. Browser me popup allow karke dobara Sync dabao." : "Google sign-in nahi ho paya."))
      });
      tc.requestAccessToken({ prompt: "" });
    });
  }
  async function gfetch(url, opt = {}) {
    const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: "Bearer " + token } });
    if (r.status === 401) { token = null; throw new Error("Google login expire ho gaya. Dobara Sync dabao."); }
    if (!r.ok) { let m = ""; try { m = (await r.json()).error.message; } catch { /* no body */ } throw new Error("Drive error " + r.status + (m ? ": " + m : "")); }
    return r;
  }
  async function driveFind() {
    const q = encodeURIComponent(`name = '${DRIVE_FILE}' and trashed = false`);
    const j = await (await gfetch(`https://www.googleapis.com/drive/v3/files?q=${q}&spaces=drive&orderBy=modifiedTime desc&fields=files(id,name,modifiedTime)`)).json();
    return (j.files && j.files[0]) || null;
  }
  const driveRead = async id => (await gfetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`)).json();
  function driveCreate(body) {
    const b = "studyapp" + Date.now(), meta = { name: DRIVE_FILE, mimeType: "application/json" };
    const data = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(body)}\r\n--${b}--`;
    return gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + b }, body: data });
  }
  const driveUpdate = (id, body) => gfetch(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media&fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify(body) });

  async function sync() {
    if (syncing) return;
    if (!clientId()) { syncMsg = { kind: "bad", text: "Pehle Google Client ID daalo." }; return render(); }
    if (!navigator.onLine) { syncMsg = { kind: "bad", text: "Internet nahi hai. Online hoke dobara Sync dabao." }; return render(); }
    syncing = true; syncMsg = { kind: "info", text: "Google Drive se jud raha hai..." }; render();
    try {
      await getToken();
      const file = await driveFind();
      let gotContent = false, hadRemote = false;
      if (file) {
        const remote = await driveRead(file.id);
        if (remote && remote.state) { state = mergeState(state, remote.state); hadRemote = true; }
        if (remote && remote.content) gotContent = takeContent(remote.content);
      }
      store(LS_STATE, state);
      const body = { app: "csharp-study", savedAt: new Date().toISOString(), state, content };
      if (file) await driveUpdate(file.id, body); else await driveCreate(body);
      cfg.lastSync = Date.now(); cfg.dirty = false; store(LS_CFG, cfg);
      const n = unlocked().length;
      syncMsg = { kind: "ok", text: `Sync ho gaya. ${n} din khule hain.` + (gotContent ? " Naya content bhi aa gaya." : "") + (hadRemote ? "" : " Drive pe nayi file ban gayi.") };
    } catch (e) {
      syncMsg = { kind: "bad", text: (e && e.message) || "Sync nahi ho paya." };
    }
    syncing = false; paintChip(); render();
  }

  /* ---------- files ---------- */
  function readJsonFile(input, done) {
    const f = input.files && input.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => { let j = null; try { j = JSON.parse(String(r.result).replace(/^\uFEFF/, "")); } catch { /* invalid */ } input.value = ""; done(j); };
    r.readAsText(f);
  }
  function download(name, obj) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 1)], { type: "application/json" })); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  /* ---------- actions ---------- */
  const go = h => { if (location.hash === h) render(); else location.hash = h; };
  const keepTyped = () => { const f = $("#fillIn"); if (f && run && run.kind === "fill") run.typed = f.value; };
  const ACT = {
    go: el => go(el.dataset.to),
    lockedMsg: () => toast("Ye din abhi lock hai. Sync tab me marker aage badhao."),
    mark: el => {
      const id = el.dataset.unit || null; if (id === state.doneThrough) return;
      state.doneThrough = id; state.doneAt = Date.now();
      const d = dayRec(); if (!d.done && !d.c) d.ct = Math.min(GOAL_C, dueCards().length);   // newly opened days change today's card target
      saveState(); render();
      toast(id ? `${unlocked().length} din khul gaye. Doosre device ke liye Sync dabao.` : "Marker hata diya.");
    },
    pickMode: el => { quizPick.mode = el.dataset.mode; render(); },
    pickScope: el => { quizPick.scope = el.dataset.scope; render(); },
    pickN: el => { quizPick.n = Number(el.dataset.n); render(); },
    quizStart: () => ({ quiz: startQuiz, fill: startFill, iv: startIv }[quizPick.mode] || startQuiz)(quizPick.scope, quizPick.n),
    quickQuiz: () => startQuiz("mix", 10),
    quickIv: () => startIv("mix", 5),
    quickFill: () => startFill("mix", 5),
    wrongQuiz: () => startQuiz("wrong", 10),
    unitQuiz: el => startQuiz(el.dataset.unit, 10),
    unitFill: el => startFill(el.dataset.unit, 10),
    unitIv: el => startIv(el.dataset.unit, 10),
    unitCards: el => { const u = unitById(el.dataset.unit); startCards(u.cards.map(c => ({ ...c, unit: u.id })), u.id); },
    cardsStart: () => startCards(dueCards(), "due"),
    cardsPractice: () => startCards(shuffle(unlocked().flatMap(u => u.cards.map(c => ({ ...c, unit: u.id })))).slice(0, 10), "mix"),
    answer: el => {
      if (!run || run.kind !== "quiz" || run.picked != null) return;
      const q = run.items[run.i], k = Number(el.dataset.k), ok = k === q.ans, s = state.quiz[q.id] || { r: 0, w: 0 };
      run.picked = k; run.results[run.i] = ok ? 1 : 0; if (ok) run.right++;
      state.quiz[q.id] = { r: (s.r || 0) + (ok ? 1 : 0), w: (s.w || 0) + (ok ? 0 : 1), last: ok ? 1 : 0, t: Date.now() };
      bump("q"); saveState(); render();
    },
    next: () => {   // MCQ and fill-in
      run.i++; run.picked = null; run.checked = null; run.typed = ""; doubtEdit = null;
      if (run.i >= run.items.length) logRun(run.right, run.items.length);
      render(); window.scrollTo(0, 0);
    },
    fillCheck: () => fillCheck(),
    ivShow: () => { run.shown = true; render(); },
    ivRate: el => {
      const q = run.items[run.i], s = Number(el.dataset.s), prev = state.iv[q.id] || { n: 0 };
      state.iv[q.id] = { s, n: (prev.n || 0) + 1, t: Date.now() };
      run.counts[s]++; run.i++; run.shown = false; doubtEdit = null; bump("q");
      if (run.i >= run.items.length) logRun(run.counts[2], run.items.length); else saveState();
      render(); window.scrollTo(0, 0);
    },
    mockStart: () => startMock(),
    mockAnswer: el => { const k = Number(el.dataset.k); run.picks[run.i] = run.picks[run.i] === k ? null : k; render(); },
    mockGo: el => { const i = Number(el.dataset.i); if (i >= 0 && i < run.items.length) { run.i = i; run.confirm = false; render(); window.scrollTo(0, 0); } },
    mockAsk: () => { run.confirm = true; render(); },
    mockBack: () => { run.confirm = false; render(); },
    mockSubmit: () => submitMock(false),
    mockPick: el => { mockSel = Number(el.dataset.i); render(); },
    quit: () => { const back = run && run.kind === "cards" ? "#/cards" : "#/quiz"; endRun(); go(back); },
    cardShow: () => { run.shown = true; render(); },
    cardYes: () => gradeCard(true),
    cardNo: () => gradeCard(false),
    doubt: el => {
      keepTyped();
      const k = el.dataset.k, id = el.dataset.id, key = k + ":" + id, cur = state.doubts[key];
      if (!cur || cur.del) {
        const it = findItem(k, id); if (!it) return;
        state.doubts[key] = { k, id, unit: it.unit, text: it.text.slice(0, 300), code: it.code, ans: it.ans.slice(0, 300), note: "", t: Date.now() };
        saveState(); doubtEdit = key; toast("Doubt list me jud gaya.");
      } else doubtEdit = doubtEdit === key ? null : key;
      render();
    },
    doubtSave: () => {
      keepTyped();
      const d = state.doubts[doubtEdit]; if (d && !d.del) { d.note = (($("#doubtNote") || {}).value || "").trim().slice(0, 500); d.t = Date.now(); saveState(); }
      doubtEdit = null; render();
    },
    doubtDel: el => { keepTyped(); state.doubts[el.dataset.key] = { del: 1, t: Date.now() }; doubtEdit = null; saveState(); render(); },
    doubtCopy: () => copyText(doubtsText()),
    sync: () => sync(),
    saveCid: () => {
      const v = ($("#cid").value || "").trim();
      if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(v)) { syncMsg = { kind: "bad", text: "Ye Client ID sahi nahi lag raha. Wo '...apps.googleusercontent.com' pe khatam hota hai." }; return render(); }
      cfg.clientId = v; store(LS_CFG, cfg); syncMsg = { kind: "ok", text: "Client ID save ho gaya. Ab Sync dabao." }; paintChip(); render(); loadGis().catch(() => { });
    },
    clearCid: () => { cfg.clientId = ""; token = null; store(LS_CFG, cfg); syncMsg = null; paintChip(); render(); },
    backup: () => download(`csharp-study-backup-${today()}.json`, { app: "csharp-study", savedAt: new Date().toISOString(), state, content })
  };
  document.addEventListener("click", e => { const el = e.target.closest("[data-act]"); if (!el || el.disabled) return; const f = ACT[el.dataset.act]; if (f) { e.preventDefault(); f(el); } });
  document.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.id === "fillIn") { e.preventDefault(); fillCheck(); } });
  document.addEventListener("change", e => {
    if (e.target.id === "packFile") readJsonFile(e.target, j => {
      if (!validPack(j)) return toast("Ye content file sahi nahi hai.");
      if (!takeContent(j)) return toast("Ye content pehle se hai (ya purana hai).");
      cfg.dirty = true; store(LS_CFG, cfg); paintChip(); render(); toast(`Naya content aa gaya: ${units().length} din. Ab Sync dabao.`);
    });
    if (e.target.id === "restoreFile") readJsonFile(e.target, j => {
      if (!j || !j.state) return toast("Ye backup file sahi nahi hai.");
      state = mergeState(state, j.state); if (j.content) takeContent(j.content);
      saveState(); render(); toast("Backup wapas aa gaya.");
    });
  });

  /* ---------- router ---------- */
  function render() {
    const parts = (location.hash || "#/home").slice(2).split("/"), tab = parts[0] || "home";
    let html;
    if (tab === "read") html = parts[1] ? viewUnit(parts[1]) : viewRead();
    else if (tab === "quiz") html = parts[1] === "run" ? viewQuizRun() : viewQuiz();
    else if (tab === "cards") html = parts[1] === "run" ? viewCardsRun() : viewCards();
    else if (tab === "sync") html = viewSync();
    else if (tab === "doubts") html = viewDoubts();
    else html = viewHome();
    $("#app").innerHTML = html;
    const nav = tab === "doubts" ? "home" : tab;
    document.querySelectorAll(".tabs a").forEach(a => { if (a.dataset.tab === nav) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    const f = $("#fillIn"); if (f && !$("#doubtNote")) f.focus({ preventScroll: true });   // typing mode: keep the keyboard ready
    if (tab === "sync" && clientId() && navigator.onLine) loadGis().catch(() => { });   // so the Sync tap can open the Google popup at once
  }
  let lastHash = null;
  window.addEventListener("hashchange", () => { if (run && !/\/run$/.test(location.hash)) endRun(); doubtEdit = null; render(); if (location.hash !== lastHash) window.scrollTo(0, 0); lastHash = location.hash; });
  window.addEventListener("online", paintChip);

  /* ---------- start ---------- */
  paintChip(); render();
  // Pull the newest content pack at start, and again whenever the app comes back to the front
  // (an installed app can stay open in the background for days).
  let lastPull = 0;
  function pullContent() {
    if (Date.now() - lastPull < 60000) return;
    lastPull = Date.now();
    const first = !content;
    fetch("content.json", { cache: "no-cache" }).then(r => r.ok ? r.json() : null).then(p => {
      if (p && takeContent(p)) { if (!run) render(); if (!first) toast(`Naya content aa gaya: ${units().length} din.`); }
      else if (!content) render();
    }).catch(() => { lastPull = 0; });
  }
  pullContent();
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pullContent(); });
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register("sw.js").catch(() => { });
})();
