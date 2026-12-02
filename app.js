// PC web planner. Reads and writes the same Firestore data as the phone app:
// users/{uid}/days/{yyyy-MM-dd} and users/{uid}/meta/main, each { json, updatedAt, device }.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore, collection, doc, onSnapshot, setDoc, getDoc, updateDoc, addDoc, deleteDoc, arrayUnion, arrayRemove, Bytes,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBFK6Vicph-Ko2sYSwXiP7p0O8eQyFzvps",
  authDomain: "franklin-planner-b419a.firebaseapp.com",
  projectId: "franklin-planner-b419a",
  storageBucket: "franklin-planner-b419a.firebasestorage.app",
  messagingSenderId: "729497032469",
  appId: "1:729497032469:web:97c197171024a9d11a3b1c",
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (id) => document.getElementById(id);
const STATUS = {
  OPEN: { sym: "", label: "미완료" },
  DONE: { sym: "✓", label: "완료" },
  IN_PROGRESS: { sym: "●", label: "진행 중" },
  FORWARDED: { sym: "→", label: "이월" },
  DELEGATED: { sym: "◯", label: "위임" },
  DELETED: { sym: "✕", label: "삭제" },
};
const SAW = { "-1": "신체", "-2": "정신", "-3": "영적", "-4": "사회·정서" };
const SAW_FULL = [
  [-1, "신체 (운동·휴식·건강)"], [-2, "정신 (독서·배움·계획)"], [-3, "영적 (가치·성찰·명상)"], [-4, "사회·정서 (관계·봉사)"],
];
const ISO_DAY = { 1: "월", 2: "화", 3: "수", 4: "목", 5: "금", 6: "토", 7: "일" };
const WEEK_ORDER = [7, 1, 2, 3, 4, 5, 6];
const VIEWS = { family: "family-view", day: "day-view", week: "week-view", month: "month-view", notebook: "notebook-view", compass: "compass-view", recurring: "recurring-view", ai: "ai-view" };
const DOW = "일월화수목금토";

const state = {
  uid: null,
  days: new Map(), // date -> day object
  meta: null,
  current: iso(new Date()),
  week: null, // Sunday of the week shown in the week tab
  month: null, // "yyyy-MM" shown in the month tab
  tab: "day",
  editingNote: false,
  showClosed: false,
  routineWeekend: false,
  nbOnlyOpen: false,
  unsubs: [],
  family: null, // { id, members, names }
  familyItems: [],
  familyUnsubs: [],
};

