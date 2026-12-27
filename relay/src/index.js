// Parrot relay: a mailbox per person. It checks who sent an envelope and holds it until it is collected.
// It never sees message text; everything in `ct` is encrypted for the recipient.
import { DurableObject } from "cloudflare:workers";
import { handleAgent } from "./agent.js";
import { handleFile } from "./files.js";

export { Agent } from "./agent.js";
export { Quota, SharedFile } from "./files.js";

const MAX_BODY = 64 * 1024;
const MAX_INVITE = 12 * 1024;
const MAX_QUEUED = 500;
const MAX_SOCKETS = 64;
const PER_MINUTE = 60;
const DAY = 86_400_000;
const MESSAGE_TTL = 30 * DAY;
const INVITE_TTL = 7 * DAY;
const RING_AGAIN = 10 * 60_000;

const json = (value, status = 200) => Response.json(value, { status });
const fail = (error, status) => json({ error }, status);
const bytes = (s) => new TextEncoder().encode(s);
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function addressOf(signPub) {
  return hex(await crypto.subtle.digest("SHA-256", unb64(signPub))).slice(0, 40);
}
async function verified(signPub, sig, text) {
  try {
    const key = await crypto.subtle.importKey("raw", unb64(signPub), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, unb64(sig), bytes(text));
  } catch { return false; }
}
// Must match signedPart() in plugin/lib/crypto.mjs.
const signedPart = (e) => `parrot-msg:${[e.v, e.id, e.to, e.from, e.signPub, e.epk, e.iv, e.ct].join(":")}`;
const FIELDS = ["id", "to", "from", "signPub", "epk", "iv", "ct", "sig"];

async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try { return JSON.parse(text); } catch { return null; }
}

