// The Chat tab of the watch page. Put inside page.html by watch.mjs; uses its api(), esc() and act.
const C = { agents: [], agent: null, list: null, all: false, chat: null, job: null, pending: null, form: null, n: 60, sending: false, view: 0 };
const TOOLS = { claude: "Claude Code", codex: "Codex", gemini: "Antigravity", mistral: "Vibe", grok: "Grok", copilot: "Copilot" };
const agentOf = (id) => C.agents.find((x) => x.id === id), labelOf = (id) => agentOf(id)?.label || NAMES[id] || id;
const cSay = (html, kind = "") => { $("cMsg").innerHTML = html; $("cMsg").className = kind; };
const post = (path, data) => fetch("/api/chat/" + path, { method: "POST", headers: { "x-brighella-token": T, "content-type": "application/json" }, body: JSON.stringify(data) }).then(async (r) => { const b = await r.json(); if (!r.ok) throw Object.assign(new Error(b.error), { code: b.code }); return b; });

// ---------- text ----------
// Escaped first; then only code, bold and headings get a tag of ours.
const inline = (s) => esc(s).replace(/`([^`\n]+)`/g, "<code>$1</code>").replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/^#{1,6} (.+)$/gm, "<b>$1</b>");
const rich = (s) => String(s).split(/^```/m).map((p, i) => (i % 2 ? "<pre>" + esc(p.replace(/^[^\n]*\n/, "").replace(/\n$/, "")) + "</pre>" : p.trim() ? "<div>" + inline(p.trim()) + "</div>" : "")).join("");
const cWhen = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "");
function bubbles(list, agent) {
  let out = "", steps = [];
  const flush = () => { if (steps.length) out += '<details class="steps"><summary>' + steps.length + (steps.length > 1 ? " steps" : " step") + "</summary>" + steps.map((x) => "<div>" + esc(x) + "</div>").join("") + "</details>"; steps = []; };
  for (const m of list) {
    if (m.role === "tool") { steps.push(m.text); continue; }
    flush();
    if (m.role === "note") { out += '<div class="note">' + esc(m.text) + "</div>"; continue; }
    const mine = m.role === "user", body = mine && (m.text.length > 1500 || m.text.startsWith("The user goes on with you a conversation they had")) ? "<details><summary>" + esc(m.text.slice(0, 300)) + "... (" + m.text.length.toLocaleString() + " characters)</summary><div>" + esc(m.text) + "</div></details>" : mine ? "<div>" + esc(m.text) + "</div>" : rich(m.text);
    out += '<div class="bubble ' + (mine ? "me" : "them") + '"><div class="mute">' + (mine ? "You" : esc(labelOf(agent))) + (m.t ? ", " + esc(cWhen(m.t)) : "") + "</div>" + body + "</div>";
  }
  flush();
  return out;
}

// ---------- the list ----------
function drawList() {
  const l = C.list;
  $("cList").innerHTML = !l ? '<div class="empty">Reading...</div>' : (l.chats.map((c) => '<button class="conv" data-act="cOpen" data-id="' + esc(c.id) + '"' + (C.chat?.id === c.id ? ' aria-current="true"' : "") + "><b>" + esc(c.title) + '</b><span class="mute">' + esc((c.cwd || "").split(/[\\/]/).filter(Boolean).pop() || "folder unknown") + ", " + dur(Date.now() - c.at) + " ago" + (c.busy ? ' <span class="running">answering</span>' : "") + (c.program ? ' <span class="tag">by a program</span>' : "") + "</span></button>").join("") ||
    '<div class="empty">' + ($("cFind").value ? "No conversation matches." : "No conversation yet in " + esc(TOOLS[C.agent]) + ".") + "</div>") +
    (l.more ? '<button data-act="cMore">Show more</button>' : "") + (l.hidden || C.all ? '<button class="link mute" data-act="cAll">' + (C.all ? "Hide those started by programs" : "Show " + l.hidden + " started by programs, Brighella included") + "</button>" : "");
}
async function loadList() {
  const agent = C.agent, q = $("cFind").value.trim();
  try { const l = await api("chat/list", { agent, q, all: C.all ? 1 : "", n: C.n }); if (agent === C.agent && q === $("cFind").value.trim()) { C.list = l; drawList(); } }
  catch (e) { if (agent === C.agent) $("cList").textContent = e.message; }
}