// ---------- dates ----------
function pad(n) { return String(n).padStart(2, "0"); }
function iso(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function parse(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
function addDays(s, n) { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); }
function label(s) { const d = parse(s); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`; }
function shortDate(s) { const d = parse(s); return `${d.getMonth() + 1}/${d.getDate()}`; }
function weekStart(s) { const d = parse(s); d.setDate(d.getDate() - d.getDay()); return iso(d); }
function nowHM() { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
let idSeq = 0;
function newId() { return Date.now() * 1000 + (idSeq++ % 1000); }

// ---------- data ----------
function emptyDay() { return { tasks: [], appointments: [], note: "", reflection: { good: "", improve: "", tomorrow: "" }, routine: [] }; }
function getDay(date) {
  const d = state.days.get(date);
  const base = emptyDay();
  if (!d) return base;
  const copy = JSON.parse(JSON.stringify(d));
  return { ...base, ...copy, reflection: { ...base.reflection, ...(copy.reflection || {}) } };
}
const pOrder = { A: 0, B: 1, C: 2 };
function sorted(tasks) {
  return [...tasks].sort((a, b) => (pOrder[a.p] - pOrder[b.p]) || (a.order - b.order) || (a.created - b.created));
}
function labels(tasks) {
  const n = {};
  const out = {};
  for (const t of sorted(tasks)) { n[t.p] = (n[t.p] || 0) + 1; out[t.id] = t.p + n[t.p]; }
  return out;
}
function nextOrder(day, p) { return Math.max(0, ...day.tasks.filter((t) => t.p === p).map((t) => t.order)) + 1; }
const isOpen = (t) => t.status === "OPEN" || t.status === "IN_PROGRESS";

const pendingSaves = new Map();
function saveDay(date, day, delay = 0) {
  state.days.set(date, day);
  clearTimeout(pendingSaves.get(date));
  const write = () => {
    pendingSaves.delete(date);
    setSaveState("저장 중…");
    setDoc(doc(db, "users", state.uid, "days", date), { json: JSON.stringify(day), updatedAt: Date.now(), device: "web" })
      .then(() => setSaveState("저장됨 " + nowHM()))
      .catch((e) => setSaveState("저장 실패: " + e.message));
  };
  if (delay) pendingSaves.set(date, setTimeout(write, delay)); else write();
}
function saveMeta(meta) {
  state.meta = meta;
  setDoc(doc(db, "users", state.uid, "meta", "main"), { json: JSON.stringify(meta), updatedAt: Date.now(), device: "web" })
    .catch((e) => setSaveState("저장 실패: " + e.message));
}
function setSaveState(text) { $("save-state").textContent = text; }

// ---------- auth & listeners ----------
$("signin").onclick = async () => {
  $("login-error").textContent = "";
  try { await signInWithPopup(auth, new GoogleAuthProvider()); }
  catch (e) { $("login-error").textContent = "로그인 실패: " + e.message; }
};

onAuthStateChanged(auth, (user) => {
  state.unsubs.forEach((u) => u());
  state.unsubs = [];
  state.days.clear();
  state.meta = null;
  ai.lines = []; ai.history = []; ai.account = null;
  $("loading").hidden = true;
  if (!user) {
    state.uid = null;
    $("login").hidden = false;
    $("tabs").hidden = true;
    Object.values(VIEWS).forEach((v) => { $(v).hidden = true; });
    $("account").innerHTML = "";
    return;
  }
  state.uid = user.uid;
  $("login").hidden = true;
  $("tabs").hidden = false;
  $("account").innerHTML = `<span>${esc(user.email)}</span><button class="ghost small" id="signout">로그아웃</button>`;
  $("signout").onclick = () => signOut(auth);
  state.unsubs.push(onSnapshot(collection(db, "users", user.uid, "days"), (snap) => {
    snap.docChanges().forEach((ch) => {
      if (ch.type === "removed") { state.days.delete(ch.doc.id); return; }
      if (ch.doc.metadata.hasPendingWrites) return;
      try { state.days.set(ch.doc.id, JSON.parse(ch.doc.data().json)); } catch { /* skip bad doc */ }
    });
    render();
  }));
  state.unsubs.push(onSnapshot(doc(db, "users", user.uid, "meta", "family"), (d) => {
    switchFamily(d.exists() ? d.data().familyId : null);
  }));
  state.unsubs.push(() => switchFamily(null));
  state.unsubs.push(aiWatchAccount(user.uid));
  state.unsubs.push(onSnapshot(doc(db, "users", user.uid, "meta", "main"), (d) => {
    if (d.exists() && !d.metadata.hasPendingWrites) {
      try { state.meta = JSON.parse(d.data().json); } catch { /* ignore */ }
    }
    render();
  }));
  showTab(state.tab);
});

// ---------- tabs & navigation ----------
document.querySelectorAll("#tabs button").forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
function showTab(tab) {
  state.tab = tab;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  for (const [t, v] of Object.entries(VIEWS)) $(v).hidden = t !== tab;
  render();
}
function goTo(date) { state.current = date; state.editingNote = false; showTab("day"); }
$("prev").onclick = () => goTo(addDays(state.current, -1));
$("next").onclick = () => goTo(addDays(state.current, 1));
$("today").onclick = () => goTo(iso(new Date()));
$("date-input").onchange = (e) => { if (e.target.value) goTo(e.target.value); };
document.addEventListener("keydown", (e) => {
  if (state.tab !== "day" || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
  if (e.key === "ArrowLeft") $("prev").click();
  if (e.key === "ArrowRight") $("next").click();
});

// ---------- rendering ----------
function render() {
  if (!state.uid) return;
  try {
    renderTab();
    $("error-banner").hidden = true;
  } catch (e) {
    // Show the problem instead of leaving a blank page.
    console.error(e);
    $("error-banner").hidden = false;
    $("error-banner").textContent = "화면을 그리다 오류가 났습니다: " + e.message + " (이 문구를 알려 주세요)";
  }
}
function renderTab() {
  ({ family: renderFamily, day: renderDay, week: renderWeek, month: renderMonth, notebook: renderNotebook,
    compass: renderCompass, recurring: renderRecurring, ai: renderAi })[state.tab]();
}

function renderDay() {
  const date = state.current;
  const day = getDay(date);
  const today = iso(new Date());
  $("date-label").textContent = label(date) + (date === today ? " · 오늘" : "");
  $("date-input").value = date;
  const left = day.tasks.filter(isOpen).length;
  $("summary").textContent = day.tasks.length ? `남은 일 ${left} / ${day.tasks.length}` : "";

  const goals = Object.fromEntries((state.meta?.goals || []).map((g) => [g.id, g.title]));
  const lab = labels(day.tasks);
  const taskRow = (t) => {
    const st = STATUS[t.status] || STATUS.OPEN;
    const inactive = ["DONE", "FORWARDED", "DELETED"].includes(t.status);
    const notes = [];
    if (t.recurringId != null) notes.push("↻ 반복");
    if (t.status === "DELEGATED") notes.push(t.delegatedTo ? `위임: ${esc(t.delegatedTo)}` : "위임");
    if (t.status === "IN_PROGRESS") notes.push("진행 중");
    if (t.status === "FORWARDED") notes.push("다른 날로 이월됨");
    if (t.forwardedFrom) notes.push(`${shortDate(t.forwardedFrom)}부터 이월`);
    if (t.goalId != null && goals[t.goalId]) notes.push(`목표: ${esc(goals[t.goalId])}`);
    return `<div class="task ${t.status} ${inactive ? "inactive" : ""}" data-id="${t.id}">
      <button class="box ${t.status}" data-act="toggle" title="완료 체크">${st.sym}</button>
      <span class="label ${t.p}">${lab[t.id]}</span>
      <div class="ttext" data-act="edit" title="눌러서 수정"><span>${esc(t.text)}</span>${notes.length ? `<small>${notes.join(" · ")}</small>` : ""}</div>
      <select data-act="menu" title="상태·이월">
        <option value="">⋯</option>
        ${Object.entries(STATUS).filter(([k]) => k !== "FORWARDED").map(([k, v]) => `<option value="${k}">${v.sym ? v.sym + " " : ""}${v.label}</option>`).join("")}
        <option value="P:A">우선순위 A</option><option value="P:B">우선순위 B</option><option value="P:C">우선순위 C</option>
        <option value="FWD">→ 다음 날로 이월</option>
        <option value="REMOVE">완전히 지우기</option>
      </select>
    </div>`;
  };
  const isActive = (t) => isOpen(t) || t.status === "DELEGATED";
  const active = sorted(day.tasks).filter(isActive);
  const closed = sorted(day.tasks).filter((t) => !isActive(t));
  const doneCount = closed.filter((t) => t.status === "DONE").length;
  const otherCount = closed.length - doneCount;
  $("tasks").innerHTML = (active.map(taskRow).join("") ||
      (day.tasks.length ? `<p class="hint">오늘 할 일을 모두 마쳤습니다 ✓</p>` : `<p class="hint">할 일이 없습니다.</p>`)) +
    (closed.length ? `<details class="closed" ${state.showClosed ? "open" : ""}>
      <summary>완료한 일 ${doneCount}개${otherCount ? ` · 이월·삭제 ${otherCount}개` : ""}</summary>
      ${closed.map(taskRow).join("")}</details>` : "");
  $("tasks").querySelector("details.closed")?.addEventListener("toggle", (e) => { state.showClosed = e.target.open; });

  $("appts").innerHTML = [...day.appointments].sort((a, b) => a.time.localeCompare(b.time)).map((a) =>
    `<div class="appt" data-id="${a.id}"><span class="time">${esc(a.time)}</span><span>${esc(a.title)}</span><button class="del" title="삭제">✕</button></div>`,
  ).join("") || `<p class="hint">일정이 없습니다.</p>`;

  renderWeekGoals();
  renderFamilyToday(date);
  renderRoutineToday(date, day);

  if (!state.editingNote) $("note-view").innerHTML = noteHtml(day.note);
  $("note-view").hidden = state.editingNote;
  $("note-edit").hidden = !state.editingNote;
  $("note-toggle").textContent = state.editingNote ? "완료" : "편집";
  const ta = $("note-text");
  if (document.activeElement !== ta) ta.value = day.note;

  document.querySelectorAll("[data-refl]").forEach((el) => {
    if (document.activeElement !== el) el.value = day.reflection[el.dataset.refl] || "";
  });
}

function renderWeekGoals() {
  const meta = state.meta;
  const ws = weekStart(state.current);
  const goals = (meta?.weeklyGoals || []).filter((g) => g.weekStart === ws);
  $("week-card").hidden = !meta;
  if (!meta) return;
  const roles = Object.fromEntries((meta.roles || []).map((r) => [r.id, r.name]));
  const areas = [...new Set(goals.map((g) => g.area))];
  $("week-goals").innerHTML = areas.map((a) => `<div class="wg-area">${esc(SAW[a] ? "자기 쇄신 · " + SAW[a] : roles[a] || "역할")}</div>` +
    goals.filter((g) => g.area === a).map((g) =>
      `<label class="wg ${g.done ? "done" : ""}"><input type="checkbox" data-wg="${g.id}" ${g.done ? "checked" : ""}><span>${esc(g.text)}</span></label>`,
    ).join("")).join("") || `<p class="hint">이번 주 목표가 없습니다. 폰 앱의 주간 탭에서 정할 수 있습니다.</p>`;
}

function noteHtml(note) {
  if (!note) return "";
  return note.split("\n").map((line, i) => {
    const t = line.trimStart();
    if (t.startsWith("☐") || t.startsWith("☑")) {
      const done = t.startsWith("☑");
      return `<label class="check ${done ? "done" : ""}"><input type="checkbox" data-line="${i}" ${done ? "checked" : ""}><span>${esc(t.slice(1).trim())}</span></label>`;
    }
    if (!line.trim()) return `<div class="gap"></div>`;
    return `<div class="line">${esc(line)}</div>`;
  }).join("");
}

function toggleLine(note, i) {
  const lines = note.split("\n");
  const line = lines[i] ?? "";
  const at = [...line].findIndex((c) => c === "☐" || c === "☑");
  if (at < 0) return note;
  lines[i] = line.slice(0, at) + (line[at] === "☐" ? "☑" : "☐") + line.slice(at + 1);
  return lines.join("\n");
}

// ---------- day actions ----------
function updateDay(fn, delay = 0) {
  const date = state.current;
  const day = getDay(date);
  fn(day);
  saveDay(date, day, delay);
  if (!delay) render();
}

function forwardTask(day, fromDate, t, toDate) {
  t.status = "FORWARDED";
  const target = getDay(toDate);
  target.tasks.push({
    ...t, id: newId(), date: toDate, order: nextOrder(target, t.p), status: "OPEN",
    forwardedFrom: t.forwardedFrom || fromDate, created: Date.now(),
  });
  saveDay(toDate, target);
}

$("tasks").addEventListener("click", (e) => {
  const row = e.target.closest(".task");
  if (!row) return;
  const id = Number(row.dataset.id);
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "toggle") {
    updateDay((day) => {
      const t = day.tasks.find((x) => x.id === id);
      if (t) t.status = t.status === "DONE" ? "OPEN" : "DONE";
    });
  } else if (act === "edit") {
    const t = getDay(state.current).tasks.find((x) => x.id === id);
    if (!t) return;
    const text = prompt("할 일 수정", t.text);
    if (text && text.trim()) updateDay((day) => { day.tasks.find((x) => x.id === id).text = text.trim(); });
  }
});

$("tasks").addEventListener("change", (e) => {
  if (e.target.dataset.act !== "menu") return;
  const id = Number(e.target.closest(".task").dataset.id);
  const v = e.target.value;
  e.target.value = "";
  const date = state.current;
  if (v === "REMOVE" && !confirm("완전히 지울까요? 기록을 남기려면 ✕ 삭제를 고르세요.")) return;
  updateDay((day) => {
    const t = day.tasks.find((x) => x.id === id);
    if (!t) return;
    if (v === "FWD") forwardTask(day, date, t, addDays(date, 1));
    else if (v === "REMOVE") day.tasks = day.tasks.filter((x) => x.id !== id);
    else if (v.startsWith("P:")) { const p = v.slice(2); if (p !== t.p) { t.p = p; t.order = nextOrder(day, p); } }
    else if (STATUS[v]) {
      t.status = v;
      if (v === "DELEGATED") t.delegatedTo = (prompt("누구에게 맡겼나요?", t.delegatedTo || "") || "").trim();
    }
  });
});

$("forward-all").onclick = () => {
  const date = state.current;
  const day = getDay(date);
  const open = sorted(day.tasks).filter((t) => isOpen(t) && t.recurringId == null);
  if (!open.length) { alert("이월할 미완료 일이 없습니다. (반복 업무는 매일 새로 생기므로 이월하지 않습니다)"); return; }
  if (!confirm(`미완료 ${open.length}개를 ${label(addDays(date, 1))}로 이월할까요?`)) return;
  const next = addDays(date, 1);
  for (const t of open) forwardTask(day, date, day.tasks.find((x) => x.id === t.id), next);
  saveDay(date, day);
  render();
};

$("task-form").onsubmit = (e) => {
  e.preventDefault();
  const text = $("task-text").value.trim();
  if (!text) return;
  const p = $("task-p").value;
  updateDay((day) => {
    day.tasks.push({
      id: newId(), date: state.current, p, order: nextOrder(day, p), text, status: "OPEN",
      delegatedTo: "", goalId: null, forwardedFrom: "", created: Date.now(), recurringId: null,
    });
  });
  $("task-text").value = "";
  $("task-text").focus();
};

$("appt-form").onsubmit = (e) => {
  e.preventDefault();
  const title = $("appt-title").value.trim();
  const time = $("appt-time").value;
  if (!title || !time) return;
  updateDay((day) => { day.appointments.push({ id: newId(), date: state.current, time, title }); });
  $("appt-title").value = "";
};
$("appts").addEventListener("click", (e) => {
  if (!e.target.classList.contains("del")) return;
  const id = Number(e.target.closest(".appt").dataset.id);
  if (confirm("일정을 지울까요?")) updateDay((day) => { day.appointments = day.appointments.filter((a) => a.id !== id); });
});

$("week-goals").addEventListener("change", (e) => {
  const id = Number(e.target.dataset.wg);
  if (!id || !state.meta) return;
  const meta = JSON.parse(JSON.stringify(state.meta));
  const g = meta.weeklyGoals.find((x) => x.id === id);
  if (g) { g.done = e.target.checked; saveMeta(meta); render(); }
});

// ---------- note & reflection ----------
$("note-toggle").onclick = () => {
  state.editingNote = !state.editingNote;
  if (state.editingNote) { renderDay(); $("note-text").focus(); }
  else { flushNote(); renderDay(); }
};
function flushNote() {
  const t = pendingSaves.get(state.current);
  if (t) { clearTimeout(t); saveDay(state.current, getDay(state.current)); }
}
$("note-text").addEventListener("input", (e) => updateDay((day) => { day.note = e.target.value; }, 800));
$("note-view").addEventListener("change", (e) => {
  const i = e.target.dataset.line;
  if (i === undefined) return;
  updateDay((day) => { day.note = toggleLine(day.note, Number(i)); });
});
document.querySelectorAll("[data-insert]").forEach((b) => {
  b.onclick = () => {
    const ta = $("note-text");
    const prefix = b.dataset.insert === "time" ? `[${nowHM()}] ` : b.dataset.insert;
    const pos = ta.selectionStart;
    const v = ta.value;
    const lineStart = v.lastIndexOf("\n", pos - 1) + 1;
    let lineEnd = v.indexOf("\n", pos); if (lineEnd < 0) lineEnd = v.length;
    let text, cursor;
    if (!v.slice(lineStart, lineEnd).trim()) { text = v.slice(0, lineStart) + prefix + v.slice(lineEnd); cursor = lineStart + prefix.length; }
    else { text = v.slice(0, lineEnd) + "\n" + prefix + v.slice(lineEnd); cursor = lineEnd + 1 + prefix.length; }
    ta.value = text;
    ta.focus();
    ta.setSelectionRange(cursor, cursor);
    ta.dispatchEvent(new Event("input"));
  };
});
// Enter after a check item or bullet starts the next one; Enter on an empty one ends the list.
$("note-text").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing || e.shiftKey) return;
  const ta = e.target;
  const pos = ta.selectionStart;
  const v = ta.value;
  const lineStart = v.lastIndexOf("\n", pos - 1) + 1;
  const line = v.slice(lineStart, pos);
  const t = line.trimStart();
  const prefix = t.startsWith("☐") || t.startsWith("☑") ? "☐ " : t.startsWith("• ") ? "• " : null;
  if (!prefix) return;
  e.preventDefault();
  if (t.trim().length <= 1) {
    ta.value = v.slice(0, lineStart) + v.slice(pos);
    ta.setSelectionRange(lineStart, lineStart);
  } else {
    ta.value = v.slice(0, pos) + "\n" + prefix + v.slice(pos);
    ta.setSelectionRange(pos + 1 + prefix.length, pos + 1 + prefix.length);
  }
  ta.dispatchEvent(new Event("input"));
});
document.querySelectorAll("[data-refl]").forEach((el) => {
  el.addEventListener("input", () => updateDay((day) => { day.reflection[el.dataset.refl] = el.value; }, 800));
});
window.addEventListener("beforeunload", () => { for (const [date] of pendingSaves) saveDay(date, getDay(date)); });

// ---------- notebook ----------
$("nb-search").addEventListener("input", renderNotebook);
$("nb-all").onclick = () => { state.nbOnlyOpen = false; renderNotebook(); };
$("nb-open").onclick = () => { state.nbOnlyOpen = true; renderNotebook(); };
const openCount = (note) => note.split("\n").filter((l) => l.trimStart().startsWith("☐")).length;

function renderNotebook() {
  const q = $("nb-search").value.trim().toLowerCase();
  const all = [...state.days.entries()].filter(([, d]) => (d.note || "").trim()).sort((a, b) => b[0].localeCompare(a[0]));
  const totalOpen = all.reduce((n, [, d]) => n + openCount(d.note), 0);
  $("nb-all").textContent = `전체 ${all.length}일`;
  $("nb-open").textContent = `확인 안 한 항목 ${totalOpen}`;
  $("nb-all").classList.toggle("active", !state.nbOnlyOpen);
  $("nb-open").classList.toggle("active", state.nbOnlyOpen);
  const shown = all.filter(([, d]) => (!q || d.note.toLowerCase().includes(q)) && (!state.nbOnlyOpen || openCount(d.note) > 0));
  $("nb-list").innerHTML = shown.map(([date, d]) => {
    const open = openCount(d.note);
    return `<article class="nb-card" data-date="${date}">
      <div><span class="nb-date" data-go="${date}">${label(date)}</span>${open ? `<span class="nb-open">확인 안 한 항목 ${open}개</span>` : ""}</div>
      <div class="note">${noteHtml(d.note)}</div>
    </article>`;
  }).join("") || `<p class="hint">${all.length ? "조건에 맞는 기록이 없습니다." : "아직 기록이 없습니다."}</p>`;
}
$("nb-list").addEventListener("click", (e) => { const go = e.target.dataset.go; if (go) goTo(go); });
$("nb-list").addEventListener("change", (e) => {
  const i = e.target.dataset.line;
  const date = e.target.closest(".nb-card")?.dataset.date;
  if (i === undefined || !date) return;
  const day = getDay(date);
  day.note = toggleLine(day.note, Number(i));
  saveDay(date, day);
  renderNotebook();
});

// ---------- shared part (meta): mission, values, roles, goals, weekly goals, month notes, recurring ----------
function getMeta() {
  const base = { mission: "", values: [], roles: [], goals: [], weeklyGoals: [], monthNotes: {}, recurring: [], routines: [] };
  return { ...base, ...JSON.parse(JSON.stringify(state.meta || {})) };
}
let metaTimer = null;
function updateMeta(fn, delay = 0) {
  const meta = getMeta();
  fn(meta);
  state.meta = meta;
  clearTimeout(metaTimer);
  if (delay) metaTimer = setTimeout(() => saveMeta(state.meta), delay);
  else { saveMeta(meta); render(); }
}
function addTaskTo(date, p, text, extra = {}) {
  const day = getDay(date);
  day.tasks.push({
    id: newId(), date, p, order: nextOrder(day, p), text, status: "OPEN",
    delegatedTo: "", goalId: null, forwardedFrom: "", created: Date.now(), recurringId: null, ...extra,
  });
  saveDay(date, day);
}
function toast(msg) { setSaveState(msg); }

// ---------- modal form ----------
let modalSubmit = null;
let modalDelete = null;
function openForm(title, fields, onSave, onDelete) {
  $("modal-title").textContent = title;
  $("modal-fields").innerHTML = fields.map((f) => {
    const v = f.value ?? "";
    if (f.type === "textarea") return `<label>${esc(f.label)}<textarea name="${f.name}" rows="3">${esc(v)}</textarea></label>`;
    if (f.type === "select") {
      return `<label>${esc(f.label)}<select name="${f.name}">${f.options.map(([ov, ol]) =>
        `<option value="${esc(ov)}" ${String(ov) === String(v) ? "selected" : ""}>${esc(ol)}</option>`).join("")}</select></label>`;
    }
    if (f.type === "chips" || f.type === "multichips") {
      const kind = f.type === "chips" ? "radio" : "checkbox";
      const sel = new Set([].concat(v).map(String));
      return `<label>${esc(f.label)}</label><div class="chips" data-field="${f.name}">${f.options.map(([ov, ol]) =>
        `<label><input type="${kind}" name="${f.name}" value="${esc(ov)}" ${sel.has(String(ov)) ? "checked" : ""}><span>${esc(ol)}</span></label>`).join("")}</div>`;
    }
    return `<label>${esc(f.label)}<input name="${f.name}" type="${f.type || "text"}" value="${esc(v)}" ${f.required ? "required" : ""}></label>`;
  }).join("");
  modalSubmit = onSave;
  modalDelete = onDelete || null;
  $("modal-delete").hidden = !onDelete;
  $("modal").showModal();
  $("modal-fields").querySelector("input:not([type=radio]):not([type=checkbox]), textarea")?.focus();
}
$("modal-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData($("modal-form"));
  const values = {};
  for (const el of $("modal-fields").querySelectorAll("[name]")) {
    if (el.type === "checkbox") values[el.name] = fd.getAll(el.name);
    else values[el.name] = fd.get(el.name) ?? "";
  }
  if (modalSubmit && modalSubmit(values) === false) return;
  $("modal").close();
});
$("modal-cancel").onclick = () => $("modal").close();
$("modal-delete").onclick = () => { if (modalDelete && modalDelete() !== false) $("modal").close(); };

// ---------- week ----------
function renderWeek() {
  if (!state.week) state.week = weekStart(iso(new Date()));
  const ws = state.week;
  const today = iso(new Date());
  $("week-label").textContent = `${shortDate(ws)} ~ ${shortDate(addDays(ws, 6))}` + (ws === weekStart(today) ? " · 이번 주" : "");
  $("week-strip").innerHTML = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const date = addDays(ws, i);
    const d = state.days.get(date) || emptyDay();
    const open = d.tasks.filter(isOpen).length;
    const done = d.tasks.filter((t) => t.status === "DONE").length;
    const cls = i === 0 ? "sun" : i === 6 ? "sat" : "";
    return `<div class="wday ${date === today ? "today" : ""}" data-go="${date}">
      <div class="dn ${cls}">${DOW[i]}</div><div class="dd">${parse(date).getDate()}</div>
      <div class="stat">${open + done ? `${done}/${open + done}` : ""}</div>
      <div class="ap">${d.appointments.length ? `일정 ${d.appointments.length}` : ""}</div>
      <div class="rt">${routineStat(date, d)}</div>
      <div class="fm">${famCount(date) ? `가족 ${famCount(date)}` : ""}</div></div>`;
  }).join("");
  const weekFam = state.family ? state.familyItems.filter((i) => i.type === "event" && i.date >= ws && i.date <= addDays(ws, 6))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)) : [];
  $("week-family").hidden = !state.family;
  $("week-family-list").innerHTML = weekFam.map((i) => famRow(i, { showDate: true })).join("") ||
    `<p class="hint">이번 주 가족 일정이 없습니다. <a href="#" data-goto="family">가족</a> 탭에서 추가할 수 있습니다.</p>`;
  const meta = getMeta();
  const goalsOf = (area) => meta.weeklyGoals.filter((g) => g.weekStart === ws && g.area === area);
  const areaHtml = (area, name) => `<div class="area" data-area="${area}"><h3>${esc(name)}</h3>
    ${goalsOf(area).map((g) => `<div class="row ${g.done ? "done" : ""}" data-wgid="${g.id}">
      <input type="checkbox" data-act="wg-toggle" ${g.done ? "checked" : ""}>
      <div class="grow"><span>${esc(g.text)}</span></div>
      <div class="actions"><button class="icon" data-act="wg-today" title="날짜·우선순위를 정해 할 일로 계획">할 일로 계획</button>
      <button class="icon" data-act="wg-del" title="삭제">✕</button></div></div>`).join("")}
    <form class="addrow" data-act="wg-add"><input placeholder="이번 주 목표 추가 (Enter)" autocomplete="off"></form></div>`;
  $("week-saw").innerHTML = SAW_FULL.map(([a, n]) => areaHtml(a, n)).join("");
  $("week-roles").innerHTML = meta.roles.map((r) => areaHtml(r.id, r.name)).join("") ||
    `<p class="hint">역할이 없습니다. <a href="#" data-goto="compass">가치·목표</a> 탭에서 역할을 추가하세요.</p>`;
}
$("week-prev").onclick = () => { state.week = addDays(state.week, -7); renderWeek(); };
$("week-next").onclick = () => { state.week = addDays(state.week, 7); renderWeek(); };
$("week-this").onclick = () => { state.week = weekStart(iso(new Date())); renderWeek(); };
$("day-view").addEventListener("click", (e) => { if (e.target.dataset.goto) showTab(e.target.dataset.goto); });
$("routine-today").addEventListener("change", (e) => {
  const id = Number(e.target.dataset.rt);
  if (!id) return;
  updateDay((day) => {
    const set = new Set(day.routine || []);
    if (e.target.checked) set.add(id); else set.delete(id);
    day.routine = [...set];
  });
});
$("week-strip").addEventListener("click", (e) => { const go = e.target.closest("[data-go]")?.dataset.go; if (go) goTo(go); });
$("week-view").addEventListener("click", (e) => {
  if (e.target.dataset.goto) { e.preventDefault(); showTab(e.target.dataset.goto); return; }
  const act = e.target.dataset.act;
  const row = e.target.closest("[data-wgid]");
  if (!row || !act) return;
  const id = Number(row.dataset.wgid);
  if (act === "wg-del") updateMeta((m) => { m.weeklyGoals = m.weeklyGoals.filter((g) => g.id !== id); });
  if (act === "wg-today") {
    const g = getMeta().weeklyGoals.find((x) => x.id === id);
    if (g) planTask(g.text, null);
  }
});
$("week-view").addEventListener("change", (e) => {
  if (e.target.dataset.act !== "wg-toggle") return;
  const id = Number(e.target.closest("[data-wgid]").dataset.wgid);
  updateMeta((m) => { const g = m.weeklyGoals.find((x) => x.id === id); if (g) g.done = e.target.checked; });
});
$("week-view").addEventListener("submit", (e) => {
  if (e.target.dataset.act !== "wg-add") return;
  e.preventDefault();
  const input = e.target.querySelector("input");
  const text = input.value.trim();
  if (!text) return;
  const area = Number(e.target.closest("[data-area]").dataset.area);
  updateMeta((m) => { m.weeklyGoals.push({ id: newId(), weekStart: state.week, area, text, done: false }); });
  $("week-view").querySelector(`[data-area="${area}"] input:not([type=checkbox])`)?.focus();
});

// ---------- month ----------
function renderMonth() {
  if (!state.month) state.month = iso(new Date()).slice(0, 7);
  const [y, m] = state.month.split("-").map(Number);
  const today = iso(new Date());
  $("month-label").textContent = `${y}년 ${m}월` + (state.month === today.slice(0, 7) ? " · 이번 달" : "");
  const first = new Date(y, m - 1, 1);
  const days = new Date(y, m, 0).getDate();
  let html = [..."일월화수목금토"].map((w, i) => `<div class="wh ${i === 0 ? "sun" : i === 6 ? "sat" : ""}">${w}</div>`).join("");
  for (let i = 0; i < first.getDay(); i++) html += `<div class="cell empty"></div>`;
  for (let n = 1; n <= days; n++) {
    const date = `${state.month}-${pad(n)}`;
    const d = state.days.get(date) || emptyDay();
    const open = d.tasks.filter(isOpen).length;
    const dow = new Date(y, m - 1, n).getDay();
    html += `<div class="cell ${date === today ? "today" : ""}" data-go="${date}">
      <div class="d ${dow === 0 ? "sun" : dow === 6 ? "sat" : ""}">${n}</div>
      ${open ? `<div class="t">할 일 ${open}</div>` : ""}${d.appointments.length ? `<div class="a">일정 ${d.appointments.length}</div>` : ""}${famCount(date) ? `<div class="f">가족 ${famCount(date)}</div>` : ""}</div>`;
  }
  $("calendar").innerHTML = html;
  const note = $("month-note");
  if (document.activeElement !== note) note.value = getMeta().monthNotes[state.month] || "";
  const appts = [...state.days.entries()].filter(([date]) => date.startsWith(state.month))
    .flatMap(([date, d]) => d.appointments.map((a) => ({ ...a, date })))
    .concat(state.familyItems.filter((i) => i.type === "event" && i.date.startsWith(state.month))
      .map((i) => ({ date: i.date, time: i.time, title: i.text, who: famWho(i.assignee) })))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  $("month-fam-add").hidden = !state.family;
  $("month-appts").innerHTML = appts.map((a) => `<div class="mappt" data-go="${a.date}">
    <span class="md">${label(a.date)}</span><span class="time">${esc(a.time || "종일")}</span>
    <span>${esc(a.title)}${a.who ? ` <span class="famtag">가족 · ${esc(a.who)}</span>` : ""}</span></div>`).join("") ||
    `<p class="hint">이번 달에 등록된 일정이 없습니다.</p>`;
}
function shiftMonth(n) {
  const [y, m] = state.month.split("-").map(Number);
  const d = new Date(y, m - 1 + n, 1);
  state.month = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  renderMonth();
}
$("month-prev").onclick = () => shiftMonth(-1);
$("month-next").onclick = () => shiftMonth(1);
$("month-this").onclick = () => { state.month = iso(new Date()).slice(0, 7); renderMonth(); };
$("month-view").addEventListener("click", (e) => {
  if (e.target.dataset.goto) { showTab(e.target.dataset.goto); return; }
  const go = e.target.closest("[data-go]")?.dataset.go;
  if (go) goTo(go);
});
$("month-note").addEventListener("input", (e) => {
  const month = state.month;
  updateMeta((m) => { if (e.target.value) m.monthNotes[month] = e.target.value; else delete m.monthNotes[month]; }, 800);
});

// ---------- values, roles, goals ----------
function renderCompass() {
  const meta = getMeta();
  const mission = $("mission");
  if (document.activeElement !== mission) mission.value = meta.mission;
  $("values").innerHTML = meta.values.map((v, i) => `<div class="row" data-vid="${v.id}">
    <span class="num">${i + 1}</span>
    <div class="grow"><span>${esc(v.title)}</span>${v.description ? `<small>${esc(v.description)}</small>` : ""}</div>
    <div class="actions"><button class="icon" data-act="v-up" title="위로">▲</button><button class="icon" data-act="v-down" title="아래로">▼</button>
    <button class="icon" data-act="v-edit" title="수정">✎</button></div></div>`).join("") ||
    `<p class="hint">예) 가족, 건강, 정직, 성장 …</p>`;
  $("roles").innerHTML = meta.roles.map((r) => `<div class="row" data-rid="${r.id}">
    <div class="grow"><span>${esc(r.name)}</span></div>
    <div class="actions"><button class="icon" data-act="r-edit" title="수정">✎</button></div></div>`).join("") ||
    `<p class="hint">예) 남편·아내, 부모, 팀장, 친구, 나 자신 …</p>`;
  const roleName = Object.fromEntries(meta.roles.map((r) => [r.id, r.name]));
  const valueName = Object.fromEntries(meta.values.map((v) => [v.id, v.title]));
  const goals = [...meta.goals].sort((a, b) => (a.done - b.done) || (a.due || "9999").localeCompare(b.due || "9999"));
  $("goals").innerHTML = goals.map((g) => {
    const sub = [roleName[g.roleId], valueName[g.valueId] && `가치: ${valueName[g.valueId]}`, g.due && `~${shortDate(g.due)}`].filter(Boolean);
    return `<div class="row ${g.done ? "done" : ""}" data-gid="${g.id}">
      <input type="checkbox" data-act="g-toggle" ${g.done ? "checked" : ""}>
      <div class="grow"><span>${esc(g.title)}</span>${sub.length ? `<small>${esc(sub.join(" · "))}</small>` : ""}</div>
      <div class="actions"><button class="icon" data-act="g-today" title="날짜·우선순위를 정해 할 일로 계획">할 일로 계획</button>
      <button class="icon" data-act="g-edit" title="수정">✎</button></div></div>`;
  }).join("") || `<p class="hint">장기 목표를 추가하고 '할 일로 계획'으로 날짜와 우선순위를 정해 실천해 보세요.</p>`;
}
$("mission").addEventListener("input", (e) => updateMeta((m) => { m.mission = e.target.value; }, 800));

function valueForm(v) {
  openForm(v ? "지배 가치 수정" : "지배 가치 추가", [
    { name: "title", label: "가치 (예: 가족)", value: v?.title, required: true },
    { name: "description", label: "설명 (예: 매일 가족과 저녁을 함께한다)", type: "textarea", value: v?.description },
  ], ({ title, description }) => {
    if (!title.trim()) return false;
    updateMeta((m) => {
      if (v) Object.assign(m.values.find((x) => x.id === v.id), { title: title.trim(), description: description.trim() });
      else m.values.push({ id: newId(), title: title.trim(), description: description.trim() });
    });
  }, v && (() => {
    if (!confirm("이 가치를 삭제할까요?")) return false;
    updateMeta((m) => {
      m.values = m.values.filter((x) => x.id !== v.id);
      m.goals.forEach((g) => { if (g.valueId === v.id) g.valueId = null; });
    });
  }));
}
function roleForm(r) {
  openForm(r ? "역할 수정" : "역할 추가", [{ name: "name", label: "역할 이름", value: r?.name, required: true }], ({ name }) => {
    if (!name.trim()) return false;
    updateMeta((m) => {
      if (r) m.roles.find((x) => x.id === r.id).name = name.trim();
      else m.roles.push({ id: newId(), name: name.trim() });
    });
  }, r && (() => {
    if (!confirm("역할을 삭제할까요? 이 역할의 주간 목표도 함께 지워집니다.")) return false;
    updateMeta((m) => {
      m.roles = m.roles.filter((x) => x.id !== r.id);
      m.goals.forEach((g) => { if (g.roleId === r.id) g.roleId = null; });
      m.weeklyGoals = m.weeklyGoals.filter((w) => w.area !== r.id);
    });
  }));
}
function goalForm(g) {
  const meta = getMeta();
  openForm(g ? "목표 수정" : "목표 추가", [
    { name: "title", label: "목표", value: g?.title, required: true },
    { name: "roleId", label: "역할", type: "select", value: g?.roleId ?? "", options: [["", "없음"], ...meta.roles.map((r) => [r.id, r.name])] },
    { name: "valueId", label: "가치", type: "select", value: g?.valueId ?? "", options: [["", "없음"], ...meta.values.map((v) => [v.id, v.title])] },
    { name: "due", label: "기한", type: "date", value: g?.due },
  ], ({ title, roleId, valueId, due }) => {
    if (!title.trim()) return false;
    const fields = { title: title.trim(), roleId: roleId ? Number(roleId) : null, valueId: valueId ? Number(valueId) : null, due: due || "" };
    updateMeta((m) => {
      if (g) Object.assign(m.goals.find((x) => x.id === g.id), fields);
      else m.goals.push({ id: newId(), ...fields, done: false });
    });
  }, g && (() => {
    if (!confirm("목표를 삭제할까요?")) return false;
    updateMeta((m) => { m.goals = m.goals.filter((x) => x.id !== g.id); });
  }));
}
document.querySelectorAll("[data-add]").forEach((b) => {
  b.onclick = () => ({ value: () => valueForm(null), role: () => roleForm(null), goal: () => goalForm(null), recurring: () => recurringForm(null) })[b.dataset.add]();
});
$("compass-view").addEventListener("click", (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  const meta = getMeta();
  const vid = Number(e.target.closest("[data-vid]")?.dataset.vid);
  const rid = Number(e.target.closest("[data-rid]")?.dataset.rid);
  const gid = Number(e.target.closest("[data-gid]")?.dataset.gid);
  if (act === "v-edit") valueForm(meta.values.find((x) => x.id === vid));
  if (act === "v-up" || act === "v-down") {
    updateMeta((m) => {
      const i = m.values.findIndex((x) => x.id === vid);
      const j = act === "v-up" ? i - 1 : i + 1;
      if (i >= 0 && j >= 0 && j < m.values.length) [m.values[i], m.values[j]] = [m.values[j], m.values[i]];
    });
  }
  if (act === "r-edit") roleForm(meta.roles.find((x) => x.id === rid));
  if (act === "g-edit") goalForm(meta.goals.find((x) => x.id === gid));
  if (act === "g-today") {
    const g = meta.goals.find((x) => x.id === gid);
    if (g) planTask(g.title, g.id);
  }
});
$("compass-view").addEventListener("change", (e) => {
  if (e.target.dataset.act !== "g-toggle") return;
  const gid = Number(e.target.closest("[data-gid]").dataset.gid);
  updateMeta((m) => { const g = m.goals.find((x) => x.id === gid); if (g) g.done = e.target.checked; });
});

// ---------- recurring ----------
function describeRule(r) {
  if (r.monthDay > 0) return r.monthDay === 32 ? "매월 말일" : `매월 ${r.monthDay}일`;
  const days = [...(r.days || [])].sort();
  if (r.weekly) return `매주 ${ISO_DAY[days[0]] || ""}요일`;
  if (days.length === 7) return "매일";
  if (days.join() === "1,2,3,4,5") return "평일";
  if (days.join() === "6,7") return "주말";
  return WEEK_ORDER.filter((d) => days.includes(d)).map((d) => ISO_DAY[d]).join("·");
}
function renderRecurring() {
  renderRoutineManage();
  const rules = getMeta().recurring;
  $("recurring-list").innerHTML = rules.map((r) => `<div class="row ${r.active ? "" : "done"}" data-rcid="${r.id}">
    <input type="checkbox" class="switch" data-act="rc-active" ${r.active ? "checked" : ""} title="켜기/일시중지">
    <span class="label ${r.p}">${r.p}</span>
    <div class="grow"><span>${esc(r.text)}</span><small>${esc(describeRule(r))}${r.active ? "" : " · 일시중지"}</small></div>
    <div class="actions"><button class="icon" data-act="rc-edit" title="수정">✎</button></div></div>`).join("") ||
    `<p class="hint">아직 반복 업무가 없습니다.</p>`;
}
function recurringForm(r) {
  const days = r ? [...r.days].sort() : [];
  const repeat = !r ? "daily" : r.monthDay > 0 ? "monthly" : r.weekly ? "weekly" : days.length === 7 ? "daily" : days.join() === "1,2,3,4,5" ? "weekdays" : "custom";
  const dayOptions = WEEK_ORDER.map((d) => [d, ISO_DAY[d]]);
  openForm(r ? "반복 업무 수정" : "반복 업무 추가", [
    { name: "text", label: "할 일", value: r?.text, required: true },
    { name: "p", label: "우선순위", type: "chips", value: r?.p || "A", options: [["A", "A"], ["B", "B"], ["C", "C"]] },
    { name: "repeat", label: "반복", type: "chips", value: repeat, options: [["daily", "매일"], ["weekdays", "평일"], ["weekly", "매주 (요일 하나)"], ["monthly", "매월"], ["custom", "요일 지정"]] },
    { name: "monthDay", label: "매월일 때 날짜", type: "select", value: r?.monthDay > 0 ? r.monthDay : new Date().getDate(),
      options: [...Array.from({ length: 31 }, (_, i) => [i + 1, `${i + 1}일`]), [32, "말일"]] },
    { name: "days", label: "요일 (매주: 첫 번째 고른 요일 / 요일 지정: 여러 개)", type: "multichips", value: r ? days : [1], options: dayOptions },
  ], ({ text, p, repeat: rep, days: picked, monthDay }) => {
    if (!text.trim()) return false;
    const chosen = (picked || []).map(Number);
    let ruleDays;
    if (rep === "daily") ruleDays = [1, 2, 3, 4, 5, 6, 7];
    else if (rep === "weekdays") ruleDays = [1, 2, 3, 4, 5];
    else if (rep === "weekly") ruleDays = chosen.length ? [WEEK_ORDER.find((d) => chosen.includes(d))] : [1];
    else if (rep === "monthly") ruleDays = [1, 2, 3, 4, 5, 6, 7];
    else ruleDays = chosen;
    if (!ruleDays.length) { alert("요일을 하나 이상 고르세요."); return false; }
    const fields = {
      text: text.trim(), p: p || "A", weekly: rep === "weekly", days: ruleDays,
      monthDay: rep === "monthly" ? Number(monthDay) || 1 : 0,
    };
    updateMeta((m) => {
      if (r) Object.assign(m.recurring.find((x) => x.id === r.id), fields);
      else m.recurring.push({ id: newId(), ...fields, active: true });
    });
    toast("저장했습니다. 폰 앱을 열면 해당 날짜의 할 일이 만들어집니다");
  }, r && (() => {
    if (!confirm("반복 업무를 삭제할까요? 이미 생긴 할 일은 기록으로 남습니다.")) return false;
    updateMeta((m) => { m.recurring = m.recurring.filter((x) => x.id !== r.id); });
  }));
}
$("recurring-list").addEventListener("click", (e) => {
  if (e.target.dataset.act !== "rc-edit") return;
  const id = Number(e.target.closest("[data-rcid]").dataset.rcid);
  recurringForm(getMeta().recurring.find((x) => x.id === id));
});
$("recurring-list").addEventListener("change", (e) => {
  if (e.target.dataset.act !== "rc-active") return;
  const id = Number(e.target.closest("[data-rcid]").dataset.rcid);
  updateMeta((m) => { const r = m.recurring.find((x) => x.id === id); if (r) r.active = e.target.checked; });
});

// ---------- family (shared with the family members) ----------
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
let familyId = null;
function switchFamily(id) {
  if (id === familyId) return;
  state.familyUnsubs.forEach((u) => u());
  state.familyUnsubs = [];
  familyId = id;
  state.family = null;
  state.familyItems = [];
  if (id) {
    state.familyUnsubs.push(onSnapshot(doc(db, "families", id), (d) => {
      state.family = d.exists() ? { id, members: d.data().members || [], names: d.data().names || {} } : null;
      render();
    }));
    state.familyUnsubs.push(onSnapshot(collection(db, "families", id, "items"), (snap) => {
      state.familyItems = snap.docs.map((x) => ({ id: x.id, ...x.data() }));
      render();
    }));
  }
  render();
}
const famName = (uid) => state.family?.names?.[uid] || "가족";
const famWho = (uid) => (uid ? famName(uid) : "같이");
const showCode = (c) => (c.length === 8 ? c.slice(0, 4) + "-" + c.slice(4) : c);
function familyTaskList() {
  const weekAgo = Date.now() - 7 * 864e5;
  const t = state.familyItems.filter((i) => i.type === "task");
  return [...t.filter((i) => !i.done).sort((a, b) => a.createdAt - b.createdAt),
    ...t.filter((i) => i.done && i.doneAt > weekAgo).sort((a, b) => b.doneAt - a.doneAt)];
}
function famRow(i, { showDate = false } = {}) {
  const today = iso(new Date());
  const sub = [];
  if (showDate && i.date) sub.push(label(i.date));
  if (i.type !== "shop") sub.push(`담당: ${famWho(i.assignee)}`);
  if (i.done && i.doneBy) sub.push(`완료: ${famName(i.doneBy)}`);
  else if (i.createdBy && i.type !== "event") sub.push(`${famName(i.createdBy)} 추가`);
  const lead = i.type === "event"
    ? `<span class="ftime">${esc(i.time || "종일")}</span>`
    : `<input type="checkbox" data-fact="toggle" ${i.done ? "checked" : ""}>`;
  return `<div class="row ${i.done ? "done" : ""} ${i.type === "event" && i.date < today ? "past" : ""}" data-fid="${i.id}">
    ${lead}<div class="grow"><span>${esc(i.text)}</span><small>${esc(sub.join(" · "))}</small></div>
    <div class="actions"><button class="icon" data-fact="del" title="삭제">✕</button></div></div>`;
}
function whoOptions() {
  return `<option value="">같이</option>` + (state.family?.members || []).map((u) => `<option value="${u}">${esc(famName(u))}</option>`).join("");
}
function renderFamily() {
  const fam = state.family;
  $("family-connect").hidden = !!fam;
  $("family-main").hidden = !fam;
  if (!fam) return;
  $("fam-members").textContent = fam.members.map(famName).join(" · ");
  $("fam-code-show").textContent = showCode(fam.id);
  for (const id of ["fam-task-who", "fam-event-who"]) {
    const sel = $(id);
    const v = sel.value;
    sel.innerHTML = whoOptions();
    sel.value = v;
  }
  if (!$("fam-event-date").value) $("fam-event-date").value = iso(new Date());
  $("fam-tasks").innerHTML = familyTaskList().map((i) => famRow(i)).join("") || `<p class="hint">함께 챙길 일을 추가해 보세요.</p>`;
  const shop = state.familyItems.filter((i) => i.type === "shop");
  const open = shop.filter((i) => !i.done).sort((a, b) => a.createdAt - b.createdAt);
  const done = shop.filter((i) => i.done).sort((a, b) => b.doneAt - a.doneAt);
  $("fam-shop").innerHTML = [...open, ...done].map((i) => famRow(i)).join("") +
    (done.length ? `<p><button class="ghost small" id="fam-clear">산 것 ${done.length}개 지우기</button></p>` : "") ||
    `<p class="hint">우유, 세제, 아이 준비물 … 생각날 때 바로 적어 두세요.</p>`;
  const today = iso(new Date());
  const ev = state.familyItems.filter((i) => i.type === "event");
  const upcoming = ev.filter((i) => i.date >= today).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const past = ev.filter((i) => i.date < today).sort((a, b) => (b.date + a.time).localeCompare(a.date + b.time)).slice(0, 10);
  $("fam-events").innerHTML = (upcoming.map((i) => famRow(i, { showDate: true })).join("") || `<p class="hint">다가오는 가족 일정이 없습니다.</p>`) +
    (past.length ? `<h3 class="wg-area">지난 일정</h3>` + past.map((i) => famRow(i, { showDate: true })).join("") : "");
  renderFamilyNotes();
}
function renderFamilyToday(date) {
  const fam = state.family;
  $("family-card").hidden = !fam;
  if (!fam) return;
  const events = state.familyItems.filter((i) => i.type === "event" && i.date === date).sort((a, b) => (a.time || "").localeCompare(b.time || ""));
  const tasks = familyTaskList().filter((i) => !i.done).slice(0, 5);
  $("family-today").innerHTML = [...events, ...tasks].map((i) => famRow(i)).join("") ||
    `<p class="hint">오늘 가족 일정과 남은 가족 할 일이 없습니다.</p>`;
}
function famItemsRef() { return collection(db, "families", familyId, "items"); }
function famAdd(type, text, assignee = "", date = "", time = "") {
  if (!familyId) return;
  addDoc(famItemsRef(), {
    type, text, date, time, assignee, done: false, doneBy: "", createdBy: state.uid, createdAt: Date.now(), doneAt: 0,
  }).catch((e) => toast("저장 실패: " + e.message));
}
document.addEventListener("click", (e) => {
  const act = e.target.dataset.fact;
  const row = e.target.closest("[data-fid]");
  if (act === "del" && row && confirm("삭제할까요?")) deleteDoc(doc(db, "families", familyId, "items", row.dataset.fid));
  if (e.target.id === "fam-clear") {
    state.familyItems.filter((i) => i.type === "shop" && i.done).forEach((i) => deleteDoc(doc(db, "families", familyId, "items", i.id)));
  }
});
document.addEventListener("change", (e) => {
  if (e.target.dataset.fact !== "toggle") return;
  const id = e.target.closest("[data-fid]").dataset.fid;
  const done = e.target.checked;
  updateDoc(doc(db, "families", familyId, "items", id), { done, doneBy: done ? state.uid : "", doneAt: done ? Date.now() : 0 });
});
$("fam-task-form").onsubmit = (e) => {
  e.preventDefault();
  const text = $("fam-task-text").value.trim();
  if (!text) return;
  famAdd("task", text, $("fam-task-who").value);
  $("fam-task-text").value = "";
};
$("fam-shop-form").onsubmit = (e) => {
  e.preventDefault();
  const text = $("fam-shop-text").value.trim();
  if (!text) return;
  famAdd("shop", text);
  $("fam-shop-text").value = "";
};
$("fam-event-form").onsubmit = (e) => {
  e.preventDefault();
  const text = $("fam-event-text").value.trim();
  const date = $("fam-event-date").value;
  if (!text || !date) return;
  famAdd("event", text, $("fam-event-who").value, date, $("fam-event-time").value);
  $("fam-event-text").value = "";
};
async function famConnect(join) {
  $("fam-error").textContent = "";
  const name = $("fam-name").value.trim() || "가족";
  try {
    let id;
    if (join) {
      id = $("fam-code").value.toUpperCase().split("").filter((c) => CODE_CHARS.includes(c)).join("");
      if (id.length !== 8) throw new Error("코드는 8자리입니다 (예: K7Q2-9XMB)");
      const ref = doc(db, "families", id);
      if (!(await getDoc(ref)).exists()) throw new Error("그 코드의 가족을 찾을 수 없습니다");
      await updateDoc(ref, { members: arrayUnion(state.uid), [`names.${state.uid}`]: name });
    } else {
      id = Array.from({ length: 8 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
      await setDoc(doc(db, "families", id), { members: [state.uid], names: { [state.uid]: name }, createdAt: Date.now() });
    }
    await setDoc(doc(db, "users", state.uid, "meta", "family"), { familyId: id });
  } catch (e) {
    $("fam-error").textContent = e.message;
  }
}
$("fam-create").onclick = () => famConnect(false);
$("fam-join").onclick = () => famConnect(true);
$("fam-rename").onclick = () => {
  const name = prompt("가족에게 보일 내 이름", famName(state.uid));
  if (name && name.trim()) updateDoc(doc(db, "families", familyId), { [`names.${state.uid}`]: name.trim() });
};
$("fam-leave").onclick = async () => {
  if (!confirm("가족에서 나갈까요? 같은 코드로 다시 참여할 수 있습니다.")) return;
  await updateDoc(doc(db, "families", familyId), { members: arrayRemove(state.uid) }).catch(() => {});
  await deleteDoc(doc(db, "users", state.uid, "meta", "family"));
};

function famCount(date) {
  return state.family ? state.familyItems.filter((i) => i.type === "event" && i.date === date).length : 0;
}

/** Turns a goal into a scheduled task: the user words the step and picks its day and priority. */
function planTask(text, goalId) {
  openForm("할 일로 계획", [
    { name: "text", label: "할 일 (실행할 단계로 적어 보세요)", value: text, required: true },
    { name: "p", label: "우선순위 (A 반드시 · B 해야 할 · C 하면 좋은)", type: "chips", value: "B", options: [["A", "A"], ["B", "B"], ["C", "C"]] },
    { name: "date", label: "날짜", type: "date", value: iso(new Date()) },
  ], ({ text: t, p, date }) => {
    if (!t.trim() || !date) return false;
    addTaskTo(date, p || "B", t.trim(), goalId ? { goalId } : {});
    toast(`${label(date)} ${p || "B"} 할 일로 추가했습니다`);
  });
}

// ---------- daily routine ----------
const DAYS_LABEL = { weekday: "평일", weekend: "주말", all: "매일" };
function routinesOn(date) {
  const weekend = [0, 6].includes(parse(date).getDay());
  return (state.meta?.routines || []).filter((r) => r.active !== false && (r.days === "all" || r.days === (weekend ? "weekend" : "weekday")));
}
function routineStat(date, day) {
  const items = routinesOn(date);
  if (!items.length || date > iso(new Date())) return "";
  const done = new Set(day.routine || []);
  return `루틴 ${items.filter((r) => done.has(r.id)).length}/${items.length}`;
}
function renderRoutineToday(date, day) {
  const all = state.meta?.routines || [];
  const items = routinesOn(date);
  const done = new Set(day.routine || []);
  if (!all.length) {
    $("routine-today").innerHTML = `<p class="hint">매일 체크할 업무·개인 습관을 <a href="#" data-goto="recurring">등록</a>해 보세요.</p>`;
    return;
  }
  const weekend = [0, 6].includes(parse(date).getDay());
  const group = (work, name) => {
    const list = items.filter((r) => !!r.work === work);
    if (!list.length) return "";
    return `<div class="wg-area">${name} ${list.filter((r) => done.has(r.id)).length}/${list.length}</div>` +
      list.map((r) => `<label class="wg ${done.has(r.id) ? "done" : ""}"><input type="checkbox" data-rt="${r.id}" ${done.has(r.id) ? "checked" : ""}><span>${esc(r.text)}</span></label>`).join("");
  };
  $("routine-today").innerHTML = (group(true, "업무") + group(false, "개인")) ||
    `<p class="hint">${weekend ? "주말" : "평일"} 루틴이 없습니다.</p>`;
}
function renderRoutineManage() {
  const weekend = state.routineWeekend;
  $("rt-weekday").classList.toggle("active", !weekend);
  $("rt-weekend").classList.toggle("active", weekend);
  const shown = getMeta().routines.filter((r) => r.days === "all" || r.days === (weekend ? "weekend" : "weekday"));
  $("routine-manage").innerHTML = [[true, "업무"], [false, "개인"]].map(([work, name]) => {
    const list = shown.filter((r) => !!r.work === work);
    return `<div class="area" data-work="${work}"><h3>${name}</h3>
      ${list.map((r) => `<div class="row ${r.active === false ? "done" : ""}" data-rid2="${r.id}">
        <div class="grow"><span>${esc(r.text)}</span><small>${DAYS_LABEL[r.days] || "매일"}${r.active === false ? " · 쉬는 중" : ""}</small></div>
        <div class="actions"><button class="icon" data-act="rt-up" title="위로">▲</button><button class="icon" data-act="rt-down" title="아래로">▼</button>
        <button class="icon" data-act="rt-edit" title="수정">✎</button></div></div>`).join("") ||
        `<p class="hint">${work ? "예) 메일·결재 확인, 일일 공정 점검" : "예) 운동 30분, 독서 20쪽, 영양제"}</p>`}
      <form class="addrow" data-act="rt-add"><input placeholder="${name} 루틴 추가 (${weekend ? "주말" : "평일"}, Enter)" autocomplete="off"></form></div>`;
  }).join("");
}
$("rt-weekday").onclick = () => { state.routineWeekend = false; renderRoutineManage(); };
$("rt-weekend").onclick = () => { state.routineWeekend = true; renderRoutineManage(); };
$("routine-manage").addEventListener("submit", (e) => {
  if (e.target.dataset.act !== "rt-add") return;
  e.preventDefault();
  const text = e.target.querySelector("input").value.trim();
  if (!text) return;
  const work = e.target.closest("[data-work]").dataset.work === "true";
  updateMeta((m) => { m.routines.push({ id: newId(), text, work, days: state.routineWeekend ? "weekend" : "weekday", active: true }); });
  $("routine-manage").querySelector(`[data-work="${work}"] input`)?.focus();
});
$("routine-manage").addEventListener("click", (e) => {
  const act = e.target.dataset.act;
  const row = e.target.closest("[data-rid2]");
  if (!act || !row) return;
  const id = Number(row.dataset.rid2);
  if (act === "rt-up" || act === "rt-down") {
    updateMeta((m) => {
      const i = m.routines.findIndex((r) => r.id === id);
      if (i < 0) return;
      const same = (r) => !!r.work === !!m.routines[i].work;
      let j = i;
      do { j += act === "rt-up" ? -1 : 1; } while (j >= 0 && j < m.routines.length && !same(m.routines[j]));
      if (j >= 0 && j < m.routines.length) [m.routines[i], m.routines[j]] = [m.routines[j], m.routines[i]];
    });
  }
  if (act === "rt-edit") {
    const r = getMeta().routines.find((x) => x.id === id);
    if (!r) return;
    openForm("루틴 수정", [
      { name: "text", label: "내용", value: r.text, required: true },
      { name: "work", label: "영역", type: "chips", value: r.work ? "work" : "personal", options: [["work", "업무"], ["personal", "개인"]] },
      { name: "days", label: "언제", type: "chips", value: r.days || "all", options: [["weekday", "평일"], ["weekend", "주말"], ["all", "매일"]] },
      { name: "active", label: "사용", type: "chips", value: r.active === false ? "off" : "on", options: [["on", "사용"], ["off", "쉬기"]] },
    ], ({ text, work, days, active }) => {
      if (!text.trim()) return false;
      updateMeta((m) => Object.assign(m.routines.find((x) => x.id === id), {
        text: text.trim(), work: work === "work", days: days || "all", active: active !== "off",
      }));
    }, () => {
      if (!confirm("이 루틴을 삭제할까요?")) return false;
      updateMeta((m) => { m.routines = m.routines.filter((x) => x.id !== id); });
    });
  }
});

// ---------- AI assistant (Claude) ----------
// The key comes from this Google account's private area (users/{uid}/meta/ai, written by the
// phone app), a key a family member shared (families/{id}/items/ai-config), or one typed here.
const AI_MODELS = [
  ["claude-opus-5-5", "Opus 5.5 · 가장 똑똑함 (기본)"],
  ["claude-sonnet-5-5", "Sonnet 5.5 · 빠르고 균형 잡힘"],
  ["claude-haiku-5-5", "Haiku 5.5 · 가장 빠르고 저렴함"],
];
const AI_MAX_ROUNDS = 12;
const ai = { lines: [], history: [], busy: false, account: null, client: null, clientKey: "" };

function aiKeyInfo() {
  const local = localStorage.getItem("fp-ai-key") || "";
  if (local) return { key: local, from: "이 PC에 입력한 키" };
  if (ai.account?.anthropicKey) return { key: ai.account.anthropicKey, from: "폰 앱에서 저장한 키" };
  const shared = state.familyItems.find((i) => i.id === "ai-config")?.anthropicKey;
  if (shared) return { key: shared, from: "가족이 공유한 키" };
  return { key: "", from: "" };
}
function aiModel() {
  return localStorage.getItem("fp-ai-model") || ai.account?.model || AI_MODELS[0][0];
}
function aiWatchAccount(uid) {
  return onSnapshot(doc(db, "users", uid, "meta", "ai"), (d) => {
    ai.account = d.exists() ? d.data() : null;
    if (state.tab === "ai") render();
  }, () => { ai.account = null; });
}

async function aiClient(key) {
  if (!ai.client || ai.clientKey !== key) {
    const { Anthropic } = await import("./anthropic-sdk.js?v=19");
    // The key belongs to this user and stays in their browser; requests go straight to Anthropic.
    ai.client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, timeout: 5 * 60 * 1000, maxRetries: 2 });
    ai.clientKey = key;
  }
  return ai.client;
}

function aiAdd(kind, text) {
  ai.lines.push({ kind, text });
  renderAiLog();
}

async function aiAsk(text) {
  text = text.trim();
  if (!text || ai.busy) return;
  const { key } = aiKeyInfo();
  if (!key) { aiAdd("error", "⚙ AI 설정에서 Anthropic API 키를 입력하거나, 폰 앱의 AI 설정에서 키를 한 번 저장해 주세요."); return; }
  aiAdd("user", text);
  ai.busy = true;
  renderAiBusy();
  try {
    await aiConverse(await aiClient(key), text);
  } catch (e) {
    const s = e?.status;
    let msg = "오류: " + (e?.message || e);
    if (s === 401) msg = "API 키가 올바르지 않습니다. ⚙ AI 설정에서 확인해 주세요.";
    else if (s === 403) msg = "이 API 키로는 이 모델을 쓸 수 없습니다. 결제 설정이나 모델을 확인해 주세요.";
    else if (s === 429) msg = "요청이 많습니다. 잠시 후 다시 시도해 주세요.";
    else if (s >= 500) msg = "AI 서버가 바쁩니다. 잠시 후 다시 시도해 주세요.";
    else if (e?.name === "APIConnectionError" || e?.name === "APIConnectionTimeoutError") {
      msg = "Anthropic 서버(api.anthropic.com)에 연결하지 못했습니다. 회사망에서 막혀 있을 수 있습니다.";
    } else if (s) msg = `AI 오류 (${s}): ${e.message}`;
    aiAdd("error", msg);
  } finally {
    ai.busy = false;
    renderAiBusy();
  }
}

/** One user turn: call Claude, run the tools it asks for, repeat until it answers. */
async function aiConverse(client, text) {
  const start = ai.history.length;
  ai.history.push({ role: "user", content: text });
  try {
    for (let round = 0; round < AI_MAX_ROUNDS; round++) {
      const res = await client.beta.messages.create({
        model: aiModel(),
        max_tokens: 16000,
        system: aiSystem(),
        messages: ai.history,
        tools: AI_TOOLS,
        output_config: { effort: "medium" },
        // If a safety filter declines, let the API retry on a fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      ai.history.push({ role: "assistant", content: res.content });
      for (const b of res.content) if (b.type === "text" && b.text.trim()) aiAdd("ai", b.text.trim());
      if (res.stop_reason === "refusal") { aiAdd("error", "이 요청은 처리할 수 없다는 답을 받았습니다. 다르게 표현해 보세요."); return; }
      const uses = res.content.filter((b) => b.type === "tool_use");
      if (!uses.length) return;
      const results = uses.map((u) => {
        let r;
        try { r = aiRunTool(u.name, u.input || {}); } catch (e) { r = { text: "도구 실행 오류: " + e.message, error: true }; }
        if (r.action) aiAdd("action", r.action);
        return { type: "tool_result", tool_use_id: u.id, content: r.text, ...(r.error ? { is_error: true } : {}) };
      });
      ai.history.push({ role: "user", content: results });
    }
    aiAdd("error", "작업이 길어져 여기서 멈췄습니다. 나눠서 요청해 주세요.");
  } catch (e) {
    // Drop the unfinished turn so the next question starts from a valid conversation.
    ai.history.length = start;
    throw e;
  }
}

const AI_DATE = { type: "string", description: "날짜 yyyy-MM-dd" };
const aiTool = (name, description, properties, required) => ({ name, description, input_schema: { type: "object", properties, required } });
const AI_TOOLS = [
  aiTool("search_planner", "플래너 전체(할 일, 일정, 일일 기록, 하루 반성, 가족 항목)에서 낱말로 찾는다. 결과는 날짜순 목록. 기간을 주면 그 안에서만 찾는다.", {
    query: { type: "string", description: "찾을 낱말들 (공백으로 구분, 모두 포함된 것만)" },
    from: { type: "string", description: "시작 날짜 yyyy-MM-dd (선택)" },
    to: { type: "string", description: "끝 날짜 yyyy-MM-dd (선택)" },
  }, ["query"]),
  aiTool("get_days", "기간(최대 31일)의 날마다 할 일(id·우선순위·상태 포함), 일정, 루틴 체크, 일일 기록 전문, 하루 반성, 가족 일정을 가져온다.",
    { from: AI_DATE, to: AI_DATE }, ["from", "to"]),
  aiTool("add_task", "할 일을 추가한다. priority는 A(반드시), B(해야 할), C(하면 좋은).", {
    date: AI_DATE, priority: { type: "string", enum: ["A", "B", "C"], description: "A, B, C 중 하나" }, text: { type: "string", description: "할 일 내용" },
  }, ["date", "priority", "text"]),
  aiTool("add_appointment", "시간이 정해진 일정을 추가한다.", {
    date: AI_DATE, time: { type: "string", description: "시각 HH:mm (24시간)" }, title: { type: "string", description: "일정 내용" },
  }, ["date", "time", "title"]),
  aiTool("append_note", "그날 일일 기록 끝에 글을 덧붙인다. checklist가 true면 각 줄을 나중에 체크할 ☐ 항목으로 넣는다.", {
    date: AI_DATE, text: { type: "string", description: "덧붙일 글 (여러 줄 가능)" }, checklist: { type: "boolean", description: "줄마다 ☐ 체크 항목으로 넣을지" },
  }, ["date", "text"]),
  aiTool("set_task_status", "할 일 상태를 바꾼다. task_id는 get_days에서 본 id.", {
    task_id: { type: "integer", description: "할 일 id" },
    status: { type: "string", enum: ["OPEN", "DONE", "IN_PROGRESS", "DELEGATED", "DELETED"], description: "새 상태" },
  }, ["task_id", "status"]),
  aiTool("forward_task", "할 일을 다른 날로 이월한다(원래 날에는 → 표시가 남는다).",
    { task_id: { type: "integer", description: "할 일 id" }, to_date: AI_DATE }, ["task_id", "to_date"]),
  aiTool("add_family_item", "가족과 함께 보는 항목을 추가한다(가족 공유가 연결된 경우만). type: task(가족 할 일), event(가족 일정), shop(장보기·메모). assignee는 가족 구성원 이름 또는 '같이'.", {
    type: { type: "string", enum: ["task", "event", "shop"], description: "항목 종류" },
    text: { type: "string", description: "내용" },
    date: { type: "string", description: "event일 때 날짜 yyyy-MM-dd" },
    time: { type: "string", description: "event일 때 시각 HH:mm (종일이면 비움)" },
    assignee: { type: "string", description: "담당: 가족 이름 또는 '같이'" },
  }, ["type", "text"]),
];

const validDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && iso(parse(s)) === s;
function validTime(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  return m && +m[1] < 24 && +m[2] < 60 ? `${pad(+m[1])}:${m[2]}` : null;
}
function findTask(id) {
  for (const [date, d] of state.days) {
    const t = (d.tasks || []).find((x) => x.id === id);
    if (t) return { date, task: t };
  }
  return null;
}
const FAM_TYPES = ["task", "event", "shop", "note"];

function aiRunTool(name, input) {
  const str = (k) => String(input[k] ?? "").trim();
  const err = (text) => ({ text, error: true });
  switch (name) {
    case "search_planner": return { text: aiSearch(str("query"), str("from"), str("to")) };
    case "get_days": {
      const from = str("from"); let to = str("to");
      if (!validDate(from) || !validDate(to)) return err("날짜 형식이 잘못되었습니다");
      if (to < from) return err("to가 from보다 앞입니다");
      if (to > addDays(from, 30)) to = addDays(from, 30);
      const out = [];
      for (let d = from; d <= to; d = addDays(d, 1)) out.push(aiDescribeDay(d));
      return { text: out.join("\n\n") };
    }
    case "add_task": {
      const date = str("date"); const text = str("text");
      if (!validDate(date)) return err("날짜 형식이 잘못되었습니다");
      if (!text) return err("내용이 비었습니다");
      const p = "ABC".includes(str("priority").toUpperCase()[0] || "-") ? str("priority").toUpperCase()[0] : "B";
      addTaskTo(date, p, text);
      render();
      return { text: "추가함", action: `✓ 할 일 추가 · ${label(date)} ${p} ${text}` };
    }
    case "add_appointment": {
      const date = str("date"); const time = validTime(input.time); const title = str("title");
      if (!validDate(date)) return err("날짜 형식이 잘못되었습니다");
      if (!time) return err("시각은 HH:mm 형식이어야 합니다");
      if (!title) return err("내용이 비었습니다");
      const day = getDay(date);
      day.appointments.push({ id: newId(), date, time, title });
      saveDay(date, day);
      render();
      return { text: "추가함", action: `✓ 일정 추가 · ${label(date)} ${time} ${title}` };
    }
    case "append_note": {
      const date = str("date"); const text = str("text");
      if (!validDate(date)) return err("날짜 형식이 잘못되었습니다");
      if (!text) return err("내용이 비었습니다");
      const lines = input.checklist === true
        ? text.split("\n").filter((l) => l.trim()).map((l) => "☐ " + l.trim().replace(/^☐/, "").replace(/^-/, "").trim()).join("\n")
        : text;
      const day = getDay(date);
      day.note = day.note.trim() ? day.note.trimEnd() + "\n" + lines : lines;
      saveDay(date, day);
      render();
      return { text: "덧붙임", action: `✓ 기록에 추가 · ${label(date)}` };
    }
    case "set_task_status": {
      const status = str("status");
      if (!STATUS[status] || status === "FORWARDED") return err("상태 값이 잘못되었습니다");
      const found = findTask(Number(input.task_id));
      if (!found) return err("그 id의 할 일이 없습니다");
      const day = getDay(found.date);
      const t = day.tasks.find((x) => x.id === found.task.id);
      t.status = status;
      saveDay(found.date, day);
      render();
      return { text: "바꿈", action: `✓ ${t.text} → ${STATUS[status].label}` };
    }
    case "forward_task": {
      const to = str("to_date");
      if (!validDate(to)) return err("날짜 형식이 잘못되었습니다");
      const found = findTask(Number(input.task_id));
      if (!found) return err("그 id의 할 일이 없습니다");
      if (to === found.date) return err("같은 날로는 이월할 수 없습니다");
      const day = getDay(found.date);
      const t = day.tasks.find((x) => x.id === found.task.id);
      forwardTask(day, found.date, t, to);
      saveDay(found.date, day);
      render();
      return { text: "이월함", action: `✓ 이월 · ${t.text} → ${label(to)}` };
    }
    case "add_family_item": {
      if (!state.family) return err("가족 공유가 연결되어 있지 않습니다");
      const type = str("type"); const text = str("text");
      if (!FAM_TYPES.includes(type)) return err("type이 잘못되었습니다");
      if (!text) return err("내용이 비었습니다");
      const who = str("assignee");
      const assignee = state.family.members.find((u) => famName(u) === who) || "";
      let date = ""; let time = "";
      if (type === "event") {
        date = str("date");
        if (!validDate(date)) return err("가족 일정에는 날짜가 필요합니다");
        if (str("time")) { time = validTime(input.time); if (!time) return err("시각은 HH:mm 형식이어야 합니다"); }
      }
      famAdd(type, text, assignee, date, time);
      const kind = { event: "가족 일정", shop: "장보기", task: "가족 할 일" }[type];
      return { text: "추가함", action: `✓ ${kind} 추가${date ? ` · ${label(date)} ${time || "종일"}` : ""} · ${text} (${famWho(assignee)})` };
    }
    default: return err("알 수 없는 도구: " + name);
  }
}

function aiSearch(query, from, to) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return "찾을 낱말이 없습니다";
  const hit = (s) => { const low = String(s || "").toLowerCase(); return words.every((w) => low.includes(w)); };
  const inRange = (d) => (!from || d >= from) && (!to || d <= to);
  const found = [];
  for (const [date, d] of state.days) {
    if (!inRange(date)) continue;
    const lb = labels(d.tasks || []);
    for (const t of d.tasks || []) if (hit(t.text)) found.push([date, `[할 일 ${lb[t.id]} ${STATUS[t.status]?.label || t.status} id=${t.id}] ${t.text}`]);
    for (const a of d.appointments || []) if (hit(a.title)) found.push([date, `[일정 ${a.time}] ${a.title}`]);
    for (const line of String(d.note || "").split("\n")) if (hit(line)) found.push([date, `[기록] ${line.trim()}`]);
    const r = d.reflection || {};
    for (const [k, v] of [["잘한 점", r.good], ["아쉬운 점", r.improve], ["내일을 위해", r.tomorrow]]) if (hit(v)) found.push([date, `[반성·${k}] ${String(v).trim()}`]);
  }
  for (const i of state.familyItems) {
    if (!FAM_TYPES.includes(i.type) || !hit(i.text) || (i.date && !inRange(i.date))) continue;
    found.push([i.date || "(날짜 없음)", `[가족 ${i.type}${i.done ? " 완료" : ""}] ${i.text}`]);
  }
  if (!found.length) return `'${query}'와 맞는 내용이 없습니다`;
  found.sort((a, b) => b[0].localeCompare(a[0]));
  const shown = found.slice(0, 60).map(([d, s]) => `${d} ${s}`).join("\n");
  return found.length > 60 ? `${shown}\n… 외 ${found.length - 60}건 (기간을 좁혀 다시 찾아보세요)` : shown;
}

function aiDescribeDay(date) {
  const d = getDay(date);
  const out = [`## ${label(date)} (${date})`];
  const goals = Object.fromEntries((state.meta?.goals || []).map((g) => [g.id, g.title]));
  const tasks = sorted(d.tasks);
  if (tasks.length) {
    const lb = labels(d.tasks);
    out.push("할 일:");
    for (const t of tasks) {
      let s = `- id=${t.id} ${lb[t.id]} [${STATUS[t.status]?.label || t.status}] ${t.text}`;
      if (t.delegatedTo) s += ` (위임: ${t.delegatedTo})`;
      if (t.forwardedFrom) s += ` (${t.forwardedFrom}부터 이월)`;
      if (t.goalId && goals[t.goalId]) s += ` (목표: ${goals[t.goalId]})`;
      if (t.recurringId) s += " (반복)";
      out.push(s);
    }
  }
  const appts = [...d.appointments].sort((a, b) => a.time.localeCompare(b.time));
  if (appts.length) out.push("일정:", ...appts.map((a) => `- ${a.time} ${a.title}`));
  const rts = routinesOn(date);
  if (rts.length) {
    const done = new Set(d.routine || []);
    out.push(`루틴 ${rts.filter((r) => done.has(r.id)).length}/${rts.length}: ` + rts.map((r) => (done.has(r.id) ? "✓" : "☐") + r.text).join(", "));
  }
  const fev = state.familyItems.filter((i) => i.type === "event" && i.date === date).sort((a, b) => (a.time || "").localeCompare(b.time || ""));
  if (fev.length) out.push("가족 일정:", ...fev.map((i) => `- ${i.time || "종일"} ${i.text} (담당: ${famWho(i.assignee)})`));
  const fnotes = state.familyItems.filter((i) => i.type === "note" && i.date === date);
  if (fnotes.length) out.push("가족 기록:", ...fnotes.map((i) => `- ${famName(i.createdBy)}: ${i.text}${i.photos?.length ? ` (사진 ${i.photos.length}장)` : ""}`));
  if (d.note.trim()) out.push("일일 기록:", d.note.trim());
  const r = d.reflection;
  if (r.good || r.improve || r.tomorrow) out.push(`하루 반성: 잘한 점: ${r.good} / 아쉬운 점: ${r.improve} / 내일을 위해: ${r.tomorrow}`);
  if (out.length === 1) out.push("(기록 없음)");
  return out.join("\n");
}

