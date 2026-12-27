import { signText } from "./crypto.mjs";
import * as store from "./store.mjs";

const DEFAULT_RELAY = "https://parrot-relay.taylor-ow.workers.dev";
export const relayUrl = () => (process.env.PARROT_RELAY || store.identity()?.relay || DEFAULT_RELAY).replace(/\/$/, "");

// `secret` is an agent link's secret, which the relay asks for before it says anything about that link or removes it.
export const call = async (method, path, body, secret) => (await request(method, path, {
  headers: { ...(body && { "content-type": "application/json" }), ...(secret && { authorization: `Bearer ${secret}` }) },
  ...(body && { body: JSON.stringify(body) }),
}, 8000)).json().catch(() => ({}));
// One part of a file, as bytes.
export const transfer = async (method, path, body) => Buffer.from(await (await request(method, path, { body }, 60_000)).arrayBuffer());

async function request(method, path, options, timeout) {
  let lastError;
  // Retrying is safe: the relay ignores a second copy of the same message id.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 500 * attempt));
    let res;
    try {
      res = await fetch(relayUrl() + path, { method, signal: AbortSignal.timeout(timeout), ...options });
    } catch (e) { lastError = new Error("Can't reach the Parrot relay. Check the internet connection. Nothing was sent."); continue; }
    if (res.ok) return res;
    const data = await res.json().catch(() => ({}));
    lastError = new Error(data.error || `The Parrot relay returned an error (${res.status}).`);
    if (res.status < 500) break;
  }
  throw lastError;
}

// Tells the relay which messages this version understands: 48 is 4.8, which added files and groups. The relay keeps
// newer messages away from sessions that were opened before an update.
export const LEVEL = 48;

// One authenticated connection to our own mailbox.
export function connect(me, { onMessage, onReady, onClose }) {
  const ws = new WebSocket(`${relayUrl().replace(/^http/, "ws")}/v1/box/${me.address}?v=${LEVEL}`);
  let lastSeen = Date.now();
  let closed = false;
  const finish = () => { if (closed) return; closed = true; clearInterval(timer); try { ws.close(); } catch {} onClose?.(); };
  // Closing a dead socket can hang after a laptop wakes, so a missed pong counts as closed right away.
  const timer = setInterval(() => {
    if (Date.now() - lastSeen > 50_000) return finish();
    if (ws.readyState === 1) ws.send("ping");
  }, 20_000);
  const ack = (id) => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: "ack", id })); };
  ws.onmessage = ({ data }) => {
    lastSeen = Date.now();
    if (data === "pong") return;
    const m = JSON.parse(data);
    if (m.t === "hello") ws.send(JSON.stringify({ t: "auth", signPub: me.signPub, sig: signText(me, `parrot-listen:${me.address}:${m.nonce}`) }));
    else if (m.t === "msg") onMessage(m.e, () => ack(m.e.id));
    else if (m.t === "ready") onReady?.();
  };
  ws.onclose = finish;
  ws.onerror = finish;
  return finish;
}