// ---------- the conversation ----------
const atEnd = () => { const v = $("cView"); return v.scrollHeight - v.scrollTop - v.clientHeight < 80; };
function drawChat(stay) {
  const v = $("cView"), c = C.chat, end = !stay && atEnd(), was = v.scrollHeight - v.scrollTop;
  v.innerHTML = (c?.more != null ? '<button data-act="cEarlier">Show earlier messages</button>' : "") + (c?.messages ? bubbles(c.messages, C.agent) : c ? '<div class="empty">Reading...</div>' : C.pending ? "" : '<div class="empty">A new conversation with ' + esc(labelOf(C.agent)) + ". It is kept with those of " + esc(TOOLS[C.agent]) + ".</div>") +
    (C.pending && c?.last === C.pending.seen ? bubbles([{ role: "user", text: C.pending.text }], C.agent) : "") +
    (C.job ? '<div class="bubble them"><div class="mute"><span class="running">' + esc(labelOf(C.agent)) + " is working</span> " + dur(Date.now() - (C.job.started || Date.now())) + "</div>" + (C.job.steps || []).slice(-6).map((x) => '<div class="mute">' + esc(x) + "</div>").join("") + '<div class="row"><button data-act="cStop">Stop</button></div></div>' : "") +
    (C.after ? '<details class="steps"' + (/Files changed(?!: none)|Undo/.test(C.after) ? " open" : "") + "><summary>About this answer</summary><div>" + esc(C.after) + "</div></details>" : "");
  if (end) v.scrollTop = v.scrollHeight; else if (stay) v.scrollTop = v.scrollHeight - was;
}
function drawBar() {
  const c = C.chat, a = agentOf(C.agent);
  $("cTitle").textContent = c?.title || (c ? "" : "New conversation with " + labelOf(C.agent));
  $("cInfo").innerHTML = c?.messages ? esc([c.cwd, c.model, c.effort].filter(Boolean).join(", ")) + (c.open ? '<div class="waiting">Open in another window: you can read it here, and write once it is closed there.</div>' : "") + (c.gone ? '<div class="failed">Its folder is gone: it can only go on in a copy.</div>' : "") + (c.locked ? "<div>" + esc(c.locked) + "</div>" : "") + (c.warning ? '<div class="waiting">' + esc(c.warning) + "</div>" : "") : "";
  $("cTools").innerHTML = c?.messages ? '<button data-act="cGive">Continue with another AI...</button>' + (c.resume ? '<button data-act="cCopy" title="' + esc(c.resume) + '">Copy the command for ' + esc(TOOLS[C.agent]) + "</button>" : "") : "";
  $("cWrite").hidden = !a || !!c?.locked || !!c?.gone || !!C.form;
  $("cDirL").hidden = !!c && !!c.cwd;
  $("cModel").disabled = !!c && !!a?.fixedModel;
  $("cModel").title = c && a?.fixedModel ? "Vibe keeps the model a conversation was started with" : "";
  $("cSend").disabled = !!C.job || C.sending || (!!c && !c.messages);
}
function drawForm() {
  const f = C.form;
  $("cForm").hidden = !f;
  if (!f) return;
  $("cForm").innerHTML = '<div class="card"><h3>Continue this conversation with another AI</h3><div class="mute">It starts a new conversation there, with what you and ' + esc(labelOf(C.agent)) + " said. This one does not change.</div>" +
    '<div class="row"><label>AI<select id="gTo">' + C.agents.map((x) => '<option value="' + esc(x.id) + '">' + esc(x.label) + (x.id === C.agent ? " (a copy)" : "") + "</option>").join("") + '</select></label><label>Model<input id="gModel" list="gModels" placeholder="default"></label><datalist id="gModels"></datalist><label>Effort<select id="gEffort"></select></label></div>' +
    '<label>What you ask it (optional)<textarea id="gText" rows="2" placeholder="Go on with what is left."></textarea></label><div id="gPlan"></div><div class="row"><button class="main" data-act="cPlan" id="gGo">See what is sent</button><button data-act="cGiveNo">Cancel</button></div></div>';
  $("gTo").value = f.to;
  giveTo();
}
function giveTo() { const a = agentOf($("gTo").value); C.form.plan = null; $("gPlan").textContent = ""; $("gGo").dataset.act = "cPlan"; $("gGo").textContent = "See what is sent"; $("gModel").value = ""; $("gModel").placeholder = a.model || "default"; $("gModels").innerHTML = options(a.models); $("gEffort").innerHTML = efforts(a); }
const options = (l) => l.map((m) => '<option value="' + esc(m) + '"></option>').join(""), efforts = (a, now) => a.efforts.map((e) => "<option" + (e === (a.efforts.includes(now) ? now : a.effort) ? " selected" : "") + ">" + esc(e) + "</option>").join("");
function choose(c) { // model, effort and rights for this conversation
  const a = agentOf(C.agent);
  if (!a) return;
  $("cModel").value = c?.model || ""; $("cModel").placeholder = a.model || "default";
  $("cModels").innerHTML = options(a.models); $("cEffort").innerHTML = efforts(a, c?.effort);
  $("cRights").value = "read"; $("cRights").options[1].disabled = !a.write;
  $("cWeb").checked = false; $("cWeb").disabled = !a.web;
}

