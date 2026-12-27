// A real relay on this computer, and stand-ins for people's Claudes. Each test file gets its own.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const root = new URL("..", import.meta.url).pathname;
export const cli = join(root, "plugin/parrot.mjs");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (check, what, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await check(); if (v) return v; } assert.fail(`timed out: ${what}`); };

export function world(PORT) {
  const tmp = mkdtempSync(join(tmpdir(), "parrot-test-"));
  const RELAY = `http://127.0.0.1:${PORT}`;
  const kids = new Set();
  const run = (cmd, args, opts) => { const p = spawn(cmd, args, opts); kids.add(p); p.on("exit", () => kids.delete(p)); return p; };

  let relay;
  async function startRelay() {
    relay = run(join(root, "relay/node_modules/.bin/wrangler"), ["dev", "--port", String(PORT), "--inspector-port", String(PORT + 1000), "--persist-to", join(tmp, "relay"), "--show-interactive-dev-session=false"], { cwd: join(root, "relay"), stdio: "ignore", detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } });
    await until(() => fetch(`${RELAY}/v1/health`).then((r) => r.ok, () => false), "relay start", 30_000);
  }
  const stopRelay = async () => { try { process.kill(-relay.pid, "SIGKILL"); } catch {} await sleep(300); };

  const env = (who, pid) => { const e = { ...process.env, PARROT_HOME: join(tmp, who), PARROT_RELAY: RELAY, PARROT_CODEX: join(tmp, "codex") }; delete e.CLAUDE_PID; if (pid) e.CLAUDE_PID = String(pid); return e; };
  const parrot = (who, args, pid, input) => {
    try { const out = execFileSync("node", [cli, ...args], { env: env(who, pid), encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] }); return out.startsWith("{") ? JSON.parse(out) : out; } catch (e) { return { error: e.stderr.trim() }; }
  };
  // A stand-in for an open Claude session: a process id, its listener, and the lines that would wake it.
  function claude(who) {
    const proc = run("sleep", ["600"], { stdio: "ignore" });
    const lines = [];
    const listener = run("node", [cli, "listen"], { env: env(who, proc.pid) });
    listener.stdout.on("data", (d) => lines.push(...d.toString().split("\n").filter(Boolean)));
    listener.stderr.on("data", (d) => lines.push(`STDERR ${d}`));
    return { pid: proc.pid, lines, listener, types: (prompt) => parrot(who, ["hook"], proc.pid, JSON.stringify({ prompt })), got: (text, ms) => until(() => lines.find((l) => l.includes(text)), `${who} to hear "${text}"`, ms), close: () => { proc.kill("SIGKILL"); listener.kill(); } };
  }
  const listening = (who, n) => until(() => parrot(who, ["status"]).listening_sessions === n, `${who} sessions = ${n}`);
  // A webhook like the one a Grok Bot routine has. `rings` is what woke it.
  // It runs on its own, because `parrot()` holds up everything in this process until it's done.
  async function webhook() {
    const lines = [];
    const server = run("node", ["-e", `const s = require("node:http").createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)).on("end", () => { console.log(b); res.end("{}"); }); }).listen(0, "127.0.0.1", () => console.log(s.address().port))`]);
    server.stdout.on("data", (d) => lines.push(...d.toString().split("\n").filter(Boolean).map((l) => JSON.parse(l))));
    await until(() => lines.length, "webhook to start");
    const port = lines.shift();
    return { rings: lines, address: `http://127.0.0.1:${port}/`, close: () => server.kill() };
  }
  const cleanUp = async () => { for (const k of kids) k.kill("SIGKILL"); await stopRelay(); rmSync(tmp, { recursive: true, force: true }); };
  return { tmp, RELAY, run, startRelay, stopRelay, env, parrot, claude, listening, webhook, cleanUp };
}