function aiSystem() {
  const today = iso(new Date());
  const meta = getMeta();
  const out = [`너는 사용자의 일정·할 일 관리 앱 "에이젠다(AIgenda)" 안에 있는 AI 비서다. 지금은 PC 웹 화면에서 대화하고 있다. 사용자는 이 플래너에 할 일, 일정, 회의·지시사항 기록, 하루 반성을 남긴다.

답하는 법:
- 한국어로 짧고 분명하게 답한다. 표나 제목 기호 대신 짧은 문장과 "• " 목록을 쓴다.
- 기록 내용에 대한 답은 search_planner, get_days로 확인한 뒤에 한다. 확인하지 못한 것은 추측하지 말고 찾지 못했다고 말한다. 답할 때 근거가 된 날짜를 함께 적는다.
- 할 일·일정·기록·가족 항목을 추가하거나 바꿔 달라고 하면 도구로 바로 실행하고, 무엇을 했는지 한 줄로 알린다. 날짜·시간이 분명하지 않으면 실행하기 전에 물어본다. "내일", "다음 주 화요일" 같은 말은 아래 오늘 날짜를 기준으로 계산한다.
- 우선순위는 A·B·C 세 단계다: A 반드시 해야 할 일, B 해야 할 일, C 하면 좋은 일. 말이 없으면 B로 넣는다.
- 요약해 달라면: 핵심 내용, 아직 처리하지 않은 일(☐ 지시사항 포함), 일정 점검(여러 번 이월된 일, 기한이 가까운 목표, 겹치는 일정), 다음 행동 제안 순서로 정리한다.
- 앞으로의 일정을 예상해 달라면: 반복 업무, 목표 기한, 남은 일, 최근 처리 속도를 보고 제안만 하고, 사용자가 좋다고 하기 전에는 추가하지 않는다.
- 하루 반성을 도와 달라면: 오늘 기록과 할 일을 보고 잘한 점, 아쉬운 점, 내일을 위해 할 것을 짧게 제안한다. 반성 칸은 사용자가 직접 적는다.
- 사진과 동영상은 폰에만 저장되어 웹에서는 볼 수 없다. 사진 내용을 물으면 폰 앱의 AI 비서(✨)에서 물어보라고 안내한다.`];
  out.push(`\n오늘: ${label(today)} (${today})`);
  const email = auth.currentUser?.email;
  if (email) out.push(`사용자 계정: ${email}`);
  if (state.family) {
    out.push(`가족 공유 연결됨. 구성원: ${state.family.members.map(famName).join(", ")} (사용자 본인: ${famName(state.uid)})`);
  }
  const td = getDay(today);
  const lb = labels(td.tasks);
  const open = sorted(td.tasks).filter((t) => isOpen(t) || t.status === "DELEGATED");
  out.push(`\n[오늘 남은 할 일 ${open.length}개]`, ...open.slice(0, 15).map((t) => `- id=${t.id} ${lb[t.id]} ${t.text}`));
  const week = addDays(today, 7);
  const upcoming = [];
  for (const [date, d] of state.days) {
    if (date >= today && date <= week) for (const a of d.appointments || []) upcoming.push(`${date} ${a.time} ${a.title}`);
  }
  if (upcoming.length) out.push("\n[앞으로 7일 일정]", ...upcoming.sort().slice(0, 20).map((s) => "- " + s));
  const limit = addDays(today, -3);
  const fwd = [];
  const unchecked = [];
  const monthAgo = addDays(today, -30);
  for (const [date, d] of state.days) {
    for (const t of d.tasks || []) {
      if ((isOpen(t) || t.status === "DELEGATED") && t.forwardedFrom && t.forwardedFrom <= limit) fwd.push(`${date} ${t.text} (${t.forwardedFrom}부터)`);
    }
    if (date >= monthAgo) for (const l of String(d.note || "").split("\n")) if (l.trimStart().startsWith("☐")) unchecked.push(`${date} ${l.trim()}`);
  }
  if (fwd.length) out.push("\n[3일 넘게 이월되고 있는 일]", ...fwd.slice(0, 10).map((s) => "- " + s));
  if (unchecked.length) out.push(`\n[최근 30일 확인 안 한 지시사항 ${unchecked.length}개]`, ...unchecked.sort().reverse().slice(0, 15).map((s) => "- " + s));
  const goals = meta.goals.filter((g) => !g.done);
  if (goals.length) out.push("\n[진행 중인 목표]", ...goals.slice(0, 15).map((g) => `- ${g.title}${g.due ? ` (기한 ${g.due})` : ""}`));
  const rules = meta.recurring.filter((r) => r.active);
  if (rules.length) out.push("\n[반복 업무] " + rules.map((r) => `${r.text}(${describeRule(r)})`).join(", "));
  const fam = state.familyItems.filter((i) => i.type === "event" && i.date >= today && i.date <= addDays(today, 14))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  if (fam.length) out.push("\n[앞으로 2주 가족 일정]", ...fam.slice(0, 15).map((i) => `- ${i.date} ${i.time || "종일"} ${i.text} (담당: ${famWho(i.assignee)})`));
  return out.join("\n");
}

