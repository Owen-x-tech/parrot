// Files travel in encrypted parts, separately from the message. The key is only in the message, so the relay holds
// something it can't open.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { newFileKey, newInviteCode, openPart, sealPart } from "./crypto.mjs";
import { call, transfer } from "./relay.mjs";
import * as store from "./store.mjs";

const MB = 1024 * 1024;
const PART = MB;
const MAX_TOTAL = 25 * MB;
const MAX_FILES = 10;

export const size = (n) => (n < 1024 ? `${n} bytes` : n < MB ? `${Math.round(n / 1024)} KB` : `${(n / MB).toFixed(1)} MB`);
export const listed = (files) => files.map((f) => `${f.name} (${size(f.size)})`).join(", ");
const expand = (path) => resolve(String(path).trim().replace(/^~(?=\/|$)/, homedir()));

// A second look at what's being sent, in case the agent picked the wrong file. Settings folders and keys never leave.
function looksPrivate(path, bytes) {
  const inHome = relative(realpathSync(homedir()), path);
  const name = basename(path);
  return (!inHome.startsWith("..") && !isAbsolute(inHome) && /^(\.|Library\/Keychains\/)/.test(inHome))
    || (/^\.env(\.|$)/i.test(name) && !/\.(example|sample|template)$/i.test(name))
    || /^(id_(rsa|dsa|ecdsa|ed25519)|\.netrc|\.npmrc|\.pypirc|\.git-credentials)$/i.test(name)
    || /-----BEGIN [A-Z ]*PRIVATE KEY/.test(bytes.subarray(0, 4096).toString("latin1"));
}

export function read(paths) {
  const list = [].concat(paths ?? []);
  if (list.length > MAX_FILES) throw new Error(`That's too many files (${MAX_FILES} at most). Zip them first.`);
  let total = 0;
  return list.map((given) => {
    let path;
    try { path = realpathSync(expand(given)); } catch { throw new Error(`There's no file at ${given}. Nothing was sent.`); }
    const info = statSync(path);
    if (info.isDirectory()) throw new Error(`${given} is a folder. Zip it first. Nothing was sent.`);
    if (!info.isFile()) throw new Error(`${given} isn't a file. Nothing was sent.`);
    if ((total += info.size) > MAX_TOTAL) throw new Error("That's too big: one message can carry 25 MB of files. Nothing was sent.");
    const bytes = readFileSync(path);
    if (looksPrivate(path, bytes)) throw new Error(`${given} looks like settings, keys or passwords, so Parrot won't send it. Nothing was sent.`);
    return { name: basename(expand(given)), bytes };
  });
}

// Runs a few at a time, which is much faster than one by one.
async function each(count, run) {
  let next = 0;
  const worker = async () => { while (next < count) await run(next++); };
  await Promise.all(Array.from({ length: Math.min(4, count) }, worker));
}

export async function upload(files, people) {
  const sent = [];
  for (const { name, bytes } of files) {
    const id = newInviteCode();
    const key = newFileKey();
    const parts = Math.max(1, Math.ceil(bytes.length / PART));
    await call("PUT", `/v1/file/${id}`, { parts, people });
    await each(parts, (n) => transfer("PUT", `/v1/file/${id}/${n}`, sealPart(key, id, n, parts, bytes.subarray(n * PART, (n + 1) * PART))));
    sent.push({ id, key, name, size: bytes.length, parts });
  }
  return sent;
}

// Everything here was chosen by the sender. The name must stay a plain, visible name in the folder the user picked.
const plainName = (name) => String(name).normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").split(/[/\\]/).pop().replace(/^[.\s]+/, "").replace(/:/g, "-").trim().slice(-120) || "file";
export function clean(files) {
  if (!Array.isArray(files)) return undefined;
  const good = files.slice(0, MAX_FILES).filter((f) => /^[\w-]{22}$/.test(f?.id) && /^[\w-]{43}$/.test(f.key)
    && Number.isInteger(f.parts) && f.parts >= 1 && f.parts <= MAX_TOTAL / PART && Number.isInteger(f.size) && f.size >= 0 && f.size <= f.parts * PART);
  return good.length ? good.map(({ id, key, parts, size, person, name }) => ({ id, key, parts, size, person, name: plainName(name) })) : undefined;
}

export function folder(wanted) {
  const downloads = join(homedir(), "Downloads");
  const path = wanted ? expand(wanted) : existsSync(downloads) ? downloads : homedir();
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`There's no folder at ${wanted}.`);
  return path;
}

// Never replaces a file that's already there.
function place(dir, name) {
  const ext = extname(name);
  for (let n = 1; ; n++) {
    const path = join(dir, n === 1 ? name : `${name.slice(0, name.length - ext.length)} (${n})${ext}`);
    try { closeSync(openSync(path, "wx", 0o600)); return path; } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
}

export async function save(file, dir) {
  const before = store.savedFile(file.id);
  if (before && existsSync(before.path)) return { path: before.path, note: "Already saved earlier." };
  const parts = [];
  await each(file.parts, async (n) => { parts[n] = openPart(file.key, file.id, n, file.parts, await transfer("GET", `/v1/file/${file.id}/${n}`)); });
  const bytes = Buffer.concat(parts);
  if (bytes.length !== file.size) throw new Error(`${file.name} arrived damaged. Ask for it again.`);
  const path = place(dir, file.name);
  writeFileSync(path, bytes);
  // The mark a browser puts on downloads, so macOS checks an app or script before it opens.
  if (process.platform === "darwin") spawnSync("xattr", ["-w", "com.apple.quarantine", `0081;${Math.floor(Date.now() / 1000).toString(16)};Parrot;`, path]);
  store.saveFile(file.id, { path, at: Date.now() });
  await call("DELETE", `/v1/file/${file.id}/saved/${file.person ?? 0}`).catch(() => {}); // it expires anyway
  return { path };
}
