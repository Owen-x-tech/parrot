#!/usr/bin/env node
if (Number(process.versions.node.split(".")[0]) < 22) {
  console.log(`Parrot needs Node.js 22 or newer (this is ${process.versions.node}). Update it from nodejs.org, then restart Claude.`);
  process.exit(1);
}
const actions = await import("./lib/actions.mjs");
const [command, ...rest] = process.argv.slice(2);
const pid = Number(process.env.CLAUDE_PID) || undefined;

const asAt = rest.indexOf("--as");
const your_name = asAt >= 0 ? rest.splice(asAt, 2)[1] : undefined;
const [first, ...words] = rest;

const HELP = `Parrot: message a friend's agent from yours.

  parrot invite <friend> [--as <your name>]   create a one-time invite
  parrot join <code>                          accept an invite
  parrot send <friend> <message>              send a message
  parrot inbox [friend]                       read messages
  parrot status                               contacts and connection
  parrot replies <friend> ask|auto            who approves replies
  parrot remove <friend>                      stop hearing from someone
  parrot mcp                                  run as an MCP server, for other agents`;

const run = {
  invite: () => actions.invite({ name: first, your_name }, pid),
  join: () => actions.join({ code: first, your_name }, pid),
  send: () => actions.send({ to: first, message: words.join(" ") }, pid),
  inbox: () => actions.inbox({ from: first }, pid),
  status: () => actions.status(),
  replies: () => actions.setReplies({ name: first, mode: words[0] }, pid),
  remove: () => actions.remove({ name: first }, pid),
};

if (command === "mcp") (await import("./lib/mcp.mjs")).serve(pid);
else if (command === "listen") await (await import("./lib/listen.mjs")).listen(pid ?? process.ppid);
else if (command === "wait") { await (await import("./lib/listen.mjs")).waitOnce(pid ?? process.ppid); process.exit(0); }
else if (command === "hook") {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  try { (await import("./lib/listen.mjs")).onPrompt(JSON.parse(input), pid); } catch {}
} else if (run[command]) {
  try { console.log(JSON.stringify(await run[command](), null, 2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
} else console.log(HELP);