async function readChat(first) {
  const c = C.chat;
  if (!c) return;
  const got = await api("chat/read", { agent: C.agent, chat: c.id, have: first ? "" : c.version, open: c.open ? 1 : "" });
  if (C.chat !== c) return;
  if (got.busy && !C.job) C.job = { id: got.busy };
  if (got.same) { if ("open" in got && got.open !== c.open) { c.open = got.open; drawBar(); } return; }
  const start = got.messages[0]?.k, joined = c.messages?.some((m) => m.k === start), old = joined ? c.messages.filter((m) => m.k < start) : [];
  Object.assign(c, got, { messages: [...old, ...got.messages], more: old.length ? c.more : got.more });
  if (first) choose(c);
  drawBar(); drawChat();
  if (first) $("cView").scrollTop = $("cView").scrollHeight;
}
async function openChat(id) {
  C.view++;
  Object.assign(C, { chat: id ? { id } : null, job: null, pending: null, after: "", form: null });
  cSay(""); drawForm(); drawList(); drawBar(); drawChat(); $("chat").classList.toggle("reading", true);
  if (id) await readChat(true); else choose(null);
}
async function followJob() {
  const j = C.job;
  if (!j) return;
  const got = await api("chat/job", { id: j.id });
  if (C.job !== j) return;
  Object.assign(j, got);
  if (got.status === "running") return drawChat();
  C.job = null;
  C.after = got.status === "done" ? got.footer : "";
  const sent = C.pending; C.pending = null;
  if (!C.chat && got.chat) C.chat = { id: got.chat };
  if (C.chat) await readChat(!C.chat.messages).catch((e) => cSay(esc(e.message), "failed"));
  if (got.status !== "done") {
    cSay(esc(got.status === "cancelled" ? "Stopped." : got.error.split("\n\n---\n")[0].slice(0, 1500) || "It ended without an answer (" + got.status + ")."), got.status === "cancelled" ? "" : "failed");
    // Nothing got in the conversation: the message goes back in the box.
    if (sent && !$("cText").value && (!C.chat || C.chat.last === sent.seen)) $("cText").value = sent.text;
  }
  drawBar(); drawChat(); loadList();
}
async function sendIt(sure) {
  const text = $("cText").value, c = C.chat;
  if (!text.trim() || C.job || C.sending) return;
  const view = C.view;
  C.sending = true; cSay(""); drawBar();
  try {
    const { job } = await post("send", { agent: C.agent, chat: c?.id, text, seen: c?.last, sure, model: c && agentOf(C.agent).fixedModel ? "" : $("cModel").value, effort: $("cEffort").value, cwd: $("cDir").value, write: $("cRights").value === "write", web: $("cWeb").checked });
    if ($("cText").value === text) $("cText").value = ""; // not what was typed meanwhile
    if (C.view !== view) return;
    Object.assign(C, { job: { id: job, started: Date.now() }, pending: { text, seen: c?.last }, after: "" });
    drawBar(); drawChat(); $("cView").scrollTop = $("cView").scrollHeight;
  } catch (e) {
    if (C.view !== view) return;
    if (e.code === "changed") await readChat();
    if (e.code === "open") { c.open = true; drawBar(); }
    cSay(esc(e.message) + (e.code === "open" ? '<div class="row"><button data-act="cGive" data-id="' + esc(C.agent) + '">Continue in a copy...</button></div>' : e.code === "unsure" ? '<div class="row"><button data-act="cSure">It is not open elsewhere: send</button></div>' : ""), "failed");
  } finally { C.sending = false; drawBar(); }
}

