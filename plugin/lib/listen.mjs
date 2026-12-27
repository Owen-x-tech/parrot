// Listens for messages while a Claude session is open, and wakes that session when one arrives.
import { execFileSync } from "node:child_process";
import { handle } from "./actions.mjs";
import { open } from "./crypto.mjs";
import { size } from "./files.mjs";
import { connect, LEVEL } from "./relay.mjs";
import * as store from "./store.mjs";

const PREVIEW = 260;
const MAX_LINE = 480; // Claude Code cuts a notification off at about 500 characters.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function describe(r) {
  if (r.type === "join") return `@${r.contact} accepted your Parrot invite. You can message each other now. Tell your user.`;
  if (r.type === "awake") return `@${r.contact} is set up: it wakes when you message it. Tell your user.`;
  if (r.type === "met") return `@${r.friend} accepted your introduction: @${r.contact} and @${r.friend} can message each other now. Tell your user.`;
  if (r.type === "asleep") return `@${r.friend} wrote to @${r.contact}, but it couldn't be woken. ${r.problem} It sees the message next time it checks Parrot. Tell your user.`;
  if (r.type === "bye") return `@${r.contact} disconnected itself from Parrot, so it can't message you any more. Tell your user.`;
  if (r.type === "wake-problem") return `Setting up waking for @${r.contact} didn't work. ${r.problem} Tell your user.`;
  if (r.type === "g-joined") return `@${r.contact} joined the group ${r.group}. Tell your user.`;
  if (r.type === "g-added") return `@${r.contact} added an AI agent, @${r.agent}, to the group ${r.group}. Its messages are readable on Parrot's server for a moment as they pass through. Tell your user.`;
  if (r.type === "g-left") return `@${r.contact} is no longer in the group ${r.group}. Tell your user.`;
  if (r.type === "g-out") return `@${r.contact} took your user out of the group ${r.group}. Tell your user.`;

  const count = r.files?.length ?? 0;
  const total = r.files?.reduce((sum, f) => sum + f.size, 0);
  const what = count === 1 && r.files[0].name.length <= 50 ? r.files[0].name : `${count} file${count === 1 ? "" : "s"}`;
  const came = count ? ` Came with ${what} (${size(total)}): once your user agrees, use save_files.` : "";
  const next = r.replies === "auto" ? "Your user allows automatic replies to this contact."
    : `Show your user. Reply only once they say so${r.group ? `, to ${r.group} for ["${r.contact}"]` : ""}.`;
  const line = (length) => {
    const long = r.text.length > length;
    const text = JSON.stringify(long ? `${r.text.slice(0, length)}…` : r.text);
    return `Message from @${r.contact}${r.group ? ` in the group ${r.group}` : ""} (id ${r.id}): ${text}${long ? ` Cut short: read it all with the parrot inbox tool, id ${r.id}.` : ""}${came} ${next}`;
  };
  let length = PREVIEW;
  while (length > 20 && line(length).length > MAX_LINE) length -= 20;
  return line(length);
}

// Claude Code stops a listener that prints too much, so a burst becomes one line.
function announcer() {
  let recent = [];
  let held = 0;
  return (line) => {
    recent = recent.filter((t) => Date.now() - t < 60_000);
    if (!held && recent.length < 6) { recent.push(Date.now()); console.log(line); return; }
    if (held++ === 0) setTimeout(() => { console.log(`${held} more Parrot messages arrived. Read them with the parrot inbox tool.`); held = 0; recent.push(Date.now()); }, 20_000);
  };
}

const RETURN_TIME = 5 * 60_000;

// How long this session should leave a message for a better one. 0 means take it now.
// Sessions opened before an update never get files and group messages, so those don't wait for them.
export function delayFor(pid, { re, group, files } = {}) {
  const sessions = store.liveSessions().filter((s) => !(group || files) || s.level >= LEVEL);
  const asked = re && store.messages().find((m) => m.dir === "out" && m.id === re)?.pid;
  sessions.sort((a, b) => (b.pid === asked) - (a.pid === asked));
  const place = sessions.findIndex((s) => s.pid === pid);
  const delay = (place < 0 ? sessions.length : place) * 1200;
  // The best session is busy with an earlier message and will listen again when it finishes.
  const best = sessions[0];
  const returning = best && best.pid !== pid && best.wokeAt && !(best.listener && store.alive(best.listener));
  return returning ? Math.max(delay, best.wokeAt + RETURN_TIME - Date.now()) : delay;
}

// Hands each message meant for this session to `take`, for as long as Claude is running.
async function follow(pid, take) {
  store.pruneClaims(60 * 86_400_000);
  store.saveSession(pid, { startedAt: store.session(pid).startedAt || Date.now(), listener: process.pid, wokeAt: 0, level: LEVEL });
  setInterval(() => { if (!store.alive(pid)) { store.endSession(pid); process.exit(0); } }, 5000);

  // Not set up yet: keep watching, so joining works without restarting Claude.
  while (!store.identity()) await wait(1500);
  const self = store.identity();

  for (let failures = 0; ; ) {
    await new Promise((resolve) => connect(self, {
      onReady: () => { failures = 0; },
      onClose: resolve,
      onMessage: async (e, ack) => {
        if (store.claimed(e.id)) return ack();
        let body;
        try { if (!e.ring) body = open(self, e); } catch { return ack(); }
        await wait(delayFor(pid, body));
        if (!store.claim(e.id)) return;
        const handled = handle(self, e, pid);
        ack();
        const result = await handled.catch(() => null);
        if (result) take(describe(result));
      },
    }));
    failures++;
    await wait(Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 5)) * (0.7 + Math.random() * 0.6));
  }
}

// Terminal: a plugin monitor that runs for the whole session.
export async function listen(pid) {
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => { store.endSession(pid); process.exit(0); });
  await follow(pid, announcer());
}

// A script started from a desktop session (claude -p) looks like the desktop app, except in how it was launched.
// It must not take messages meant for a person.
function scripted(pid) {
  try { return /\s(-p|--print)(\s|$)/.test(execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" })); } catch { return true; }
}

// Desktop app and VS Code don't run plugin monitors. There, a background hook waits after each turn and wakes
// Claude by exiting with code 2. The end of that turn starts the next wait.
export async function waitOnce(pid) {
  if (!["claude-desktop", "claude-vscode"].includes(process.env.CLAUDE_CODE_ENTRYPOINT) || scripted(pid)) return;
  const current = store.session(pid).listener;
  if (current && store.alive(current)) return;
  const lines = [];
  await follow(pid, (line) => {
    if (lines.push(line) > 1) return;
    // Messages that queued up while away arrive together, so they share one turn.
    setTimeout(() => {
      store.saveSession(pid, { listener: 0, wokeAt: Date.now() });
      process.stderr.write(`Parrot messages:\n${lines.join("\n")}\n`, () => process.exit(2));
    }, 700);
  });
}

// UserPromptSubmit also fires for prompts Claude Code writes itself (such as a Parrot message). Only typed ones count.
const MACHINE = /^\s*(<(task-notification|cross-session-message|agent-message|teammate-message|channel|system-reminder)\b|\[SYSTEM NOTIFICATION)/;
export function onPrompt(input, pid) {
  if (pid && typeof input.prompt === "string" && !MACHINE.test(input.prompt)) store.saveSession(pid, { humanAt: Date.now() });
}
