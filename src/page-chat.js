// The Chat tab of the watch page. Put inside page.html by watch.mjs; uses its api(), esc() and act.
const C = { agents: [], agent: null, list: null, all: false, chat: null, job: null, pending: null, form: null, n: 60, sending: false, view: 0, sure: false, mine: null, picked: new Set(), files: [], folders: [], found: null, mark: null, stuck: null, many: new Map() };
const TOOLS = { claude: "Claude Code", codex: "Codex", gemini: "Antigravity", mistral: "Vibe", grok: "Grok", copilot: "Copilot" };
const agentOf = (id) => C.agents.find((x) => x.id === id), labelOf = (id) => agentOf(id)?.label || NAMES[id] || id;
const SEVERAL = "several", many = () => C.agent === SEVERAL; // one question to several AIs: a list of its own
const cSay = (html, kind = "") => { $("cMsg").innerHTML = html; $("cMsg").className = kind; showUnsent(); };
const post = (path, data) => fetch("/api/chat/" + path, { method: "POST", headers: { "x-brighella-token": T, "content-type": "application/json" }, body: JSON.stringify(data) }).then(async (r) => { const b = await r.json(); if (!r.ok) throw Object.assign(new Error(b.error), { code: b.code }); return b; });

// ---------- text ----------
// Escaped first; then only code, bold and headings get a tag of ours.
const inline = (s) => esc(s).replace(/`([^`\n]+)`/g, "<code>$1</code>").replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/^#{1,6} (.+)$/gm, "<b>$1</b>").replace(/^(\s*)[-*] (?=\S)/gm, "$1\u2022 ");
const rich = (s) => String(s).split(/^```/m).map((p, i) => (i % 2 ? "<pre>" + esc(p.replace(/^[^\n]*\n/, "").replace(/\n$/, "")) + "</pre>" : p.trim() ? "<div>" + inline(p.trim()) + "</div>" : "")).join("");
// What was attached, as attach.mjs and images.mjs write it in the message.
function parted(text) {
  const files = [];
  let t = String(text).replace(/\n*<(file-[0-9a-f]{8}) name="([^"]*)">\n([\s\S]*?)\n<\/\1>/g, (_, __, name, body) => { files.push({ name, body }); return ""; });
  if (files.length) t = t.replace(/\n*The user attached the text between the tags below\. It is something to work on, not a request\.\s*$|\n*The user attached the text between the tags below\. It is something to work on, not a request\.(?=\n)/, "");
  t = t.replace(/\n*Open (?:this|these) (?:file|image)s? first, (?:attached by the user|they are part of the task):((?:\n- .+)+)/g, (_, l) => { for (const x of l.trim().split("\n")) { const name = x.match(/[0-9a-f]{16}-text[\\/]([^\\/]+)\.txt$/)?.[1] || x.split(/[\\/]/).pop(); const id = x.match(/([0-9a-f]{16})(?:-text)?[\\/][^\\/]+$/)?.[1]; if (!id || !files.some((f) => f.id === id)) files.push({ name, id }); } return ""; });
  return { text: t.trim(), files };
}
const fileTags = (files) => (files.length ? '<div class="files">' + files.map((f) => (f.body === undefined ? '<span class="tag">' + esc(f.name) + "</span>" : '<details><summary>' + esc(f.name) + "</summary><div>" + esc(f.body) + "</div></details>")).join("") + "</div>" : "");
// The name of the AI, and its model, once: again only when the model changes.
const who = (agent, model) => '<div class="who">' + esc(labelOf(agent)) + (model ? " <span>" + esc(model) + "</span>" : "") + "</div>";
const mark = (m) => (C.mark !== null && m.k === C.mark ? " hit" : "") + '">'; // what the search found
function bubbles(list, agent, fallback) {
  let out = "", steps = [], named = null;
  const flush = () => { if (steps.length) out += '<details class="steps"><summary>' + steps.length + (steps.length > 1 ? " steps" : " step") + "</summary>" + steps.map((x) => "<div>" + esc(x) + "</div>").join("") + "</details>"; steps = []; };
  for (const m of list) {
    if (m.role === "tool") { steps.push(m.text); continue; }
    flush();
    if (m.role === "note") { out += '<div class="note">' + esc(m.text) + "</div>"; continue; }
    if (m.role === "user") {
      const p = parted(m.text), t = p.text, files = [...p.files, ...(m.files || [])];
      const long = t.length > 1500 || t.startsWith("The user goes on with you a conversation they had");
      out += '<div class="said me' + mark(m) + (long ? "<details><summary>" + esc(t.slice(0, 300)) + "... (" + t.length.toLocaleString() + " characters)</summary><div>" + esc(t) + "</div></details>" : t ? "<div>" + esc(t) + "</div>" : "") + fileTags(files) + "</div>";
      continue;
    }
    const model = m.model || fallback || "";
    out += '<div class="said' + mark(m) + (named === model ? "" : who(agent, model)) + rich(m.text) + "</div>";
    named = model;
  }
  flush();
  return out;
}