Object.assign(act, {
  tabWatch: () => { location.hash = ""; }, tabChat: () => { location.hash = "talk"; },
  cAllow: async () => { await post("allow", {}); await startChat(); },
  cOpen: (id) => openChat(id),
  cNew: () => openChat(null).then(() => $("cText").focus()),
  cBack: () => $("chat").classList.remove("reading"),
  cAll: () => { C.all = !C.all; return loadList(); },
  cMore: () => { C.n += 100; return loadList(); },
  cEarlier: async () => { const c = C.chat, got = await api("chat/read", { agent: C.agent, chat: c.id, before: c.more }); if (C.chat !== c) return; c.messages = [...got.messages, ...c.messages]; c.more = got.more; drawChat(true); },
  cStop: () => api("cancel", { id: C.job.id }, "POST"),
  cSend: () => sendIt(false), cSure: () => sendIt(true),
  cCopy: async (_, b) => { await navigator.clipboard.writeText(C.chat.resume); cSay("Copied" + (C.chat.shell ? " (for " + esc(C.chat.shell) + ")" : "") + ": <code>" + esc(C.chat.resume) + "</code>"); },
  cGive: (to) => { C.form = { to: to || C.agents.find((x) => x.id !== C.agent)?.id || C.agent }; cSay(""); drawForm(); drawBar(); },
  cGiveNo: () => { C.form = null; drawForm(); drawBar(); },
  cPlan: async () => {
    const f = C.form, p = await post("plan", { agent: C.agent, chat: C.chat.id, to: $("gTo").value, text: $("gText").value });
    if (C.form !== f) return;
    f.plan = p;
    $("gPlan").innerHTML = '<div class="row"><span><b>' + esc(p.messages) + (p.messages > 1 ? " messages" : " message") + "</b>, " + p.characters.toLocaleString() + " characters (about " + p.tokens.toLocaleString() + " tokens), go to <b>" + esc(p.provider) + "</b> through " + esc(p.to) + ". It can read, not edit.</span></div>" +
      (p.left ? '<div class="waiting">' + esc(p.left) + " messages in the middle are left out: the conversation is too long.</div>" : "") + (p.cut ? '<div class="waiting">The last message is cut: it is too long.</div>' : "") + (p.unread ? '<div class="waiting">' + esc(p.unread) + " entries are too large to be read (a picture, most often). If they hold messages, these are not passed on.</div>" : "") + (p.secret ? '<div class="failed">It seems to contain a key or a token. Look at it before you send it.</div>' : "") +
      (p.cwd ? "" : '<div class="waiting">The folder of this conversation is unknown or gone.</div><label>Folder<input id="gDir" list="cDirs" placeholder="/path/of/the/project"></label>');
    $("gGo").dataset.act = "cGo"; $("gGo").textContent = "Send to " + p.provider;
  },
  cGo: async () => {
    const f = C.form, to = $("gTo").value, text = $("gText").value.trim();
    if (!f?.plan || f.sent) return;
    f.sent = true; $("gGo").disabled = true;
    const { job } = await post("transfer", { agent: C.agent, chat: C.chat.id, to, text, last: f.plan.last, model: $("gModel").value, effort: $("gEffort").value, cwd: $("gDir")?.value }).catch((e) => { f.sent = false; if (C.form === f) $("gGo").disabled = false; throw e; });
    if (C.form !== f) return;
    const from = C.chat.title;
    $("cAgent").value = C.agent = to; C.list = null;
    await openChat(null);
    Object.assign(C, { job: { id: job, started: Date.now() }, pending: { text: "[The conversation \"" + from + "\" was passed on]" + (text ? "\n\n" + text : "") } });
    drawBar(); drawChat(); loadList();
  },
});