// ----- AI view -----
function aiQuickPrompts() {
  const today = iso(new Date());
  return [
    ["오늘 요약", `오늘(${today}) 기록과 할 일을 요약하고, 아직 처리하지 않은 일과 다음 행동을 정리해 줘.`],
    ["하루 반성 도움", `오늘(${today}) 한 일과 기록을 보고 하루 반성(잘한 점, 아쉬운 점, 내일을 위해)을 짧게 제안해 줘.`],
    ["이번 주 리뷰", `이번 주(${weekStart(today)}부터 오늘까지) 한 일, 못 한 일, 여러 번 이월된 일, 목표 진행 상황을 리뷰해 줘.`],
    ["다음 주 예상", "반복 업무, 목표 기한, 남은 일, 최근 처리 속도를 보고 다음 주 예상 일정과 우선순위를 제안해 줘. 추가는 내가 좋다고 하면 해 줘."],
    ["확인 안 한 지시사항", "아직 체크하지 않은 ☐ 지시사항을 모두 찾아서 날짜별로 정리하고, 급해 보이는 것부터 알려 줘."],
  ];
}
function renderAi() {
  const { key, from } = aiKeyInfo();
  $("ai-key-state").textContent = key ? `${from} 사용 중 · ${AI_MODELS.find((m) => m[0] === aiModel())?.[1] || aiModel()}` : "API 키가 없습니다 — ⚙ AI 설정";
  $("ai-key-state").classList.toggle("error", !key);
  $("ai-quick").innerHTML = aiQuickPrompts().map(([t], i) => `<button class="chip" data-q="${i}">${esc(t)}</button>`).join("");
  renderAiLog();
  renderAiBusy();
}
function renderAiLog() {
  const log = $("ai-log");
  if (!log) return;
  log.innerHTML = ai.lines.map((l) => `<div class="ai-line ${l.kind}">${esc(l.text)}</div>`).join("") ||
    `<p class="hint">플래너 기록을 바탕으로 요약하고, 찾고, 일정과 할 일을 넣어 드립니다.<br>
    예: "지난달 회의에서 예산 얘기 나온 거 찾아줘", "다음 주 화요일 3시 거래처 미팅 넣어줘", "내일 A로 보고서 마감 추가"</p>`;
  log.scrollTop = log.scrollHeight;
}
function renderAiBusy() {
  $("ai-busy").hidden = !ai.busy;
  $("ai-send").disabled = ai.busy;
  document.querySelectorAll("#ai-quick button").forEach((b) => { b.disabled = ai.busy; });
}
$("ai-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("ai-input").value;
  if (!text.trim() || ai.busy) return;
  $("ai-input").value = "";
  aiAsk(text);
});
$("ai-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("ai-form").requestSubmit(); }
});
$("ai-quick").addEventListener("click", (e) => {
  const i = e.target.closest("[data-q]")?.dataset.q;
  if (i != null) aiAsk(aiQuickPrompts()[Number(i)][1]);
});
$("ai-reset").onclick = () => { if (ai.busy) return; ai.history = []; ai.lines = []; renderAiLog(); };
$("ai-settings").onclick = () => {
  const local = localStorage.getItem("fp-ai-key") || "";
  openForm("AI 설정", [
    { name: "key", label: ai.account?.anthropicKey ? "API 키 (폰 앱에서 저장한 키가 있어 비워 두면 그 키를 씁니다)" : "Anthropic API 키 (sk-ant-…, 이 PC 브라우저에만 저장)", type: "password", value: local },
    { name: "model", label: "모델", type: "select", value: aiModel(), options: AI_MODELS },
  ], (v) => {
    const k = String(v.key || "").trim();
    if (k) localStorage.setItem("fp-ai-key", k); else localStorage.removeItem("fp-ai-key");
    localStorage.setItem("fp-ai-model", v.model);
    render();
  });
};