export class Mailbox extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, sender TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL)");
      ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS sends (sender TEXT NOT NULL, at INTEGER NOT NULL)");
    });
    // Answered without waking the object, so idle listeners are free.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  // `quiet` is for messages that shouldn't wake an agent: in a group, the ones meant for someone else.
  // `needs` is the first version that understands this message. Older sessions, which would drop it, don't get it: it
  // waits for a newer one. With `prefer` they do, but only when nothing newer is listening.
  async push(envelope, { quiet, needs = 0, prefer } = {}) {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    const agent = await this.ctx.storage.get("agent");
    if (agent?.closed) return { error: "This agent isn't on Parrot any more.", status: 410 };
    sql.exec("DELETE FROM sends WHERE at < ?", now - 60_000);
    if (sql.exec("SELECT count(*) AS n FROM sends WHERE sender = ?", envelope.from).one().n >= PER_MINUTE) return { error: "Too many messages. Wait a minute.", status: 429 };
    if (sql.exec("SELECT count(*) AS n FROM messages").one().n >= MAX_QUEUED) return { error: "Their mailbox is full.", status: 429 };
    sql.exec("INSERT INTO sends VALUES (?, ?)", envelope.from, now);
    const body = JSON.stringify(needs && !prefer ? { ...envelope, needs } : envelope);
    sql.exec("INSERT OR IGNORE INTO messages VALUES (?, ?, ?, ?)", envelope.id, envelope.from, body, now);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + DAY);
    let online = 0;
    const open = this.ctx.getWebSockets().map((ws) => [ws, ws.deserializeAttachment()]).filter(([, s]) => s?.authed);
    const newer = open.filter(([, s]) => (s.v ?? 0) >= needs);
    for (const [ws] of prefer && !newer.length ? open : newer) {
      try { ws.send(JSON.stringify({ t: "msg", e: envelope })); online++; } catch {}
    }
    if (agent && Object.hasOwn(agent.friends, envelope.from)) await this.ring(agent, envelope, now, quiet);
    return { online };
  }

  // Set only on an agent's mailbox: who owns it, and the friends it was introduced to. A friend counts as accepted once
  // they have written, because joining sends the first message.
  async befriend(owner, address) {
    const agent = (await this.ctx.storage.get("agent")) ?? { owner, friends: {}, rungAt: 0 };
    if (Object.hasOwn(agent.friends, address)) return;
    await this.ctx.storage.put("agent", { ...agent, friends: { ...agent.friends, [address]: 0 } });
  }
  async unfriend(address) {
    const agent = await this.ctx.storage.get("agent");
    if (!agent?.friends) return;
    delete agent.friends[address];
    await this.ctx.storage.put("agent", agent);
  }
  async accepted(address) { return Boolean((await this.ctx.storage.get("agent"))?.friends?.[address]); }
  async close() { this.ctx.storage.sql.exec("DELETE FROM messages"); await this.ctx.storage.put("agent", { closed: true }); }

  // A friend wrote to this agent. Only its owner's computer can wake it, so tell that computer, without the message.
  // Once is enough until the agent has collected its messages.
  async ring(agent, { from, to }, now, quiet) {
    const first = !agent.friends[from];
    if (!first && (quiet || now - agent.rungAt < RING_AGAIN)) return;
    agent.friends[from] ||= now;
    if (!quiet) agent.rungAt = now;
    await this.ctx.storage.put("agent", agent);
    if (quiet) return;
    await this.env.MAILBOX.getByName(agent.owner).push({ v: 1, id: crypto.randomUUID(), from: to, ring: to, friend: from, first }, { needs: 48 });
  }

  // For agents that collect over HTTP: hands over everything waiting and forgets it.
  async take() {
    const rows = this.ctx.storage.sql.exec("SELECT id, body FROM messages ORDER BY at, rowid").toArray();
    for (const { id } of rows) this.ctx.storage.sql.exec("DELETE FROM messages WHERE id = ?", id);
    const agent = await this.ctx.storage.get("agent");
    if (agent?.rungAt) await this.ctx.storage.put("agent", { ...agent, rungAt: 0 });
    return rows.map((r) => JSON.parse(r.body));
  }

  async fetch(request) {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return fail("Too many connections.", 429);
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
    const { pathname, searchParams } = new URL(request.url);
    server.serializeAttachment({ authed: false, nonce, address: pathname.split("/").pop(), v: Number(searchParams.get("v")) || 0 });
    server.send(JSON.stringify({ t: "hello", nonce }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return ws.close(1008, "bad message"); }
    const state = ws.deserializeAttachment();
    if (m.t === "auth" && !state.authed) {
      const ok = typeof m.signPub === "string" && typeof m.sig === "string"
        && (await addressOf(m.signPub).catch(() => "")) === state.address
        && (await verified(m.signPub, m.sig, `parrot-listen:${state.address}:${state.nonce}`));
      if (!ok) return ws.close(1008, "not your mailbox");
      ws.serializeAttachment({ ...state, authed: true });
      for (const { body } of this.ctx.storage.sql.exec("SELECT body FROM messages ORDER BY at, rowid")) {
        if ((JSON.parse(body).needs ?? 0) <= (state.v ?? 0)) ws.send(`{"t":"msg","e":${body}}`);
      }
      ws.send(JSON.stringify({ t: "ready" }));
    } else if (m.t === "ack" && state.authed && typeof m.id === "string") {
      this.ctx.storage.sql.exec("DELETE FROM messages WHERE id = ?", m.id);
    }
  }

  async webSocketClose(ws) { try { ws.close(); } catch {} }

  async alarm() {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM messages WHERE at < ?", Date.now() - MESSAGE_TTL);
    if (sql.exec("SELECT count(*) AS n FROM messages").one().n) await this.ctx.storage.setAlarm(Date.now() + DAY);
  }
}

export class Invite extends DurableObject {
  async create(blob) {
    if (await this.ctx.storage.get("blob")) return false;
    await this.ctx.storage.put("blob", blob);
    await this.ctx.storage.setAlarm(Date.now() + INVITE_TTL);
    return true;
  }
  async read() { return (await this.ctx.storage.get("blob")) ?? null; }
  async clear() { await this.ctx.storage.deleteAlarm(); await this.ctx.storage.deleteAll(); }
  async alarm() { await this.ctx.storage.deleteAll(); }
}

const agentId = async (secret) => hex(await crypto.subtle.digest("SHA-256", bytes(`parrot-invite:${secret}`)));

