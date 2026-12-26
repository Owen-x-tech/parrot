// Runs for as long as a Claude session is open. Each line printed here wakes that session.
import { receive } from "./actions.mjs";
import { open } from "./crypto.mjs";
import { connect } from "./relay.mjs";
import * as store from "./store.mjs";

const PREVIEW = 260; // Claude Code cuts a notification off at about 500 characters.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function describe(r) {
  if (r.type === "join") return `@${r.contact} accepted your Parrot invite. You can message each other now. Tell your user.`;
  const long = r.text.length > PREVIEW;
  const text = JSON.stringify(long ? `${r.text.slice(0, PREVIEW)}…` : r.text);
  const more = long ? ` Cut short: read it all with the parrot inbox tool, id ${r.id}.` : "";
  const next = r.replies === "auto" ? "Your user allows automatic replies to this contact." : "Show your user. Reply only once they say so.";
  return `Message from @${r.contact} (id ${r.id}): ${text}${more} ${next}`;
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

// 0 means this session should take it now. Others wait their turn in case that session has gone away.
export function turnFor(pid, re) {
  const order = store.liveSessions().map((s) => s.pid);
  const asked = re && store.messages().find((m) => m.dir === "out" && m.id === re)?.pid;
  if (order.includes(asked)) order.sort((a, b) => (b === asked) - (a === asked));
  const at = order.indexOf(pid);
  return at < 0 ? order.length : at;
}

export async function listen(pid) {
  const announce = announcer();
  store.pruneClaims(60 * 86_400_000);
  store.saveSession(pid, { startedAt: Date.now() });
  const quit = () => { store.endSession(pid); process.exit(0); };
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, quit);
  setInterval(() => { if (!store.alive(pid)) quit(); }, 5000);

  // Not set up yet: keep watching, so joining works without restarting Claude.
  while (!store.identity()) await wait(1500);
  const self = store.identity();

  for (let failures = 0; ; ) {
    await new Promise((resolve) => connect(self, {
      onReady: () => { failures = 0; },
      onClose: resolve,
      onMessage: async (e, ack) => {
        if (store.claimed(e.id)) return ack();
        let re;
        try { re = open(self, e).re; } catch { return ack(); }
        await wait(turnFor(pid, re) * 1200);
        if (!store.claim(e.id)) return;
        const result = receive(self, e, pid);
        if (result) announce(describe(result));
        ack();
      },
    }));
    failures++;
    await wait(Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 5)) * (0.7 + Math.random() * 0.6));
  }
}

// UserPromptSubmit also fires for prompts Claude Code writes itself (such as a Parrot message). Only typed ones count.
const MACHINE = /^\s*(<(task-notification|cross-session-message|agent-message|teammate-message|channel|system-reminder)\b|\[SYSTEM NOTIFICATION)/;
export function onPrompt(input, pid) {
  if (pid && typeof input.prompt === "string" && !MACHINE.test(input.prompt)) store.saveSession(pid, { humanAt: Date.now() });
}