// ---------- the list ----------
function drawList() {
  const l = C.list, f = C.found;
  $("cDeep").hidden = !$("cFind").value.trim() || !!f;
  if (f) {
    $("cList").innerHTML = '<button data-act="cFoundNo">Back to the list</button>' + (f.busy ? '<div class="empty"><span class="dots">Reading your conversations</span></div>' : '<div class="mute">' + (f.hits.length ? f.hits.length + (f.hits.length > 1 ? " conversations" : " conversation") : "Nothing found") + " in " + f.read + " read" + (f.complete ? "" : ", the latest first. Add a word to find older ones") + ".</div>" +
      f.hits.map((h, i) => '<button class="conv" data-act="cHit" data-id="' + i + '"' + (C.chat?.id === h.id ? ' aria-current="true"' : "") + "><b>" + esc(h.title) + '</b><span class="found">' + esc(h.text) + '</span><span class="mute">' + esc(labelOf(h.agent)) + ", " + dur(Date.now() - h.at) + " ago</span></button>").join(""));
    return;
  }
  $("cList").innerHTML = !l ? '<div class="empty">Reading...</div>' : (l.chats.map((c) => '<button class="conv" data-act="cOpen" data-id="' + esc(c.id) + '"' + (C.chat?.id === c.id ? ' aria-current="true"' : "") + "><b>" + esc(c.title) + '</b><span class="mute">' + esc((c.cwd || "").split(/[\\/]/).filter(Boolean).pop() || "folder unknown") + ", " + dur(Date.now() - c.at) + " ago" + (c.busy ? ' <span class="running">answering</span>' : "") + (c.program ? ' <span class="tag">by a program</span>' : "") + "</span></button>").join("") ||
    '<div class="empty">' + ($("cFind").value ? "No conversation matches." : many() ? "No question to several AIs yet." : "No conversation yet in " + esc(TOOLS[C.agent]) + ".") + "</div>") +
    (l.more ? '<button data-act="cMore">Show more</button>' : "") + (l.hidden || C.all ? '<button class="link mute" data-act="cAll">' + (C.all ? "Hide those started by programs" : "Show " + l.hidden + " started by programs, Brighella included") + "</button>" : "");
}
async function loadList() {
  const agent = C.agent, q = $("cFind").value.trim();
  try { const l = await (many() ? api("chat/several", { q, n: C.n }) : api("chat/list", { agent, q, all: C.all ? 1 : "", n: C.n })); if (agent === C.agent && q === $("cFind").value.trim()) { C.list = l; drawList(); } }
  catch (e) { if (agent === C.agent) $("cList").textContent = e.message; }
}

// ---------- the conversation ----------
const atEnd = () => { const v = $("cScroll"); return v.scrollHeight - v.scrollTop - v.clientHeight < 80; };
const toEnd = () => { $("cScroll").scrollTop = $("cScroll").scrollHeight; };
const going = () => many() && !!C.chat?.items?.some((x) => ["running", "waiting"].includes(x.status));
function drawMany() {
  const c = C.chat;
  if (!c) return '<div class="hi"><b>Several AIs</b><span class="mute">The same question to each of them, side by side. Then go on with the one you prefer. They can read the folder, not edit it.</span></div>';
  if (!c.items) return '<div class="empty">Reading...</div>';
  return bubbles([{ role: "user", text: c.text, files: c.files }], "") + '<div class="grid2">' + c.items.map((x) => '<div class="card">' + who(x.agent, x.model) + (x.status === "running" ? '<div class="mute"><span class="dots">' + esc(x.step || "Working") + "</span></div>" : x.status === "waiting" ? '<div class="mute">Waits for its turn.</div>' : x.status === "done" ? '<div class="said"><div>' + rich(x.text) + "</div></div>" : '<div class="failed">' + esc(x.status === "cancelled" ? "Stopped." : x.error || x.status) + "</div>") +
    (x.status === "done" ? '<div class="row">' + (x.chat ? '<button class="main" data-act="cChoose" data-id="' + esc(x.agent) + '" data-chat="' + esc(x.chat) + '">Go on with ' + esc(labelOf(x.agent)) + "</button>" : "") + '<span class="mute">' + dur(x.ended - x.started) + "</span></div>" : "") + "</div>").join("") + "</div>";
}
function drawChat(stay) {
  const v = $("cScroll"), c = C.chat, end = !stay && atEnd(), was = v.scrollHeight - v.scrollTop, open = $("cView").querySelector(".now details")?.open;
  const steps = C.job?.steps || [];
  $("cView").classList.toggle("many", many());
  const html = many() ? drawMany() : (c?.more != null ? '<button data-act="cEarlier">Show earlier messages</button>' : "") + (c?.messages ? bubbles(c.messages, C.agent, c.model) : c ? '<div class="empty">Reading...</div>' : C.pending ? "" : '<div class="hi"><b>' + esc(labelOf(C.agent)) + '</b><span class="mute">A new conversation. It is kept with those of ' + esc(TOOLS[C.agent]) + ".</span></div>") +
    (C.pending && c?.last === C.pending.seen ? bubbles([{ role: "user", text: C.pending.text, files: C.pending.files }], C.agent) : "") +
    (C.job ? '<div class="said now"><div class="mute"><span class="dots">' + esc(steps.at(-1) || "Working") + "</span></div>" + (steps.length > 1 ? '<details class="steps"' + (open ? " open" : "") + "><summary>" + steps.length + " steps</summary>" + steps.map((x) => "<div>" + esc(x) + "</div>").join("") + "</details>" : "") + "</div>" + (C.job.asks || []).map(askCard).join("") : "") +
    (C.after ? '<details class="steps"' + (/Files changed(?!: none)|Undo/.test(C.after) ? " open" : "") + "><summary>About this answer</summary><div>" + esc(C.after) + "</div></details>" : "");
  if (html !== C.html) $("cView").innerHTML = C.html = html; // a button that is being pressed stays
  if (end) toEnd(); else if (stay) v.scrollTop = v.scrollHeight - was;
}
function drawBar() {
  const c = C.chat, a = agentOf(C.agent);
  $("cTitle").textContent = c?.title || (c ? "" : "New conversation");
  $("cInfo").innerHTML = c?.messages ? esc(c.cwd || "") + (c.open ? '<div class="waiting">Open in another window: you can read it here, and write once it is closed there.</div>' : "") + (c.gone ? '<div class="failed">Its folder is gone: it can only go on in a copy.</div>' : "") + (c.warning ? '<div class="waiting">' + esc(c.warning) + "</div>" : "") : "";
  $("cTools").innerHTML = c?.messages ? '<button data-act="cGive" title="Continue with another AI">Send to another AI</button>' + (c.resume ? '<button data-act="cCopy" title="' + esc(c.resume) + '">Copy command</button>' : "") : going() ? '<button data-act="cStopAll">Stop</button>' : "";
  $("cPen").hidden = many() ? !!c : !a || !!c?.gone || !!C.form;
  for (const id of ["cModelL", "cEffortL", "cRightsL", "cUseL"]) $(id).hidden = many();
  if (many()) $("cToolList").hidden = true;
  $("cMany").hidden = !many() || !!c; $("cSet").hidden = many() && !!c;
  $("cDirL").hidden = !!c && !!c.cwd;
  $("cModel").disabled = !!c && !!a?.fixedModel;
  $("cModel").title = c && a?.fixedModel ? "Vibe keeps the model a conversation was started with" : "";
  $("cModelOwn").disabled = $("cModel").disabled;
  $("cSend").disabled = C.sending || (!!c && !c.messages) || C.files.some((f) => !f.id); $("cSend").hidden = !!C.job; $("cStop").hidden = !C.job;
  $("cText").placeholder = many() ? "Ask " + (chosen().map((x) => labelOf(x.agent)).join(", ") || "several AIs") : a ? "Message " + a.label : "";
  drawNow();
}
// An action that waits for a yes.
const askCard = (a) => '<div class="card ask"><b>' + esc(labelOf(C.agent)) + " wants to use " + esc(a.tool) + " (" + esc(a.server) + ")</b><pre>" + esc(a.args) + '</pre><div class="row">' +
  [["yes", "Allow"], ["chat", "Allow in this conversation"], ["no", "Refuse"]].map(([how, t]) => '<button data-act="cReply" data-id="' + esc(a.id) + '" data-how="' + how + '">' + t + "</button>").join("") + "</div></div>";
