// The setup page: a small site on this computer only. It gives the user the message to paste, watches the agent connect,
// and proves that Claude can wake it. The link and the webhook key never enter a conversation.
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { hidesKey, howToConnect, pasteText, setWake, testWake } from "./actions.mjs";
import { newInviteCode } from "./crypto.mjs";
import { call, relayUrl } from "./relay.mjs";
import * as store from "./store.mjs";

const IDLE = 30 * 60_000;
const PAGE = readFileSync(new URL("./setup.html", import.meta.url), "utf8");
const pages = new Map();

async function state(name) {
  const c = store.contact(name);
  if (!c) return { gone: true };
  const seen = await call("GET", `/v1/agent/${c.agent}`, undefined, store.linkSecret(name)).then((r) => r.seen, () => 0);
  return {
    connected: Boolean(seen || c.wake || store.messages().some((m) => m.dir === "in" && m.contact === c.name)),
    wake: c.wake ? { site: c.wake.codex ? "this computer" : new URL(c.wake.url).host, awake: Boolean(c.wake.awake), problem: c.wake.problem, waiting: c.wake.testedAt ? Date.now() - c.wake.testedAt : 0 } : null,
  };
}

export async function startSetup(wanted, onDone, copied = false) {
  const c = store.contact(wanted);
  if (!c?.agent) throw new Error(`No agent called "${wanted}" is connected.`);
  const { name } = c;
  if (pages.has(name)) return pages.get(name);

  const base = `/${newInviteCode()}`;
  let lastSeen = Date.now();
  const server = createServer(async (req, res) => {
    const send = (status, body, type = "application/json") => res.writeHead(status, {
      "content-type": type, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
    }).end(typeof body === "string" ? body : JSON.stringify(body));
    // The address holds a secret, and the Host check stops another website from reaching this page under its own name.
    if (req.headers.host !== `127.0.0.1:${server.address().port}` || !req.url.startsWith(base)) return send(404, "Not found", "text/plain");
    lastSeen = Date.now();
    const path = req.url.slice(base.length);
    try {
      if (req.method === "GET" && path === "") {
        const data = { name, link: store.link(name), how: howToConnect(name), hidesKey: hidesKey(name), paste: pasteText(store.link(name)), copied, image: `${relayUrl()}/parrot.png` };
        return send(200, PAGE.replace('"DATA"', () => JSON.stringify(data).replace(/</g, "\\u003c")), "text/html; charset=utf-8");
      }
      if (req.method === "GET" && path === "/state") {
        const now = await state(name);
        send(200, now);
        if (now.wake?.awake && onDone) setTimeout(onDone, 3000);
        return;
      }
      if (req.method === "POST" && (path === "/wake" || path === "/test")) {
        let body = "";
        for await (const chunk of req) if ((body += chunk).length > 8192) return send(413, { error: "That's too long." });
        if (path === "/wake") { const { url, key } = JSON.parse(body); await setWake({ name, url, key }); } else await testWake(name);
        return send(200, await state(name));
      }
      send(404, "Not found", "text/plain");
    } catch (e) { send(400, { error: e.message }); }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const timer = setInterval(() => {
    if (Date.now() - lastSeen < IDLE) return;
    clearInterval(timer); pages.delete(name); server.close(); server.closeAllConnections(); onDone?.();
  }, 60_000);
  if (!onDone) { server.unref(); timer.unref(); }
  const url = `http://127.0.0.1:${server.address().port}${base}`;
  pages.set(name, url);
  if (onDone) openBrowser(url);
  return url;
}

function openBrowser(url) {
  if (process.env.PARROT_NO_BROWSER || process.env.SSH_CONNECTION) return false;
  return spawnSync(process.platform === "darwin" ? "open" : "xdg-open", [url], { timeout: 5000 }).status === 0;
}

// For Claude: opens the page and says only whether that worked, because the page's address leads to the private link.
export async function openSetup(name, copied) {
  try { return openBrowser(await startSetup(name, undefined, copied)); } catch { return false; }
}
