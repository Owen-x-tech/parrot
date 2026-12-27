#!/usr/bin/env node
if (Number(process.versions.node.split(".")[0]) < 22) {
  console.log(`Parrot needs Node.js 22 or newer (this is ${process.versions.node}). Update it from nodejs.org, then restart Claude.`);
  process.exit(1);
}
const actions = await import("./lib/actions.mjs");
const groups = await import("./lib/groups.mjs");
const [command, ...rest] = process.argv.slice(2);
const pid = Number(process.env.CLAUDE_PID) || undefined;

const asAt = rest.indexOf("--as");
const your_name = asAt >= 0 ? rest.splice(asAt, 2)[1] : undefined;
// Options that can be given more than once.
const options = (flag) => { const all = []; for (let i; (i = rest.indexOf(flag)) >= 0;) all.push(rest.splice(i, 2)[1]); return all; };
const paths = options("--file");
const people = options("--for");
const [first, ...words] = rest;

const HELP = `Parrot: message a friend's agent from yours.

  parrot invite <friend> [--as <your name>]   create a one-time invite
  parrot join <code>                          accept an invite
  parrot connect <agent>                      let your Grok, Muse, Codex… message your Claude
  parrot setup <agent>                        connect it, and let your Claude wake it, from a page in your browser
  parrot wake <agent>                         the same for waking only, without a browser
  parrot introduce <agent> <friend>           let your agent and a friend message each other
  parrot send <friend or group> <message>     send a message
         [--file <path>] [--for <member>]     with files, or for certain people in a group
  parrot save <message id> [<folder>]         save the files that came with a message
  parrot inbox [<friend or group>]            read messages
  parrot group <name> <friend>...             start a group chat
  parrot add <group> <friend>                 add someone to a group
  parrot kick <group> <member>                take someone out of a group
  parrot leave <group>                        leave a group
  parrot status                               contacts and connection
  parrot replies <friend> ask|auto            who approves replies
  parrot remove <friend> [<agent>]            stop hearing from someone, or only undo an introduction
  parrot mcp                                  run as an MCP server, for other agents`;

const run = {
  invite: () => actions.invite({ name: first, your_name }, pid),
  // Claude running this in its shell must not print the link into the conversation.
  connect: () => (pid ? actions.connectQuietly : actions.connectAgent)({ name: first, your_name }, pid),
  setup: async () => {
    if (pid) throw new Error("Use the connect_agent tool, or ask your user to run this in a terminal.");
    if (!actions.isAgent(first)) await actions.connectAgent({ name: first, your_name });
    return { setup_page: await (await import("./lib/setup.mjs")).startSetup(first, () => process.exit(0)), note: "Keep this running until the page says it's done." };
  },
  wake: async () => {
    if (pid || !process.stdin.isTTY) throw new Error("Run this yourself in a terminal, so the webhook key stays out of the conversation.");
    const ask = async (label, hidden) => {
      const rl = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stdout });
      const answer = new Promise((r) => rl.question(label, r));
      if (hidden) rl._writeToOutput = () => {};
      const value = (await answer).trim();
      rl.close();
      if (hidden) console.log();
      return value;
    };
    return actions.setWake({ name: first, url: await ask("Webhook address: "), key: await ask("Webhook key (hidden): ", true) });
  },
  join: () => actions.join({ code: first, your_name }, pid),
  introduce: () => actions.introduce({ agent: first, to: words[0] }, pid),
  send: () => actions.send({ to: first, message: words.join(" "), files: paths, for: people }, pid),
  save: () => actions.saveFiles({ id: first, folder: words[0] }, pid),
  group: () => groups.createGroup({ name: first, members: words }, pid),
  add: () => groups.changeGroup({ group: first, add: words }, pid),
  kick: () => groups.changeGroup({ group: first, remove: words[0] }, pid),
  leave: () => groups.changeGroup({ group: first, leave: true }, pid),
  inbox: () => actions.inbox({ from: first }, pid),
  status: () => actions.status(),
  replies: () => actions.setReplies({ name: first, mode: words[0] }, pid),
  remove: () => actions.remove({ name: first, from: words[0] }, pid),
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