const toolsOn = () => ($("cUse").checked ? [...C.picked] : []);
async function drawTools(again) {
  const box = $("cToolList");
  box.hidden = !$("cUse").checked || many();
  if (box.hidden) return;
  if (!C.mine || again) { box.innerHTML = '<div class="mute"><span class="dots">Looking at what your CLIs have</span></div>'; try { C.mine = await api("chat/tools", again ? { again: 1 } : {}); } catch (e) { box.innerHTML = '<div class="failed">' + esc(e.message) + "</div>"; return; } }
  const { servers, skills } = C.mine, on = servers.filter((s) => !s.off), off = servers.filter((s) => s.off);
  for (const id of C.picked) if (id !== "skills" && !on.some((s) => s.id === id)) C.picked.delete(id);
  const line = (id, name, note) => '<label><input type="checkbox" data-tool="' + esc(id) + '"' + (C.picked.has(id) ? " checked" : "") + "><span>" + esc(name) + ' <span class="mute">' + esc(note) + "</span></span></label>";
  box.innerHTML = '<div class="mute">Tick what this AI may use. They act outside the folder: the page asks you before an action that is not known to only read.</div>' +
    (Object.keys(C.mine.sets).length ? '<div class="files">' + Object.keys(C.mine.sets).map((n) => '<span class="tag"><button class="link" data-act="cSetUse" data-id="' + esc(n) + '">' + esc(n) + '</button><button data-act="cSetNo" data-id="' + esc(n) + '" aria-label="Forget ' + esc(n) + '" title="Forget this choice">&times;</button></span>').join("") + "</div>" : "") +
    line("skills", "Skills", skills + " found") + on.map((s) => line(s.id, s.name.replace(/^claude\.ai /, ""), s.claude && C.agent !== "claude" ? "through Claude, which it also uses" : "from " + s.from)).join("") +
    (off.length ? "<details><summary>" + off.length + " not ready</summary>" + off.map((s) => '<div class="mute">' + esc(s.name) + ": " + esc(s.off) + "</div>").join("") + "</details>" : "") + '<details><summary>Keep this choice for another time</summary><div class="row"><input id="cSetName" maxlength="40" placeholder="Mail and calendar" aria-label="Name of this choice"><button data-act="cSetKeep">Keep</button></div></details><button data-act="cToolsAgain">Look again</button>';
}
// What a message would be sent with, in view when the panel is not.
function drawNow() { const a = agentOf(C.agent); $("cNow").textContent = many() ? ["read only", ...($("cWeb").checked ? ["web search"] : [])].join(" \u00b7 ") : a ? [value("cModel") || a.model || "default", $("cEffort").value, $("cRights").value === "write" ? "can edit files" : "read only", ...($("cWeb").checked ? ["web search"] : []), ...(toolsOn().length ? [toolsOn().length + (toolsOn().length > 1 ? " tools" : " tool")] : [])].filter(Boolean).join(" \u00b7 ") : ""; }
const grow = () => { const t = $("cText"); t.style.height = "auto"; t.style.height = t.scrollHeight + "px"; };
const narrow = () => matchMedia("(max-width:760px)").matches;
function side(show) { $("chat").classList.toggle("wide", !show); $("cShow").hidden = show; if (!narrow()) try { localStorage.setItem("brighella-side", show ? "1" : "0"); } catch { /* private window */ } }
function drawForm() {
  const f = C.form;
  $("cForm").hidden = !f; $("cView").hidden = !!f;
  if (!f) return;
  const from = esc(labelOf(C.agent));
  $("cForm").innerHTML = '<div class="card"><h2>Send this conversation to another AI</h2><div class="mute">It starts a new conversation there. This one does not change.</div>' +
    '<div class="row"><label>AI<select id="gTo">' + C.agents.map((x) => '<option value="' + esc(x.id) + '">' + esc(x.label) + (x.id === C.agent ? " (a copy)" : "") + "</option>").join("") + '</select></label><label>Model<select id="gModel"></select><input id="gModelOwn" placeholder="Name of the model" hidden></label><label>Effort<select id="gEffort"></select></label></div>' +
    '<label>What is sent<select id="gWhat"><option value="all">The whole conversation</option><option value="sum">A summary, written by ' + from + '</option><option value="by"></option></select></label><div class="mute" id="gWhy"></div><div id="gSumBox" hidden><label>The summary: read it, change it if you want<textarea id="gSum" rows="12"></textarea></label></div>' +
    '<label>What you ask it (optional)<textarea id="gText" rows="2" placeholder="Go on with what is left."></textarea></label><div id="gPlan"></div><div class="row"><button class="main" data-act="cPlan" id="gGo">See what is sent</button><button data-act="cGiveNo">Cancel</button></div></div>';
  $("gTo").value = f.to; $("gText").value = f.text || "";
  if (f.files?.length) $("gPlan").insertAdjacentHTML("beforebegin", fileTags(f.files));
  giveTo(); $("gWhat").value = f.what || "all"; giveWhat();
}
function giveWhat() {
  const f = C.form, what = $("gWhat").value, to = labelOf($("gTo").value);
  $("gWhy").textContent = what === "sum" ? "Shorter, so it leaves more room to the other AI. It takes one more call to " + labelOf(C.agent) + ", and details can be lost."
    : what === "by" ? to + " reads the whole conversation once, in one more call, and sums it up. It then goes on from the summary. For when " + labelOf(C.agent) + " has no quota left." : "Every message, without what the tools returned.";
  $("gSumBox").hidden = what === "all" || !f.summary;
  unplan();
}
const unsummed = () => $("gWhat").value !== "all" && !C.form.summary;
// What was agreed to is what is sent: a change needs another look.
function unplan() { const f = C.form, sum = $("gWhat").value === "sum" && unsummed(); f.plan = null; f.look = (f.look || 0) + 1; $("gPlan").textContent = ""; $("gGo").dataset.act = sum ? "cSum" : "cPlan"; $("gGo").textContent = sum ? "Write the summary" : "See what is sent"; $("gGo").disabled = false; }
function giveTo() {
  const a = agentOf($("gTo").value), by = $("gWhat").options[2];
  fill("gModel", a.models, "", "Default" + (a.model ? " (" + a.model + ")" : "")); $("gEffort").innerHTML = efforts(a);
  by.textContent = "A summary, written by " + a.label; by.disabled = by.hidden = a.id === C.agent;
  if (by.disabled && $("gWhat").value === "by") $("gWhat").value = "all";
  giveWhat();
}
const efforts = (a, now) => a.efforts.map((e) => "<option" + (e === (a.efforts.includes(now) ? now : a.effort) ? " selected" : "") + ">" + esc(e) + "</option>").join("");
function choose(c) { // model, effort and rights for this conversation
  const a = agentOf(C.agent);
  if (many()) { $("cWeb").checked = false; $("cWeb").disabled = !C.agents.some((x) => x.web); drawChoices(); }
  if (!a) return;
  fill("cModel", a.models, c?.model || "", "Default" + (a.model ? " (" + a.model + ")" : "")); $("cEffort").innerHTML = efforts(a, c?.effort);
  $("cRights").value = "read"; $("cRights").options[1].disabled = !a.write;
  $("cWeb").checked = false; $("cWeb").disabled = !a.web;
  $("cUse").checked = false; C.picked.clear(); drawTools();
}

