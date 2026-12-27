// Files on their way to someone. Each part is encrypted on the sender's computer, and the key travels inside the
// message, so this holds bytes it can't open. A file goes away once everyone has saved it, or after a week.
import { DurableObject } from "cloudflare:workers";

const DAY = 86_400_000;
const KEEP = 7 * DAY;
const PART = 1024 * 1024;
const SEALED = PART + 28; // plus the IV and the tag
const MAX_PARTS = 25;
const MAX_PEOPLE = 20;
const PARTS_A_DAY = 500; // for one internet address

const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (value, status = 200) => Response.json(value, { status });
const GONE = "This file isn't on Parrot any more. Files are kept for 7 days, or until everyone has saved them. Ask for it again.";

export class SharedFile extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => { ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS parts (n INTEGER PRIMARY KEY, body BLOB NOT NULL)"); });
  }
  async create(parts, people) {
    if (await this.ctx.storage.get("info")) return false;
    await this.ctx.storage.put("info", { parts, people, saved: [] });
    await this.ctx.storage.setAlarm(Date.now() + KEEP);
    return true;
  }
  // The first copy of a part stays, so nobody who learns the id later can swap it.
  async put(n, body) {
    const info = await this.ctx.storage.get("info");
    if (!info || n >= info.parts) return false;
    this.ctx.storage.sql.exec("INSERT OR IGNORE INTO parts VALUES (?, ?)", n, body);
    return true;
  }
  part(n) { return this.ctx.storage.sql.exec("SELECT body FROM parts WHERE n = ?", n).toArray()[0]?.body ?? null; }
  async saved(person) {
    const info = await this.ctx.storage.get("info");
    if (!info || person >= info.people || info.saved.includes(person)) return;
    info.saved.push(person);
    if (info.saved.length >= info.people) return this.alarm();
    await this.ctx.storage.put("info", info);
  }
  async alarm() {
    this.ctx.storage.sql.exec("DELETE FROM parts");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.delete("info");
  }

  // For agents that can't decrypt: opens the file with the key from their message while they download it.
  async open(id, secret) {
    const info = await this.ctx.storage.get("info");
    if (!info) return null;
    const key = await crypto.subtle.importKey("raw", unb64(secret), "AES-GCM", false, ["decrypt"]);
    const plain = async (n) => {
      const sealed = new Uint8Array(this.part(n));
      return crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12), additionalData: new TextEncoder().encode(`parrot-file:${id}:${n}:${info.parts}`) }, key, sealed.slice(12));
    };
    const first = await plain(0); // a wrong key fails here, before the download starts
    let n = 0;
    return new ReadableStream({
      type: "bytes",
      pull: async (out) => {
        const bytes = new Uint8Array(n ? await plain(n) : first);
        if (bytes.length) out.enqueue(bytes);
        if (++n >= info.parts) { out.close(); out.byobRequest?.respond(0); }
      },
    });
  }
}

// How much one internet address has uploaded today, so nobody can fill the relay.
export class Quota extends DurableObject {
  async spend(parts) {
    const used = (await this.ctx.storage.get("used")) ?? 0;
    if (used + parts > PARTS_A_DAY) return false;
    if (!used) await this.ctx.storage.setAlarm(Date.now() + DAY);
    await this.ctx.storage.put("used", used + parts);
    return true;
  }
  async alarm() { await this.ctx.storage.deleteAll(); }
}

const whole = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;

export async function handleFile(request, env, id, saved, number) {
  const stub = env.FILE.getByName(id);
  const n = Number(number);
  if (number === undefined) {
    if (request.method !== "PUT") return json({ error: "Not found." }, 404);
    const { parts, people } = await request.json().catch(() => ({}));
    if (!whole(parts, 1, MAX_PARTS) || !whole(people, 1, MAX_PEOPLE)) return json({ error: "Files can be 25 MB at most." }, 400);
    if (!(await env.QUOTA.getByName(request.headers.get("cf-connecting-ip") ?? "local").spend(parts))) return json({ error: "That's too many files for one day. Try again tomorrow." }, 429);
    return (await stub.create(parts, people)) ? json({ ok: true }) : json({ error: "Already exists." }, 409);
  }
  if (saved) {
    if (request.method !== "DELETE") return json({ error: "Not found." }, 404);
    await stub.saved(n);
    return json({ ok: true });
  }
  if (request.method === "PUT") {
    if (Number(request.headers.get("content-length") ?? 0) > SEALED) return json({ error: "That part is too big." }, 413);
    const body = await request.arrayBuffer();
    if (body.byteLength > SEALED || body.byteLength < 28) return json({ error: "That part is the wrong size." }, 400);
    return (await stub.put(n, body)) ? json({ ok: true }) : json({ error: GONE }, 404);
  }
  if (request.method !== "GET") return json({ error: "Not found." }, 404);
  const body = await stub.part(n);
  return body ? new Response(body, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } }) : json({ error: GONE }, 404);
}

// `name` comes straight from the address, so it's already encoded.
export async function download(env, id, key, name) {
  const stream = await env.FILE.getByName(id).open(id, key).catch(() => null);
  if (!stream) return json({ error: GONE }, 404);
  return new Response(stream, { headers: {
    "content-type": "application/octet-stream", "content-disposition": `attachment; filename*=UTF-8''${name}`,
    "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  } });
}
