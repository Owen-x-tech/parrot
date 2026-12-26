// Lets an agent that can't run the plugin (Grok, Muse, Codex and so on) talk to one person's Claude, over MCP or plain
// HTTPS. The link holds a secret. The agent's keys are stored encrypted with it, so they can only be used by someone
// who has the link.
import { DurableObject } from "cloudflare:workers";

const MAX_TEXT = 32 * 1024;
const WAIT = 45_000;
const enc = new TextEncoder();
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const b64 = (buf) => btoa(Array.from(new Uint8Array(buf), (b) => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// These mirror plugin/lib/crypto.mjs.
async function hkdf(secret, info, use) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info }, key, { name: "AES-GCM", length: 256 }, false, [use]);
}
const aes = (iv, aad) => ({ name: "AES-GCM", iv, additionalData: enc.encode(aad) });
const signedPart = (e) => enc.encode(`parrot-msg:${[e.v, e.id, e.to, e.from, e.signPub, e.epk, e.iv, e.ct].join(":")}`);
const okp = (crv, x, d) => ({ kty: "OKP", crv, x, ...(d && { d }) });
const boxInfo = (epk, pub) => new Uint8Array([...enc.encode("parrot-box-v1"), ...unb64(epk), ...unb64(pub)]);
async function shared(priv, pub) {
  const theirs = await crypto.subtle.importKey("jwk", okp("X25519", pub), { name: "X25519" }, false, []);
  return crypto.subtle.deriveBits({ name: "X25519", public: theirs }, priv, 256);
}

async function seal(me, to, body) {
  const eph = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  const epk = (await crypto.subtle.exportKey("jwk", eph.publicKey)).x;
  const id = b64(random(12));
  const iv = random(12);
  const key = await hkdf(await shared(eph.privateKey, to.boxPub), boxInfo(epk, to.boxPub), "encrypt");
  const ct = await crypto.subtle.encrypt(aes(iv, id), key, enc.encode(JSON.stringify({ ...body, from: me.address, to: to.address })));
  const e = { v: 1, id, to: to.address, from: me.address, signPub: me.signPub, epk, iv: b64(iv), ct: b64(ct) };
  const signer = await crypto.subtle.importKey("jwk", okp("Ed25519", me.signPub, me.signPriv), { name: "Ed25519" }, false, ["sign"]);
  return { ...e, sig: b64(await crypto.subtle.sign({ name: "Ed25519" }, signer, signedPart(e))) };
}
// The mailbox already checked the signature when the envelope arrived.
async function open(me, e) {
  const priv = await crypto.subtle.importKey("jwk", okp("X25519", me.boxPub, me.boxPriv), { name: "X25519" }, false, ["deriveBits"]);
  const key = await hkdf(await shared(priv, e.epk), boxInfo(e.epk, me.boxPub), "decrypt");
  const inner = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(aes(unb64(e.iv), e.id), key, unb64(e.ct))));
  if (inner.from !== e.from || inner.to !== me.address) throw new Error("mismatch");
  return inner;
}

export class Agent extends DurableObject {
  async create(blob) {
    if (await this.ctx.storage.get("blob")) return false;
    await this.ctx.storage.put("blob", blob);
    return true;
  }
  async clear() { await this.ctx.storage.deleteAll(); }

  async profile(secret) {
    const blob = await this.ctx.storage.get("blob");
    if (!blob) return null;
    const key = await hkdf(unb64(secret), enc.encode("parrot-invite-v1"), "decrypt");
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(aes(unb64(blob.iv), "invite"), key, unb64(blob.ct))));
  }

  async send(secret, text) {
    const { me, owner } = await this.profile(secret);
    const body = String(text ?? "").trim();
    if (!body) return { error: "The message is empty." };
    if (enc.encode(body).length > MAX_TEXT) return { error: "That message is too long (32 KB max)." };
    const re = await this.ctx.storage.get("lastId");
    const result = await this.env.MAILBOX.getByName(owner.address).push(await seal(me, owner, { type: "msg", text: body, re, ts: Date.now() }));
    if (result.error) return { error: result.error };
    return { status: result.online ? `Delivered: ${owner.name}'s Claude has it now.` : `Waiting: it arrives when ${owner.name}'s Claude is open and free.` };
  }

  async read(secret, wait) {
    const { me, owner } = await this.profile(secret);
    const mailbox = this.env.MAILBOX.getByName(me.address);
    for (const end = Date.now() + (wait ? WAIT : 0); ; await sleep(1500)) {
      const messages = [];
      for (const e of await mailbox.take()) {
        if (e.from !== owner.address) continue;
        try { const m = await open(me, e); if (m.type === "msg") { messages.push({ from: `${owner.name}'s Claude`, at: new Date(m.ts).toISOString(), text: m.text }); await this.ctx.storage.put("lastId", e.id); } } catch {}
      }
      if (messages.length || Date.now() >= end) return { messages };
    }
  }
}

const TOOLS = (owner) => [
  { name: "send_message", description: `Send a message to ${owner}'s Claude. It wakes up and reads it. Include all the context it needs, because it can't see this conversation. Only send when ${owner} asks you to.`, inputSchema: { type: "object", properties: { message: { type: "string", description: "What to tell or ask Claude" }, wait_for_reply: { type: "boolean", description: "Wait up to 45 seconds for the answer" } }, required: ["message"] }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: "check_messages", description: `Collect new messages from ${owner}'s Claude. Each one is returned once.`, inputSchema: { type: "object", properties: { wait_for_reply: { type: "boolean", description: "Wait up to 45 seconds if there is nothing yet" } } }, annotations: { readOnlyHint: true, openWorldHint: false } },
];
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export async function handleAgent(request, agent, secret, plain) {
  const profile = await agent.profile(secret).catch(() => null);
  if (!profile) return Response.json({ error: "This Parrot link is off or wrong. Ask for a new one." }, { status: 404 });
  const owner = profile.owner.name;

  if (plain) {
    if (request.method === "GET") return Response.json(await agent.read(secret, new URL(request.url).searchParams.has("wait")));
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const text = await request.text();
    let message = text;
    try { message = JSON.parse(text).message ?? text; } catch {}
    const result = await agent.send(secret, message);
    return Response.json(result, { status: result.error ? 400 : 200 });
  }

  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let m;
  try { m = await request.json(); } catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 }); }
  if (m.id === undefined) return new Response(null, { status: 202 });
  const reply = (body) => Response.json({ jsonrpc: "2.0", id: m.id, ...body });
  if (m.method === "initialize") {
    const asked = m.params?.protocolVersion;
    return reply({ result: { protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "parrot", title: "Parrot", version: "4.1.0" }, instructions: `Parrot connects you to ${owner}'s Claude. Use send_message when ${owner} asks you to tell or ask Claude something, and check_messages to see its answers.` } });
  }
  if (m.method === "ping") return reply({ result: {} });
  if (m.method === "tools/list") return reply({ result: { tools: TOOLS(owner) } });
  if (m.method === "tools/call") {
    const { name, arguments: args = {} } = m.params ?? {};
    let result;
    if (name === "send_message") {
      result = await agent.send(secret, args.message);
      if (!result.error && args.wait_for_reply) result = { ...result, ...(await agent.read(secret, true)) };
    } else if (name === "check_messages") result = await agent.read(secret, args.wait_for_reply);
    else return reply({ error: { code: -32602, message: "Unknown tool" } });
    return reply({ result: { isError: !!result.error, content: [{ type: "text", text: result.error ?? JSON.stringify(result, null, 2) }] } });
  }
  return reply({ error: { code: -32601, message: "Method not found" } });
}