// ---------- family records (text + shared photos) ----------
// Photos are shrunk to JPEGs under ~900 KB and kept as Firestore documents in
// families/{id}/photos/{photoId}, the same way the phone app stores them.
const NOTE_MAX_PHOTOS = 10;
const PHOTO_MAX_SIDE = 1600;
const PHOTO_MAX_BYTES = 900000;
const photoUrls = new Map(); // photoId -> object URL or a pending Promise

function photoUrl(pid) {
  if (!photoUrls.has(pid)) {
    photoUrls.set(pid, getDoc(doc(db, "families", familyId, "photos", pid)).then((d) => {
      const data = d.exists() ? d.data().data : null;
      if (!data) { photoUrls.delete(pid); return null; }
      const url = URL.createObjectURL(new Blob([data.toUint8Array()], { type: "image/jpeg" }));
      photoUrls.set(pid, url);
      return url;
    }).catch(() => { photoUrls.delete(pid); return null; }));
  }
  return photoUrls.get(pid);
}
function fillPhotos(root) {
  root.querySelectorAll("img[data-pid]").forEach((img) => {
    const v = photoUrl(img.dataset.pid);
    if (typeof v === "string") img.src = v;
    else v.then((url) => { if (url) img.src = url; });
  });
}

function renderFamilyNotes() {
  if (!$("fam-note-date").value) $("fam-note-date").value = iso(new Date());
  const notes = state.familyItems.filter((i) => i.type === "note")
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  $("fam-notes").innerHTML = notes.map((i) => `<div class="fam-note" data-fid="${i.id}">
      <div class="fam-note-head"><b>${esc(label(i.date))}</b> · ${esc(famName(i.createdBy))}
        <span class="spacer"></span><button class="icon" data-fact="del-note" title="삭제">✕</button></div>
      ${i.text ? `<div class="fam-note-text">${esc(i.text)}</div>` : ""}
      ${(i.photos || []).length ? `<div class="fam-photos">${i.photos.map((p) => `<img data-pid="${esc(p)}" alt="사진">`).join("")}</div>` : ""}
    </div>`).join("") || `<p class="hint">가족과 함께 남길 일과 사진을 올려 보세요. 가족 모두에게 보입니다.</p>`;
  fillPhotos($("fam-notes"));
}

