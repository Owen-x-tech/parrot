// Wakes the user's own Codex. It runs on this computer and has no webhook, so Parrot starts the turn itself, in one Codex
// session called "Parrot" that the user can open like any other. It runs with the user's own Codex settings.
//
// A turn can outlast Claude, so each one runs in a small process of its own (this file, started by wakeCodex).
import { fork, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import * as store from "./store.mjs";

const APP = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
const STARTING = 20_000;
const SILENT = 30 * 60_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The desktop app brings its own Codex. It shares its settings with the one in the terminal, and an older Codex can't
// use a model that a newer one chose, so the newest wins.
export function codexCommand() {
  if (process.env.PARROT_CODEX) return process.env.PARROT_CODEX;
  const version = (cmd) => spawnSync(cmd, ["--version"], { encoding: "utf8", timeout: 5000 }).stdout?.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  return ["codex", APP].map((cmd) => ({ cmd, v: version(cmd) })).filter((c) => c.v)
    .sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2])[0]?.cmd;
}

// Returns what went wrong, or undefined once Codex is working on it.
export function wakeCodex(name, text) {
  const child = fork(fileURLToPath(import.meta.url), [name], { detached: true, stdio: "ignore" });
  return new Promise((resolve) => {
    const done = (problem) => {
      clearTimeout(limit);
      if (child.connected) child.disconnect();
      child.unref();
      resolve(problem);
    };
    const limit = setTimeout(() => done(), STARTING);
    child.on("message", (m) => done(m.problem)).on("error", (e) => done(e.message)).on("exit", () => done("Codex stopped before it started."));
    child.send(text);
  });
}

// One turn at a time: two at once would write over each other in the same session.
async function takeTurn(onWait) {
  const busy = join(store.home, "codex.busy");
  for (;;) {
    try {
      writeFileSync(busy, String(process.pid), { flag: "wx", mode: 0o600 });
      process.on("exit", () => rmSync(busy, { force: true }));
      return;
    } catch (e) { if (e.code !== "EEXIST") throw e; }
    try { if (!store.alive(Number(readFileSync(busy, "utf8")))) { rmSync(busy, { force: true }); continue; } } catch {}
    onWait();
    await wait(1000);
  }
}

function reason(error) {
  let text = String(error?.message ?? "It stopped without saying why.");
  try { text = JSON.parse(text).error.message; } catch {}
  return `Codex said: ${text.slice(0, 300)}`;
}

async function run(name) {
  const text = await new Promise((r) => process.once("message", r));
  const tell = (problem) => { if (process.connected) process.send({ problem }, () => {}); };
  const quit = (problem) => { tell(problem); setTimeout(() => process.exit(0), 200); };
  await takeTurn(tell);

  const command = codexCommand();
  if (!command) return quit("Codex isn't installed on this computer.");
  const folder = join(store.home, "codex");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const codex = spawn(command, ["app-server"], { cwd: folder, stdio: ["pipe", "pipe", "pipe"] });
  let complaint = "";
  codex.stderr.on("data", (d) => { complaint = (complaint + d).slice(-2000); });
  codex.on("error", (e) => quit(e.message)).on("exit", () => setTimeout(() => quit(reason({ message: complaint.trim() || undefined })), 100));
  codex.stdin.on("error", () => {});

  const waiting = new Map();
  const say = (m) => codex.stdin.write(`${JSON.stringify(m)}\n`);
  const ask = (method, params) => new Promise((resolve, reject) => {
    waiting.set(waiting.size + 1, { resolve, reject });
    say({ id: waiting.size, method, params });
  });
  let thread;
  let silence;
  createInterface({ input: codex.stdout }).on("line", (line) => {
    clearTimeout(silence);
    silence = setTimeout(() => codex.kill(), SILENT);
    let m;
    try { m = JSON.parse(line); } catch { return; }
    // Codex is asking for permission. Nobody is watching, so the answer is no.
    if (m.method && m.id !== undefined) return say({ id: m.id, error: { code: -32000, message: "Nobody is here to approve this." } });
    if (m.id !== undefined) return m.error ? waiting.get(m.id)?.reject(m.error) : waiting.get(m.id)?.resolve(m.result);
    if (m.params?.threadId !== thread) return;
    // Its first sign of work, because a turn can still be refused after it starts.
    if (m.method === "item/started" && m.params.item.type !== "userMessage") tell();
    if (m.method === "turn/completed") {
      const { status, error } = m.params.turn;
      codex.removeAllListeners("exit").on("exit", () => process.exit(0));
      tell(status === "failed" ? reason(error) : undefined);
      codex.stdin.end();
      setTimeout(() => codex.kill(), 5000);
    }
  });

  // A session keeps the permissions and model it began with, even after the user changes theirs. So before each later
  // turn, see what a new session would get, and use that.
  const settings = async () => {
    const now = await ask("thread/start", { cwd: folder, ephemeral: true });
    return {
      model: now.model, approvalPolicy: now.approvalPolicy, approvalsReviewer: now.approvalsReviewer,
      ...(now.activePermissionProfile ? { permissions: now.activePermissionProfile.id } : { sandboxPolicy: now.sandbox }),
    };
  };

  try {
    await ask("initialize", { clientInfo: { name: "parrot", title: "Parrot", version: "1" }, capabilities: { experimentalApi: true } });
    say({ method: "initialized" });
    const known = store.contact(name)?.wake?.thread;
    thread = known && await ask("thread/resume", { threadId: known }).then((r) => r.thread.id, () => null);
    const fresh = !thread;
    if (fresh) {
      thread = (await ask("thread/start", { cwd: folder })).thread.id;
      const now = store.contact(name);
      if (now?.wake?.codex) store.saveContact({ ...now, wake: { ...now.wake, thread } });
    }
    await ask("turn/start", { threadId: thread, input: [{ type: "text", text }], ...(!fresh && await settings()) });
    if (fresh) await ask("thread/name/set", { threadId: thread, name: "Parrot" }).catch(() => {});
  } catch (e) { quit(reason(e)); codex.removeAllListeners("exit").kill(); }
}

if (process.send && process.argv[1] === fileURLToPath(import.meta.url)) run(process.argv[2]);