// ---------- the tab ----------
async function startChat() {
  if (!C.agents.length) { $("cAsk").hidden = false; $("cAsk").textContent = "Looking for your agents..."; }
  const got = await api("chat/agents"), on = got.setting === "on";
  $("cAsk").hidden = on; $("cBox").hidden = !on;
  if (!on) {
    $("cAsk").innerHTML = "<h2>Talk to your agents from here</h2>" + (got.setting === "off" ? "<p>The chat is turned off in your settings. To turn it on: <code>brighella config set chat on</code></p>"
      : "<p>Choose an AI, continue one of its conversations or start a new one. What you write here is in the conversation of its CLI, and what you write in the CLI shows up here.</p><p>For that, this page reads the conversations that your CLIs keep on this computer. They are not copied, and nothing is sent before you press Send. A message uses your quota, as in the CLI.</p><div class=\"row\"><button class=\"main\" data-act=\"cAllow\">Turn on the chat</button></div>");
    return;
  }
  C.agents = got.agents;
  $("cDirs").innerHTML = options(got.folders);
  if (!$("cDir").value) $("cDir").value = got.folders[0] || "";
  $("cAgent").innerHTML = C.agents.map((x) => '<option value="' + esc(x.id) + '">' + esc(x.label) + "</option>").join("");
  C.agent = agentOf(C.agent)?.id || C.agents[0]?.id || null;
  if (!C.agent) { $("cList").textContent = "No agent is installed."; return; }
  $("cAgent").value = C.agent;
  if (!C.chat && !C.job) await openChat(null);
  $("chat").classList.remove("reading");
  await loadList();
}
const chatShown = () => location.hash === "#talk";
function showTab() {
  $("chat").hidden = !chatShown(); $("watch").hidden = chatShown(); $("viewBtn").hidden = chatShown();
  $("tabWatch").setAttribute("aria-pressed", !chatShown()); $("tabChat").setAttribute("aria-pressed", chatShown());
  if (chatShown() && !C.agents.length) startChat().catch((e) => { $("cAsk").hidden = false; $("cAsk").textContent = e.message; });
}
addEventListener("hashchange", showTab);
$("cAgent").addEventListener("change", () => { C.agent = $("cAgent").value; C.list = null; C.n = 60; openChat(null).then(() => { $("chat").classList.remove("reading"); return loadList(); }); });
let typing = 0;
$("cFind").addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(loadList, 250); });
$("cForm").addEventListener("change", (e) => { if (e.target.id === "gTo") giveTo(); });
// What was agreed to is what is sent: another text needs another look.
$("cForm").addEventListener("input", (e) => { if (e.target.id === "gText" && C.form?.plan) { C.form.plan = null; $("gPlan").textContent = ""; $("gGo").dataset.act = "cPlan"; $("gGo").textContent = "See what is sent"; } });
$("cText").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendIt(false); } });
let ticks = 0, ticking = false;
setInterval(async () => {
  if (!chatShown() || document.hidden || !C.agents.length || ticking) return;
  ticking = true;
  try { if (C.chat?.messages) await readChat(); if (C.job) await followJob(); if (++ticks % 8 === 0) await loadList(); } catch { /* said by the other refresh, or tried again */ } finally { ticking = false; }
}, 1500);
showTab();