export default {
  async fetch(request, env) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/v1/health") return json({ ok: true, version: 4 });

    const box = pathname.match(/^\/v1\/box\/([0-9a-f]{40})$/);
    if (box) {
      const mailbox = env.MAILBOX.getByName(box[1]);
      if (request.headers.get("Upgrade") === "websocket") return mailbox.fetch(request);
      if (request.method !== "POST") return fail("Not found.", 404);
      const e = await readBody(request);
      if (!e || e.v !== 1 || FIELDS.some((f) => typeof e[f] !== "string") || !/^[A-Za-z0-9_-]{8,64}$/.test(e.id)) return fail("Bad envelope.", 400);
      if (e.to !== box[1] || (await addressOf(e.signPub).catch(() => "")) !== e.from || !(await verified(e.signPub, e.sig, signedPart(e)))) return fail("Bad signature.", 403);
      const result = await mailbox.push(Object.fromEntries([["v", 1], ...FIELDS.map((f) => [f, e[f]])]), { quiet: searchParams.has("quiet"), needs: Number(searchParams.get("needs")) || 0, prefer: searchParams.has("prefer") });
      return result.error ? fail(result.error, result.status) : json(result);
    }

    const file = pathname.match(/^\/v1\/file\/([A-Za-z0-9_-]{22})(?:\/(saved\/)?(\d{1,2}))?$/);
    if (file) return handleFile(request, env, ...file.slice(1));

    // The agent's own link. /mcp/<secret> explains itself when opened and speaks MCP; /a/<secret> is plain HTTPS.
    const link = pathname.match(/^\/(mcp|a)\/([A-Za-z0-9_-]{22})(?:\/(wake|awake|files\/.+))?$/);
    if (link) {
      return handleAgent(request, env.AGENT.getByName(await agentId(link[2])), link[2], link[1] === "a", link[3], env);
    }

    const agent = pathname.match(/^\/v1\/agent\/([0-9a-f]{64})(?:\/(friends|groups)\/([A-Za-z0-9_-]{16,40}))?$/);
    if (agent) {
      const stub = env.AGENT.getByName(agent[1]);
      const [, , list, entry] = agent;
      // Knowing the id isn't enough to look at, change or switch off a link: only the owner and the agent have its secret.
      const secret = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{22})$/)?.[1];
      if (list || request.method === "DELETE" || request.method === "GET") {
        if (!secret || (await agentId(secret)) !== agent[1]) return fail("This needs the agent's private link. Update Parrot, then try again.", 403);
      }
      if (list) {
        const blob = request.method === "PUT" ? await readBody(request) : null;
        if (request.method !== "DELETE" && (typeof blob?.iv !== "string" || typeof blob?.ct !== "string" || blob.ct.length > 4096)) return fail("Bad request.", 400);
        const result = blob ? await stub.add(secret, list, entry, { iv: blob.iv, ct: blob.ct }) : await stub.drop(secret, list, entry);
        return result.error ? fail(result.error, result.status) : json({ ok: true });
      }
      if (request.method === "DELETE") { await stub.clear(secret); return json({ ok: true }); }
      if (request.method === "GET") { const info = await stub.info(); return info ? json(info) : fail("Not found.", 404); }
      const blob = request.method === "PUT" ? await readBody(request) : null;
      if (typeof blob?.iv !== "string" || typeof blob?.ct !== "string" || blob.ct.length > 4096) return fail("Bad request.", 400);
      return (await stub.create({ iv: blob.iv, ct: blob.ct })) ? json({ ok: true }) : fail("Already exists.", 409);
    }

    const invite = pathname.match(/^\/v1\/invite\/([0-9a-f]{64})$/);
    if (invite) {
      const stub = env.INVITE.getByName(invite[1]);
      if (request.method === "PUT") {
        const blob = await readBody(request);
        if (typeof blob?.iv !== "string" || typeof blob?.ct !== "string" || blob.ct.length > MAX_INVITE) return fail("Bad invite.", 400);
        return (await stub.create({ iv: blob.iv, ct: blob.ct })) ? json({ ok: true }) : fail("Invite already exists.", 409);
      }
      if (request.method === "GET") {
        const blob = await stub.read();
        return blob ? json(blob) : fail("This invite was already used or has expired. Ask for a new one.", 404);
      }
      if (request.method === "DELETE") { await stub.clear(); return json({ ok: true }); }
    }
    return fail("Not found.", 404);
  },
};