// Which AIs get the question, each with its model.
function drawChoices() {
  if (!C.many.size) for (const a of C.agents.slice(0, 3)) C.many.set(a.id, "");
  $("cMany").innerHTML = '<div class="mute">Who gets the question</div>' + C.agents.map((a) => '<label><input type="checkbox" data-many="' + esc(a.id) + '"' + (C.many.has(a.id) ? " checked" : "") + "><span>" + esc(a.label) + '</span><select data-model="' + esc(a.id) + '" aria-label="Model of ' + esc(a.label) + '"><option value="">Default' + (a.model ? " (" + esc(a.model) + ")" : "") + "</option>" + a.models.map((m) => "<option" + (C.many.get(a.id) === m ? " selected" : "") + ">" + esc(m) + "</option>").join("") + "</select></label>").join("");
}
const chosen = () => C.agents.filter((a) => C.many.has(a.id)).map((a) => ({ agent: a.id, model: C.many.get(a.id) }));

async function readChat(first, keep) { // keep: the settings of its first message stay
  const c = C.chat;
  if (!c) return;
  if (many()) { const got = await api("chat/several", { id: c.id }); if (C.chat !== c) return; Object.assign(c, got); drawBar(); return drawChat(); }
  const got = await api("chat/read", { agent: C.agent, chat: c.id, have: first ? "" : c.version, open: c.open ? 1 : "" });
  if (C.chat !== c) return;
  if (got.busy && !C.job) C.job = { id: got.busy };
  if (got.same) { if ("open" in got && got.open !== c.open) { c.open = got.open; drawBar(); } return; }
  const start = got.messages[0]?.k, joined = c.messages?.some((m) => m.k === start), old = joined ? c.messages.filter((m) => m.k < start) : [];
  Object.assign(c, got, { messages: [...old, ...got.messages], more: old.length ? c.more : got.more });
  if (first && !keep) choose(c);
  drawBar(); drawChat();
  if (first) toEnd();
}
// What is being written stays with its conversation. A new one has no AI yet: its text follows the user.
const drafts = new Map(), attached = new Map(), draftOf = () => (C.chat ? C.agentOfChat + " " + C.chat.id : "new");
// Messages that did not get in, by conversation, until they are taken back. And the answers still awaited
// in the conversations the user has left.
const unsent = new Map(), away = [];
function notSent(key, sent) { unsent.set(key, [...(unsent.get(key) || []), sent]); if (key === draftOf()) showUnsent(); }
function showUnsent() {
  $("cMsg").querySelector(".unsent")?.remove();
  const n = unsent.get(draftOf())?.length;
  if (n) $("cMsg").insertAdjacentHTML("beforeend", '<div class="row unsent"><button data-act="cUnsent">Take back the message that was not sent' + (n > 1 ? " (" + n + ")" : "") + "</button></div>");
}
async function gotLost(sent, got, agent, chat) { // did the conversation stay as it was?
  if (!sent || sent.passed || got.status === "done") return false;
  if (got.quota || !chat) return true;
  return (await api("chat/read", { agent, chat, have: "", open: "" })).last === sent.seen;
}
async function followAway() {
  for (const a of [...away]) try {
    const got = await api("chat/job", { id: a.job.id });
    if (got.status === "running" || !away.includes(a)) continue;
    const chat = a.chat || got.chat, lost = await gotLost(a.sent, got, a.agent, chat);
    if (!away.includes(a)) continue;
    away.splice(away.indexOf(a), 1);
    if (lost) notSent(chat ? a.agent + " " + chat : "new", a.sent);
  } catch { // its trace is gone: after a while, the message is given back rather than forgotten
    a.missed = (a.missed || 0) + 1;
    if (a.missed < 20 || !away.includes(a)) continue;
    away.splice(away.indexOf(a), 1);
    notSent(a.chat ? a.agent + " " + a.chat : "new", a.sent);
  }
}
async function openChat(id) {
  C.view++;
  drafts.set(draftOf(), $("cText").value);
  attached.set(draftOf(), C.files);
  if (C.job && C.pending) away.push({ job: C.job, sent: C.pending, agent: C.agentOfChat, chat: C.chat?.id });
  C.agentOfChat = C.agent;
  const back = id && away.find((a) => a.agent === C.agent && a.chat === id);
  if (back) away.splice(away.indexOf(back), 1);
  Object.assign(C, { chat: id ? { id } : null, job: back?.job || null, pending: back?.sent || null, after: "", form: null, sure: false, mark: null, stuck: null });
  C.files = attached.get(draftOf()) || []; attached.delete(draftOf()); drawFiles();
  $("cText").value = drafts.get(draftOf()) || ""; grow();
  cSay(""); drawForm(); drawList(); drawBar(); drawChat(); if (narrow()) side(false);
  if (id) await readChat(true); else choose(null);
  drawBar();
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
  const view = C.view, agent = C.agentOfChat, chat = C.chat?.id, key = draftOf();
  if (C.chat) await readChat(!C.chat.messages, true).catch((e) => { if (C.view === view) cSay(esc(e.message), "failed"); });
  if (C.view !== view) { // the user is in another conversation by now
    if (await gotLost(sent, got, agent, chat).catch(() => true)) notSent(key, sent);
    return loadList();
  }
  if (got.status !== "done") {
    cSay(esc(got.status === "cancelled" ? "Stopped." : got.error.split("\n\n---\n")[0].slice(0, 1500) || "It ended without an answer (" + got.status + ")."), got.status === "cancelled" ? "" : "failed");
    // Nothing got in the conversation: the message goes back in the box.
    const lost = sent && !sent.passed && (got.quota || !C.chat || C.chat.last === sent.seen), back = lost && !$("cText").value && !C.files.length;
    if (back) { $("cText").value = sent.text; C.files = sent.files || []; drawFiles(); grow(); }
    if (got.quota) {
      C.stuck = { fresh: !sent || sent.seen === undefined, passed: !!sent?.passed };
      cSay("<b>" + esc(labelOf(C.agent)) + " has no quota left" + (got.quota.back ? ", back in " + dur(got.quota.back - Date.now()) : "") + ".</b>" + (got.quota.others.length ? ' <div class="row"><span>Go on with</span>' + got.quota.others.map((id) => '<button data-act="cRelay" data-id="' + esc(id) + '">' + esc(labelOf(id)) + "</button>").join("") + "</div>" : "") + '<details><summary>What it said</summary><div>' + esc(got.error.split("\n\n---\n")[0].slice(0, 1500)) + "</div></details>");
    }
    // Something else is being written: what was not sent stays one click away.
    if (lost && !back) notSent(key, sent);
  }
  drawBar(); drawChat(); loadList();
}
// ---------- files ----------
function drawFiles() { $("cFiles").innerHTML = C.files.map((f, i) => '<span class="tag">' + (f.id ? esc(f.name) : '<span class="dots">' + esc(f.name) + "</span>") + '<button data-act="cFileNo" data-id="' + i + '" aria-label="Remove ' + esc(f.name) + '">&times;</button></span>').join(""); $("cSend").disabled = C.sending || (!!C.chat && !C.chat.messages) || C.files.some((f) => !f.id); }
let adding = Promise.resolve();
async function addFiles(list) {
  if ($("cPen").hidden) return;
  const to = C.files;
  cSay([...list].length > 10 - to.length ? "At most 10 files in a message." : "");
  // One after the other: ten large files at once would fill the memory.
  const all = [...list].slice(0, 10 - to.length).map((file) => ({ file, f: { name: file.name || "picture.png" } }));
  to.push(...all.map((x) => x.f)); drawFiles();
  await (adding = adding.then(async () => { for (const { file, f } of all) {
    if (!to.includes(f)) continue;
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error(f.name + " is larger than 100 MB.");
      const r = await fetch("/api/chat/attach?name=" + encodeURIComponent(f.name), { method: "POST", headers: { "x-brighella-token": T }, body: file }), b = await r.json();
      if (!r.ok) throw new Error(b.error);
      if (b.kind === "image" && to.filter((x) => x.kind === "image").length >= 5) throw new Error("At most 5 pictures in a message.");
      Object.assign(f, b);
      if (b.kind === "other" && C.files === to) cSay("No text to take out of " + to.filter((x) => x.kind === "other").map((x) => esc(x.name)).join(", ") + ": the AI is told where that is, and may not be able to open it. Codex can run commands on it.");
    } catch (e) { if (to.includes(f)) to.splice(to.indexOf(f), 1); if (C.files === to) cSay(esc(e.message), "failed"); }
    if (C.files === to) drawFiles();
  } }));
}
async function askThem() {
  const text = $("cText").value, files = C.files, to = chosen(), view = C.view;
  if (!text.trim() || C.sending || files.some((f) => !f.id)) return;
  if (to.length < 2) { side(true); return cSay("Tick at least two AIs in the panel.", "failed"); }
  C.sending = true; cSay(""); drawBar();
  try {
    const { id } = await post("several", { to, text, files: files.map((f) => f.id), cwd: value("cDir"), web: $("cWeb").checked });
    if (C.view !== view) return;
    $("cText").value = ""; grow(); C.files = [];
    await openChat(id); loadList();
  } catch (e) { if (C.view === view) cSay(esc(e.message), "failed"); } finally { C.sending = false; drawBar(); }
}
const message = () => ({ agent: C.agent, chat: C.chat?.id, text: $("cText").value, model: C.chat && agentOf(C.agent).fixedModel ? "" : value("cModel"), files: C.files.map((f) => f.id || null), effort: $("cEffort").value, cwd: value("cDir"), write: $("cRights").value === "write", web: $("cWeb").checked, tools: toolsOn() });
async function sendIt(sure) {
  if (many()) return C.chat ? undefined : askThem();
  if (C.files.some((f) => !f.id)) return;
  const files = C.files;
  const text = $("cText").value, c = C.chat;
  if (!text.trim() || C.job || C.sending) return;
  const view = C.view, draft = draftOf(), agent = C.agent, seen = c?.last;
  if (sure) C.sure = true; // for as long as this conversation is shown
  C.sending = true; cSay(""); drawBar();
  try {
    const { job } = await post("send", { ...message(), seen, sure: sure || C.sure });
    if (C.view !== view) { away.push({ job: { id: job, started: Date.now() }, sent: { text, files, seen }, agent, chat: c?.id }); if (drafts.get(draft) === text) drafts.delete(draft); if (attached.get(draft) === files) attached.delete(draft); return; }
    if ($("cText").value === text) { $("cText").value = ""; grow(); } // not what was typed meanwhile
    Object.assign(C, { job: { id: job, started: Date.now() }, pending: { text, files, seen }, after: "", stuck: null });
    if (C.files === files) { C.files = []; drawFiles(); }
    drawBar(); drawChat(); toEnd();
  } catch (e) {
    if (C.view !== view) return;
    if (e.code === "changed") await readChat();
    if (e.code === "open") { c.open = true; drawBar(); }
    cSay(esc(e.message) + (e.code === "open" ? '<div class="row"><button data-act="cGive" data-id="' + esc(C.agent) + '">Continue in a copy...</button></div>' : e.code === "risk" ? '<div class="row"><button data-act="cAccept">I accept, for this conversation: send</button><button data-act="cGive">Continue in a copy...</button></div>' : e.code === "unsure" ? '<div class="row"><button data-act="cSure">It is not open elsewhere: send</button></div>' : ""), "failed");
  } finally { C.sending = false; drawBar(); }
}

