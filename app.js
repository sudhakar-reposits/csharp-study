/* C# Study app.
   - Content pack (notes, flashcards, quiz) comes from content.json, a file picked on the PC, or Google Drive.
   - Progress lives in localStorage and is merged with one JSON file in the user's Google Drive on Sync.
   - Only the days marked "yahan tak padh liya" are unlocked for quiz / cards / notes. */
(function () {
  "use strict";

  const LS_STATE = "studyapp.state.v1", LS_CONTENT = "studyapp.content.v1", LS_CFG = "studyapp.cfg.v1";
  const DRIVE_FILE = "csharp-study-app-data.json";
  const SCOPE = "https://www.googleapis.com/auth/drive.file";
  const NEXT_DAYS = { 1: 1, 2: 3, 3: 7, 4: 14, 5: 30 };   // flashcard box -> days until it comes back

  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const iso = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const today = () => iso(new Date());
  const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); return iso(new Date(y, m - 1, d + n)); };
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  function load(key, fallback) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } }
  function store(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch { return false; } }

  const blankState = () => ({ v: 1, doneThrough: null, doneAt: 0, cards: {}, quiz: {}, log: [], days: {}, updatedAt: 0 });
  let state = Object.assign(blankState(), load(LS_STATE, {}));
  let content = load(LS_CONTENT, null);
  let cfg = Object.assign({ clientId: "", lastSync: 0, dirty: false }, load(LS_CFG, {}));
  let run = null;          // quiz / cards session in progress (memory only)
  let syncMsg = null;      // { kind: "ok" | "bad" | "info", text }
  let syncing = false;
  let quizPick = { scope: "mix", n: 10 };

  function saveState() { state.updatedAt = Date.now(); cfg.dirty = true; store(LS_STATE, state); store(LS_CFG, cfg); paintChip(); }
  function touchDay() { const t = today(); state.days[t] = (state.days[t] || 0) + 1; }

  /* ---------- content + progress helpers ---------- */
  const units = () => (content && content.units) || [];
  function unlocked() { const i = units().findIndex(u => u.id === state.doneThrough); return i < 0 ? [] : units().slice(0, i + 1); }
  const unitById = id => units().find(u => u.id === id);
  function stats(us) { let r = 0, w = 0, seen = 0, total = 0; for (const u of us) for (const q of u.quiz) { total++; const s = state.quiz[q.id]; if (s) { seen++; r += s.r || 0; w += s.w || 0; } } return { r, w, seen, total, pct: r + w ? Math.round(100 * r / (r + w)) : null }; }
  function dueCards(us = unlocked()) { const t = today(), out = []; for (const u of us) for (const c of u.cards) { const s = state.cards[c.id]; if (!s || s.due <= t) out.push({ ...c, unit: u.id }); } return out; }
  function wrongQs(us = unlocked()) { const out = []; for (const u of us) for (const q of u.quiz) { const s = state.quiz[q.id]; if (s && s.last === 0) out.push({ ...q, unit: u.id }); } return out; }
  function streak() { let d = today(), n = 0; if (!state.days[d]) d = addDays(d, -1); while (state.days[d]) { n++; d = addDays(d, -1); } return n; }
  function ago(ms) { if (!ms) return "kabhi nahi"; const m = Math.floor((Date.now() - ms) / 60000); if (m < 1) return "abhi"; if (m < 60) return m + " min pehle"; const h = Math.floor(m / 60); if (h < 24) return h + " ghante pehle"; return Math.floor(h / 24) + " din pehle"; }
  const clientId = () => ((window.STUDY_CONFIG && window.STUDY_CONFIG.googleClientId) || cfg.clientId || "").trim();

  function mergeState(a, b) {
    const m = blankState(), newer = (b.doneAt || 0) > (a.doneAt || 0) ? b : a;
    m.doneThrough = newer.doneThrough || null; m.doneAt = newer.doneAt || 0;
    for (const k of ["cards", "quiz"]) {
      const A = a[k] || {}, B = b[k] || {};
      for (const id of new Set([...Object.keys(A), ...Object.keys(B)])) m[k][id] = !A[id] ? B[id] : !B[id] ? A[id] : ((B[id].t || 0) > (A[id].t || 0) ? B[id] : A[id]);
    }
    const seen = new Map();
    for (const e of [...(a.log || []), ...(b.log || [])]) seen.set(e.t + "|" + e.k, e);
    m.log = [...seen.values()].sort((p, q) => p.t - q.t).slice(-300);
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

  /* ---------- views ---------- */
  function viewHome() {
    const all = units(), un = unlocked();
    if (!all.length) return `<div class="empty">Content nahi mila. Internet on karke app dobara kholo, ya Sync tab se content file chuno.</div>`;
    if (!un.length) return `<div class="stack">
      <div class="card stack"><h1>Shuru karein</h1>
        <p class="mute">Pehle batao kahan tak padh liya hai. Utne dino ke notes, cards aur quiz khul jaayenge.</p>
        <a class="btn pri block" href="#/sync">Kahan tak padha, mark karo</a></div></div>`;
    const due = dueCards().length, st = stats(un), wrong = wrongQs().length, sk = streak();
    const weak = un.map(u => ({ u, s: stats([u]) })).filter(x => x.s.r + x.s.w >= 5 && x.s.pct < 80).sort((a, b) => a.s.pct - b.s.pct).slice(0, 3);
    const fresh = un.filter(u => stats([u]).seen === 0);
    const last = state.log.slice(-4).reverse();
    return `<div class="stack">
      <div class="tiles">
        <div class="tile"><b>${un.length}<span> / ${all.length}</span></b><span>din padh liye</span>${meter(100 * un.length / all.length)}</div>
        <div class="tile"><b>${sk}</b><span>din ki streak</span></div>
        <div class="tile"><b>${due}</b><span>cards aaj ke liye</span></div>
        <div class="tile"><b>${pctText(st)}</b><span>quiz me sahi (${st.seen}/${st.total} dekhe)</span></div>
      </div>
      <div class="card stack"><h2>Aaj ka revision</h2>
        <button class="btn pri block" data-act="cardsStart" ${due ? "" : "disabled"}>${due ? `Aaj ke cards (${Math.min(due, 20)})` : "Aaj ke cards ho gaye"}</button>
        <div class="btn-row">
          <button class="btn" data-act="quickQuiz">10 sawal ka quiz</button>
          <button class="btn" data-act="wrongQuiz" ${wrong ? "" : "disabled"}>Galtiyan dobara (${wrong})</button>
        </div></div>
      ${weak.length ? `<div class="card"><h2>Kamzor topics</h2><ul class="list">${weak.map(x => `<li><a class="item" href="#/read/${x.u.id}">${whenBox(x.u)}<span class="body"><b>${esc(x.u.title)}</b><span>${x.s.r} sahi, ${x.s.w} galat</span></span><span class="end">${x.s.pct}%</span></a></li>`).join("")}</ul></div>` : ""}
      ${fresh.length ? `<div class="card"><h2>Abhi tak quiz nahi diya</h2><ul class="list">${fresh.slice(0, 3).map(u => `<li><button class="item" data-act="unitQuiz" data-unit="${u.id}">${whenBox(u)}<span class="body"><b>${esc(u.title)}</b><span>${u.quiz.length} sawal</span></span><span class="end">Shuru</span></button></li>`).join("")}</ul></div>` : ""}
      ${last.length ? `<div class="card"><h2>Pichhla kaam</h2><ul class="list">${last.map(e => `<li><div class="item" style="cursor:default"><span class="body"><b>${e.k === "quiz" ? "Quiz" : "Cards"}: ${esc(scopeName(e.u))}</b><span>${ago(e.t)}</span></span><span class="end">${e.s} / ${e.n}</span></div></li>`).join("")}</ul></div>` : ""}
    </div>`;
  }
  function scopeName(id) { if (id === "mix") return "sab topics"; if (id === "wrong") return "galtiyan"; if (id === "due") return "aaj ke cards"; const u = unitById(id); return u ? u.label + " " + u.title : id; }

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
    return `<div class="stack">
      <a class="link" href="#/read" style="text-decoration:none">&larr; Saare din</a>
      <div><h1>${esc(u.title)}</h1><div class="mute small">${esc(u.label)} ${esc(u.day || "")} &middot; ${esc(u.week)}</div></div>
      <div class="btn-row"><button class="btn pri" data-act="unitQuiz" data-unit="${u.id}">Quiz (${u.quiz.length})</button><button class="btn" data-act="unitCards" data-unit="${u.id}">Cards (${u.cards.length})</button></div>
      ${u.notes.map(n => `<div class="card note"><h3>${esc(n.h)}</h3>${n.html}</div>`).join("")}
      ${u.links && u.links.length ? `<div class="card"><h2>Aur padhna ho to (free)</h2><div class="links">${u.links.map(l => `<a href="${esc(l.u)}" target="_blank" rel="noopener">${esc(l.t)}<span>${esc(l.s)} &nearr;</span></a>`).join("")}</div></div>` : ""}
    </div>`;
  }

  function viewQuiz() {
    const un = unlocked();
    if (!un.length) return viewHome();
    const wrong = wrongQs().length;
    const scopes = [["mix", "Sab topics"], ...un.map(u => [u.id, u.label + " " + u.title]), ...(wrong ? [["wrong", `Meri galtiyan (${wrong})`]] : [])];
    if (!scopes.some(s => s[0] === quizPick.scope)) quizPick.scope = "mix";
    return `<div class="stack"><h1>Quiz</h1>
      <div class="card stack"><h2>Kis topic ka?</h2><div class="seg">${scopes.map(([id, name]) => `<button data-act="pickScope" data-scope="${id}" aria-pressed="${quizPick.scope === id}">${esc(name)}</button>`).join("")}</div></div>
      <div class="card stack"><h2>Kitne sawal?</h2><div class="seg">${[5, 10, 20].map(n => `<button data-act="pickN" data-n="${n}" aria-pressed="${quizPick.n === n}">${n}</button>`).join("")}</div></div>
      <button class="btn pri block" data-act="quizStart">Quiz shuru karo</button></div>`;
  }

  function viewQuizRun() {
    if (!run || run.kind !== "quiz") return viewQuiz();
    if (run.i >= run.items.length) return viewQuizDone();
    const q = run.items[run.i], picked = run.picked;
    return `<div class="stack">
      <div class="prog"><span>${run.i + 1} / ${run.items.length}</span>${meter(100 * run.i / run.items.length)}<button class="link" data-act="quit">Band karo</button></div>
      <div class="card stack"><div class="q">${q.q}</div>${q.code ? `<pre>${esc(q.code)}</pre>` : ""}</div>
      <div class="opts">${q.opts.map((o, k) => `<button class="opt ${picked == null ? "" : k === q.ans ? "right" : k === picked ? "wrong" : ""}" data-act="answer" data-k="${k}" ${picked == null ? "" : "disabled"}><span class="k">${"ABCD"[k]}</span><span>${o}</span></button>`).join("")}</div>
      ${picked == null ? "" : `<div class="why ${picked === q.ans ? "good" : "bad"}"><b>${picked === q.ans ? "Sahi!" : "Galat."}</b> ${q.why}</div>
        <button class="btn pri block" data-act="next">${run.i + 1 < run.items.length ? "Agla sawal" : "Result dekho"}</button>`}
    </div>`;
  }

  function viewQuizDone() {
    const n = run.items.length, s = run.right, miss = run.items.filter((q, i) => run.results[i] === 0);
    const line = s === n ? "Poore sahi. Shabash!" : s / n >= 0.8 ? "Bahut badhiya." : s / n >= 0.5 ? "Theek hai. Galat wale neeche dekho." : "Is topic ke notes ek baar dobara padho.";
    return `<div class="stack">
      <div class="card score"><b>${s} / ${n}</b><span class="mute">${line}</span></div>
      ${miss.length ? `<div class="card stack"><h2>Galat hue (${miss.length})</h2>${miss.map(q => `<div class="stack" style="border-top:1px solid var(--line);padding-top:10px"><div><b>${q.q}</b></div>${q.code ? `<pre>${esc(q.code)}</pre>` : ""}<div class="why good"><b>Sahi jawab:</b> ${q.opts[q.ans]}<br>${q.why}</div></div>`).join("")}</div>` : ""}
      <div class="btn-row"><button class="btn" data-act="wrongQuiz" ${wrongQs().length ? "" : "disabled"}>Galtiyan dobara</button><button class="btn pri" data-act="go" data-to="#/quiz">Naya quiz</button></div>
      <a class="btn block" href="#/home">Home</a></div>`;
  }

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
    return `<div class="stack">
      <div class="prog"><span>${run.i + 1} / ${run.items.length}</span>${meter(100 * run.i / run.items.length)}<button class="link" data-act="quit">Band karo</button></div>
      <div class="card flash"><div class="mute small">${u ? esc(u.label + " " + u.title) : ""}</div><div class="q">${c.q}</div>${run.shown ? `<div class="a">${c.a}</div>` : ""}</div>
      ${run.shown ? `<div class="btn-row"><button class="btn" data-act="cardNo">Nahi aata</button><button class="btn pri" data-act="cardYes">Aata hai</button></div>` : `<button class="btn pri block" data-act="cardShow">Jawab dekho</button>`}
    </div>`;
  }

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
        <p class="mute small">Abhi: ${st}${content ? `, pack ${esc(content.pack.replace("T", " ").slice(0, 16))}` : ""}. Naya study material banne pe PC par <code>E:\\Personal\\Plan\\app\\content.json</code> chuno, phir Sync dabao: phone pe bhi aa jaayega.</p>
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

  /* ---------- quiz + cards logic ---------- */
  function pickQuestions(scope, n) {
    const un = unlocked();
    let pool = scope === "wrong" ? wrongQs(un) : (scope === "mix" ? un : un.filter(u => u.id === scope)).flatMap(u => u.quiz.map(q => ({ ...q, unit: u.id })));
    const weight = q => { const s = state.quiz[q.id]; return !s ? 3 : s.last === 0 ? 4 : 1; };
    pool = pool.map(q => ({ q, k: Math.pow(Math.random(), 1 / weight(q)) })).sort((a, b) => b.k - a.k).map(x => x.q);   // weighted sample
    return shuffle(pool.slice(0, n));
  }
  function startQuiz(scope, n) {
    const items = pickQuestions(scope, n);
    if (!items.length) { toast("Is topic me sawal nahi mile."); return; }
    run = { kind: "quiz", scope, items, i: 0, picked: null, right: 0, results: [] };
    go("#/quiz/run");
  }
  function finishRun() {
    state.log.push({ t: Date.now(), k: run.kind, u: run.scope, s: run.right, n: run.kind === "quiz" ? run.items.length : run.total });
    state.log = state.log.slice(-300); touchDay(); saveState();
  }
  function startCards(list, scope) {
    if (!list.length) { toast("Abhi koi card baaki nahi."); return; }
    run = { kind: "cards", scope, items: shuffle(list.slice()).slice(0, 20), i: 0, shown: false, right: 0, total: 0, again: new Set() };
    run.total = run.items.length; go("#/cards/run");
  }
  function gradeCard(knew) {
    const c = run.items[run.i], prev = state.cards[c.id] || { b: 0 }, first = !run.again.has(c.id);
    if (first) {
      const b = knew ? Math.min(5, Math.max(2, (prev.b || 0) + 1)) : 1;   // known: at least box 2 (3 days); missed: box 1 (tomorrow)
      state.cards[c.id] = { b, due: addDays(today(), knew ? NEXT_DAYS[b] : 1), t: Date.now() };
      if (knew) run.right++; else { run.again.add(c.id); run.items.push(c); }   // show a missed card once more this session
    }
    run.i++; run.shown = false;
    if (run.i >= run.items.length) finishRun(); else saveState();
    render();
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
  const ACT = {
    go: el => go(el.dataset.to),
    lockedMsg: () => toast("Ye din abhi lock hai. Sync tab me marker aage badhao."),
    mark: el => {
      const id = el.dataset.unit || null; if (id === state.doneThrough) return;
      state.doneThrough = id; state.doneAt = Date.now(); saveState(); render();
      toast(id ? `${unlocked().length} din khul gaye. Doosre device ke liye Sync dabao.` : "Marker hata diya.");
    },
    pickScope: el => { quizPick.scope = el.dataset.scope; render(); },
    pickN: el => { quizPick.n = Number(el.dataset.n); render(); },
    quizStart: () => startQuiz(quizPick.scope, quizPick.n),
    quickQuiz: () => startQuiz("mix", 10),
    wrongQuiz: () => startQuiz("wrong", 10),
    unitQuiz: el => startQuiz(el.dataset.unit, 10),
    unitCards: el => { const u = unitById(el.dataset.unit); startCards(u.cards.map(c => ({ ...c, unit: u.id })), u.id); },
    cardsStart: () => startCards(dueCards(), "due"),
    cardsPractice: () => startCards(shuffle(unlocked().flatMap(u => u.cards.map(c => ({ ...c, unit: u.id })))).slice(0, 10), "mix"),
    answer: el => {
      if (!run || run.picked != null) return;
      const q = run.items[run.i], k = Number(el.dataset.k), ok = k === q.ans, s = state.quiz[q.id] || { r: 0, w: 0 };
      run.picked = k; run.results[run.i] = ok ? 1 : 0; if (ok) run.right++;
      state.quiz[q.id] = { r: (s.r || 0) + (ok ? 1 : 0), w: (s.w || 0) + (ok ? 0 : 1), last: ok ? 1 : 0, t: Date.now() };
      saveState(); render();
    },
    next: () => { run.i++; run.picked = null; if (run.i >= run.items.length) finishRun(); render(); window.scrollTo(0, 0); },
    quit: () => { const back = run && run.kind === "cards" ? "#/cards" : "#/quiz"; run = null; go(back); },
    cardShow: () => { run.shown = true; render(); },
    cardYes: () => gradeCard(true),
    cardNo: () => gradeCard(false),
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
    else html = viewHome();
    $("#app").innerHTML = html;
    document.querySelectorAll(".tabs a").forEach(a => { if (a.dataset.tab === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    if (tab === "sync" && clientId() && navigator.onLine) loadGis().catch(() => { });   // so the Sync tap can open the Google popup at once
  }
  let lastHash = null;
  window.addEventListener("hashchange", () => { if (run && !/\/run$/.test(location.hash)) run = null; render(); if (location.hash !== lastHash) window.scrollTo(0, 0); lastHash = location.hash; });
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
