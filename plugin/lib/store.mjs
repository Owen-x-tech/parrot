// Everything lives in ~/.parrot as small files. One file per contact/invite/session, so several Claude
// sessions can write at the same time without overwriting each other.
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const home = process.env.PARROT_HOME || join(homedir(), ".parrot");
const at = (...p) => join(home, ...p);

for (const dir of ["", "contacts", "invites", "sessions", "claims", "links", "groups", "files"]) mkdirSync(at(dir), { recursive: true, mode: 0o700 });
chmodSync(home, 0o700);

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}
function writeJson(path, value) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}
const readAll = (dir) => readdirSync(at(dir)).filter((f) => f.endsWith(".json")).map((f) => readJson(at(dir, f))).filter(Boolean);

export const cleanName = (name) => String(name ?? "").trim().toLowerCase().replace(/^@/, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);

export const identity = () => readJson(at("identity.json"));
// "wx" so two sessions starting together can never create two different identities.
export function createIdentityFile(value) {
  try { writeFileSync(at("identity.json"), JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx" }); } catch (e) { if (e.code !== "EEXIST") throw e; }
  return identity();
}
export const updateIdentity = (patch) => writeJson(at("identity.json"), { ...identity(), ...patch });

export const contacts = () => readAll("contacts").sort((a, b) => a.name.localeCompare(b.name));
export const contact = (name) => (cleanName(name) ? readJson(at("contacts", `${cleanName(name)}.json`)) : null);
export const contactByAddress = (address) => contacts().find((c) => c.address === address) ?? null;
export const saveContact = (c) => writeJson(at("contacts", `${c.name}.json`), c);
export const removeContact = (name) => rmSync(at("contacts", `${cleanName(name)}.json`), { force: true });
export function freeName(wanted) {
  const base = cleanName(wanted) || "friend";
  let name = base;
  for (let n = 2; contact(name) || group(name); n++) name = `${base}-${n}`;
  return name;
}

// Groups and contacts share one set of names, so "tell founders" can only mean one thing.
export const groups = () => readAll("groups").sort((a, b) => a.name.localeCompare(b.name));
export const group = (name) => (cleanName(name) ? readJson(at("groups", `${cleanName(name)}.json`)) : null);
export const groupById = (id) => groups().find((g) => g.id === id) ?? null;
export const saveGroup = (g) => writeJson(at("groups", `${g.name}.json`), g);
export const removeGroup = (name) => rmSync(at("groups", `${cleanName(name)}.json`), { force: true });
// Reads, changes and saves without a pause, so messages that arrive together don't undo each other's changes.
export function updateGroup(id, change) {
  const g = groupById(id);
  if (!g) return null;
  change(g);
  saveGroup(g);
  return g;
}

// Where a received file was saved.
export const savedFile = (id) => readJson(at("files", `${id}.json`));
export const saveFile = (id, value) => writeJson(at("files", `${id}.json`), value);

export const saveInvite = (id, value) => writeJson(at("invites", `${id}.json`), value);
export const invite = (id) => (/^[0-9a-f]{64}$/.test(id) ? readJson(at("invites", `${id}.json`)) : null);
export const removeInvite = (id) => rmSync(at("invites", `${id}.json`), { force: true });

// Sessions are keyed by Claude's process id: it survives /clear and is visible to monitors, hooks and MCP servers.
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
export const session = (pid) => readJson(at("sessions", `${pid}.json`)) ?? { pid, startedAt: 0, humanAt: 0 };
export const saveSession = (pid, patch) => writeJson(at("sessions", `${pid}.json`), { ...session(pid), ...patch });
export const endSession = (pid) => rmSync(at("sessions", `${pid}.json`), { force: true });
export function liveSessions() {
  const all = readAll("sessions");
  for (const s of all) if (!alive(s.pid)) endSession(s.pid);
  return all.filter((s) => s.startedAt && alive(s.pid)).sort((a, b) => Math.max(b.startedAt, b.humanAt) - Math.max(a.startedAt, a.humanAt));
}

// Exactly one session may handle a message. O_EXCL makes that atomic across processes.
export function claim(id) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return false;
  try { closeSync(openSync(at("claims", id), "wx", 0o600)); return true; } catch (e) { if (e.code === "EEXIST") return false; throw e; }
}
export const claimed = (id) => existsSync(at("claims", id));
export function pruneClaims(maxAgeMs) {
  for (const f of readdirSync(at("claims"))) {
    try { if (Date.now() - statSync(at("claims", f)).mtimeMs > maxAgeMs) rmSync(at("claims", f)); } catch {}
  }
}

export const log = (entry) => appendFileSync(at("messages.jsonl"), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
export function messages() {
  try {
    return readFileSync(at("messages.jsonl"), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  } catch { return []; }
}

export function saveLink(name, link) {
  writeFileSync(at("links", `${name}.txt`), `${link}\n`, { mode: 0o600 });
  return at("links", `${name}.txt`);
}
export function link(name) {
  try { return readFileSync(at("links", `${cleanName(name)}.txt`), "utf8").trim(); } catch { return null; }
}
export const linkSecret = (name) => link(name)?.match(/\/mcp\/([\w-]{22})$/)?.[1];
export const removeLink = (name) => rmSync(at("links", `${name}.txt`), { force: true });