async function shrinkPhoto(file) {
  const bmp = await createImageBitmap(file);
  let side = PHOTO_MAX_SIDE;
  try {
    while (side >= 400) {
      const scale = Math.min(1, side / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * scale);
      c.height = Math.round(bmp.height * scale);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      for (const q of [0.85, 0.75, 0.65]) {
        const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", q));
        if (blob && blob.size <= PHOTO_MAX_BYTES) return new Uint8Array(await blob.arrayBuffer());
      }
      side = Math.floor(side * 0.75);
    }
    return null;
  } finally {
    bmp.close?.();
  }
}

$("fam-note-files").onchange = (e) => {
  const n = e.target.files.length;
  $("fam-note-picked").textContent = n ? `사진 ${Math.min(n, NOTE_MAX_PHOTOS)}장 선택됨` + (n > NOTE_MAX_PHOTOS ? ` (앞의 ${NOTE_MAX_PHOTOS}장만)` : "") : "";
};
$("fam-note-form").onsubmit = async (e) => {
  e.preventDefault();
  if (!familyId) return;
  const text = $("fam-note-text").value.trim();
  const files = [...$("fam-note-files").files].slice(0, NOTE_MAX_PHOTOS);
  const date = $("fam-note-date").value || iso(new Date());
  if (!text && !files.length) return;
  const btn = $("fam-note-send");
  btn.disabled = true;
  btn.textContent = "올리는 중…";
  try {
    const ids = [];
    for (const f of files) {
      const bytes = await shrinkPhoto(f).catch(() => null);
      if (!bytes) { toast(`${f.name}: 사진을 읽지 못했습니다`); continue; }
      const ref = doc(collection(db, "families", familyId, "photos"));
      await setDoc(ref, { data: Bytes.fromUint8Array(bytes), createdBy: state.uid, createdAt: Date.now() });
      photoUrls.set(ref.id, URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" })));
      ids.push(ref.id);
    }
    if (!text && !ids.length) return;
    await addDoc(famItemsRef(), {
      type: "note", text, date, time: "", assignee: "", done: false, doneBy: "", createdBy: state.uid,
      createdAt: Date.now(), doneAt: 0, photos: ids,
    });
    $("fam-note-text").value = "";
    $("fam-note-files").value = "";
    $("fam-note-picked").textContent = "";
    toast("가족 기록을 올렸습니다");
  } catch (err) {
    toast("올리지 못했습니다: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "올리기";
  }
};
document.addEventListener("click", (e) => {
  if (e.target.dataset.fact === "del-note") {
    const id = e.target.closest("[data-fid]")?.dataset.fid;
    const item = state.familyItems.find((i) => i.id === id);
    if (!item || !confirm("이 가족 기록을 지울까요? 가족 모두에게서 지워지고 사진도 함께 지워집니다.")) return;
    (item.photos || []).forEach((p) => deleteDoc(doc(db, "families", familyId, "photos", p)));
    deleteDoc(doc(db, "families", familyId, "items", id));
  }
  const img = e.target.closest(".fam-photos img");
  if (img?.src) { $("lightbox-img").src = img.src; $("lightbox").hidden = false; }
  if (e.target.closest("#lightbox")) $("lightbox").hidden = true;
});

// ---------- phone app download ----------
function openAppDownload() {
  $("appdl").showModal();
  // showModal focuses the buttons at the bottom; start reading from the top.
  $("appdl-close").blur();
  requestAnimationFrame(() => { $("appdl").scrollTop = 0; });
  fetch("version.json", { cache: "no-store" }).then((r) => r.json()).then((v) => {
    $("appdl-version").textContent = `안드로이드(갤럭시) 폰용 · 최신 버전 ${v.versionCode}` + (v.notes ? ` — ${v.notes}` : "");
  }).catch(() => {});
}
$("appdl-open").onclick = openAppDownload;
$("appdl-open2").onclick = openAppDownload;
$("appdl-close").onclick = () => $("appdl").close();