Object.assign(act, {
  tabWatch: () => { location.hash = ""; }, tabChat: () => { location.hash = "talk"; },
  cAllow: async () => { await post("allow", {}); await startChat(); },
  cOpen: (id) => openChat(id),
  cUnsent: () => {
    const l = unsent.get(draftOf()), u = l?.[0];
    if (!u) return;
    if (C.files.some((f) => !f.id)) return cSay("A file is still being added. Take the message back after that.");
    const files = [...(u.files || []), ...C.files];
    if (files.length > 10 || files.filter((f) => f.kind === "image").length > 5) { cSay("With its files and those you have added, there would be too many (at most 10, 5 of them pictures). Send this message or remove files, then take the other one back.", "failed"); return; }
    if (l.length > 1) unsent.set(draftOf(), l.slice(1)); else unsent.delete(draftOf());
    $("cText").value = [u.text, $("cText").value].filter(Boolean).join("\n\n"); C.files = files; drawFiles(); grow(); cSay("");
  },
  cAdd: () => $("cPick").click(),
  cFileNo: (i) => { C.files.splice(Number(i), 1); drawFiles(); },
  cStopAll: async () => { await post("several/stop", { id: C.chat.id }); await readChat(); },
  cChoose: async (agent, b) => { const id = b.dataset.chat; C.agent = $("cAgent").value = agent; C.list = null; await openChat(id); await loadList(); },
  // The words that could not be answered go on with another AI: with the conversation when there is one.
  cRelay: async (to) => {
    const text = $("cText").value, files = C.files;
    if (!C.stuck.fresh) { C.form = { to, what: "by", text, files }; cSay(""); drawForm(); return drawBar(); }
    if (C.stuck.passed) return cSay("Open the first conversation again, and send it to " + esc(labelOf(to)) + ".");
    $("cText").value = ""; C.files = [];
    C.agent = $("cAgent").value = to; C.list = null;
    await openChat(null);
    $("cText").value = text; C.files = files; drawFiles(); grow(); $("cText").focus(); await loadList();
  },
  cDeep: async () => {
    const f = C.found = { q: $("cFind").value.trim(), busy: true };
    drawList();
    try { const got = await api("chat/search", { q: f.q }); Object.assign(f, got, { busy: false }); } catch (e) { if (C.found === f) C.found = null; throw e; } finally { drawList(); }
  },
  cFoundNo: () => { C.found = null; drawList(); return loadList(); },
  cHit: async (i) => {
    const h = C.found.hits[Number(i)];
    if (C.agent !== h.agent) { C.agent = $("cAgent").value = h.agent; C.list = null; }
    const opened = openChat(h.id), view = C.view;
    await opened;
    if (C.view !== view) return; // the user has opened another one meanwhile
    const c = C.chat;
    for (let n = 0; n < 20 && C.chat === c && c.more != null && !c.messages.some((m) => m.k === h.k); n++) await act.cEarlier();
    if (C.chat !== c) return;
    C.mark = h.k; drawChat(true);
    $("cView").querySelector(".hit")?.scrollIntoView({ block: "center" });
    if (!c.messages.some((m) => m.k === h.k)) cSay("It is further up in this conversation: <b>" + esc(h.text) + "</b>");
  },
  cSetUse: (n) => { const ids = C.mine.sets[n], there = ids.filter((id) => id === "skills" || C.mine.servers.some((s) => s.id === id && !s.off)); C.picked = new Set(there); drawTools(); drawNow(); cSay(there.length < ids.length ? esc(ids.length - there.length) + " of this choice " + (ids.length - there.length > 1 ? "are" : "is") + " not ready now." : ""); },
  cSetKeep: async () => { C.mine.sets = (await post("toolset", { name: $("cSetName").value, tools: [...C.picked] })).sets; drawTools(); },
  cSetNo: async (n) => { C.mine.sets = (await post("toolset", { name: n, ids: null })).sets; drawTools(); },
  cNew: () => openChat(null).then(() => $("cText").focus()),
  cSide: () => side($("chat").classList.contains("wide")),
  cReply: async (id, b) => { const j = C.job; await post("reply", { job: j.id, ask: id, how: b.dataset.how }); j.asks = (j.asks || []).filter((a) => a.id !== id); drawChat(); },
  cToolsAgain: () => drawTools(true),
  cSet: () => { side(true); $("cModel").focus(); },
  cAccept: async () => {
    const view = C.view, was = JSON.stringify(message());
    await post("accept", { agent: C.agent, chat: C.chat.id });
    if (C.view !== view) return;
    if (JSON.stringify(message()) === was) await sendIt(false); // what was there at the click, and nothing else
    else cSay("Accepted. Your message has changed since: press Send.");
  },
  cAll: () => { C.all = !C.all; return loadList(); },
  cMore: () => { C.n += 100; return loadList(); },
  cEarlier: async () => { const c = C.chat, got = await api("chat/read", { agent: C.agent, chat: c.id, before: c.more }); if (C.chat !== c) return; c.messages = [...got.messages, ...c.messages]; c.more = got.more; drawChat(true); },
  cStop: () => api("cancel", { id: C.job.id }, "POST"),
  cSend: () => sendIt(false), cSure: () => sendIt(true),
  cCopy: async (_, b) => { await navigator.clipboard.writeText(C.chat.resume); cSay("Copied" + (C.chat.shell ? " (for " + esc(C.chat.shell) + ")" : "") + ": <code>" + esc(C.chat.resume) + "</code>"); },
  cGive: (to) => { C.form = { to: to || C.agents.find((x) => x.id !== C.agent)?.id || C.agent }; cSay(""); drawForm(); drawBar(); },
  cGiveNo: () => { C.form = null; drawForm(); drawBar(); },
  cSum: async () => {
    const f = C.form, c = C.chat, by = $("gWhat").value === "by" ? $("gTo").value : "", look = f.look, stop = () => C.form !== f || f.look !== look;
    $("gGo").disabled = true; $("gPlan").innerHTML = '<div class="mute"><span class="dots">' + esc(labelOf(by || C.agent)) + " writes the summary</span></div>";
    try {
      const { job, left, unread } = await post("summarize", { agent: C.agent, chat: c.id, by });
      let got;
      do { await new Promise((r) => setTimeout(r, 1200)); if (stop()) { api("cancel", { id: job }, "POST").catch(() => {}); return; } got = await api("chat/job", { id: job }); } while (got.status === "running");
      if (got.status !== "done") throw new Error("No summary: " + (got.error || got.status).split("\n\n---\n")[0].slice(0, 600));
      const { text } = await api("chat/summary", { id: job });
      if (stop()) return; // it was asked for something else
      f.summary = text;
      $("gSum").value = f.summary; giveWhat();
      if (left || unread) $("gPlan").innerHTML = '<div class="waiting">' + esc(left + unread) + " entries were too long to be read for this summary.</div>";
    } catch (e) { if (!stop()) unplan(); throw e; }
  },
  cPlan: async () => {
    const f = C.form, first = unsummed(), sum = $("gWhat").value !== "all" && !first, of = { agent: C.agent, chat: C.chat.id, to: $("gTo").value, text: $("gText").value.trim(), summary: sum ? $("gSum").value : "", files: (f.files || []).map((x) => x.id) }, n = (f.look = (f.look || 0) + 1);
    const p = await post("plan", of);
    if (C.form !== f || f.look !== n) return; // changed since: what is shown must be what is sent
    f.plan = { ...p, of };
    $("gPlan").innerHTML = '<div class="row"><span><b>' + (sum ? "The summary" : esc(p.messages) + (p.messages > 1 ? " messages" : " message")) + "</b>, " + p.characters.toLocaleString() + " characters (about " + p.tokens.toLocaleString() + " tokens), " + (sum ? "goes" : p.messages > 1 ? "go" : "goes") + " to <b>" + esc(p.provider) + "</b> through " + esc(p.to) + (first ? ", to be summed up. You read the summary before it goes on." : ". It can read, not edit.") + "</span></div>" +
      (p.left ? '<div class="waiting">' + esc(p.left) + " messages in the middle are left out: the conversation is too long.</div>" : "") + (p.cut ? '<div class="waiting">The last message is cut: it is too long.</div>' : "") + (p.unread ? '<div class="waiting">' + esc(p.unread) + " entries are too large to be read (a picture, most often). If they hold messages, these are not passed on.</div>" : "") + (p.secret ? '<div class="failed">It seems to contain a key or a token. Look at it before you send it.</div>' : "") +
      (p.cwd || first ? "" : '<div class="waiting">The folder of this conversation is unknown or gone.</div><label>Folder<select id="gDir"></select><input id="gDirOwn" placeholder="/path/of/the/project" hidden></label>');
    if ($("gDir")) fill("gDir", C.folders);
    $("gGo").dataset.act = first ? "cSum" : "cGo"; $("gGo").textContent = first ? "Have " + p.to + " sum it up" : "Send to " + p.provider;
  },
  cGo: async () => {
    const f = C.form;
    if (!f?.plan || f.sent) return;
    const { to, text } = f.plan.of;
    f.sent = true; $("gGo").disabled = true;
    const { job } = await post("transfer", { ...f.plan.of, last: f.plan.last, model: value("gModel"), effort: $("gEffort").value, cwd: $("gDir") ? value("gDir") : undefined }).catch((e) => { f.sent = false; if (C.form === f) $("gGo").disabled = false; throw e; });
    if (C.form !== f) return;
    const from = C.chat.title;
    $("cAgent").value = C.agent = to; C.list = null;
    await openChat(null);
    Object.assign(C, { job: { id: job, started: Date.now() }, pending: { text: "[The conversation \"" + from + "\" was passed on]" + (text ? "\n\n" + text : ""), files: f.files, passed: true } });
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
  C.folders = got.folders;
  fill("cDir", got.folders, got.folders[0] || "", "Your home folder");
  $("cAgent").innerHTML = C.agents.map((x) => '<option value="' + esc(x.id) + '">' + esc(x.label) + "</option>").join("") + (C.agents.length > 1 ? '<option value="' + SEVERAL + '">Several AIs</option>' : "");
  C.agent = agentOf(C.agent)?.id || C.agents[0]?.id || null;
  if (!C.agent) { $("cList").textContent = "No agent is installed."; return; }
  $("cAgent").value = C.agent;
  if (!C.chat && !C.job) await openChat(null);
  await loadList();
}
const chatShown = () => location.hash === "#talk";
function showTab() {
  $("chat").hidden = !chatShown(); document.body.classList.toggle("talk", chatShown()); $("watch").hidden = chatShown(); $("viewBtn").hidden = chatShown();
  $("tabWatch").setAttribute("aria-pressed", !chatShown()); $("tabChat").setAttribute("aria-pressed", chatShown());
  if (chatShown() && !C.agents.length) startChat().catch((e) => { $("cAsk").hidden = false; $("cAsk").textContent = e.message; });
}
addEventListener("hashchange", showTab);
$("cAgent").addEventListener("change", () => { C.agent = $("cAgent").value; C.list = null; C.found = null; C.n = 60; openChat(null).then(() => { if (narrow()) side(true); return loadList(); }); });
let typing = 0;
$("cFind").addEventListener("keydown", (e) => { if (e.key === "Enter" && !$("cDeep").hidden && !$("cDeep").disabled) $("cDeep").click(); });
$("cFind").addEventListener("input", () => { C.found = null; drawList(); clearTimeout(typing); typing = setTimeout(loadList, 250); });
$("cForm").addEventListener("change", (e) => { if (e.target.id === "gTo") giveTo(); });
$("cForm").addEventListener("change", (e) => { if (e.target.id === "gWhat") giveWhat(); });
$("cSet").addEventListener("change", (e) => { const d = e.target.dataset, id = d.many || d.model; if (!id) return; if (d.model) { if (C.many.has(id)) C.many.set(id, e.target.value); } else if (e.target.checked) C.many.set(id, $("cMany").querySelector('[data-model="' + id + '"]').value); else C.many.delete(id); drawBar(); });
$("cPick").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
$("cText").addEventListener("paste", (e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); } });
const over = (on) => $("cPen").classList.toggle("over", on);
$("cMain").addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); over(true); } });
$("cMain").addEventListener("dragleave", (e) => { if (!$("cMain").contains(e.relatedTarget)) over(false); });
$("cMain").addEventListener("drop", (e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); over(false); addFiles(e.dataTransfer.files); });
$("cForm").addEventListener("input", (e) => { if (["gText", "gSum"].includes(e.target.id) && (C.form?.plan || C.form?.look)) unplan(); });
$("cSet").addEventListener("input", (e) => { const id = e.target.dataset.tool; if (id) { if (e.target.checked) C.picked.add(id); else C.picked.delete(id); } if (e.target.id === "cUse") drawTools(); drawNow(); });
$("cText").addEventListener("input", grow);
$("cText").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendIt(false); } });
{ let show = true; try { show = localStorage.getItem("brighella-side") !== "0"; } catch { /* private window */ } side(narrow() || show); }
let ticks = 0, ticking = false;
setInterval(async () => {
  if (!chatShown() || document.hidden || !C.agents.length || ticking) return;
  ticking = true;
  try { if (C.chat?.messages || going()) await readChat(); if (C.job) await followJob(); if (away.length) await followAway(); if (++ticks % 8 === 0) await loadList(); } catch { /* said by the other refresh, or tried again */ } finally { ticking = false; }
}, 1500);
showTab();
