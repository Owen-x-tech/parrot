// Files and groups: three friends, two agents and a stranger, on the real relay running locally.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createIdentity, seal, signText } from "../plugin/lib/crypto.mjs";
import { sleep, until, world } from "./world.mjs";

const { tmp, RELAY, startRelay, parrot, claude, listening, webhook, cleanUp } = world(8796);
const people = {};
const identity = (who) => JSON.parse(readFileSync(join(tmp, who, "identity.json")));
const contact = (who, name) => JSON.parse(readFileSync(join(tmp, who, `contacts/${name}.json`)));
const group = (who) => parrot(who, ["status"]).groups?.find((g) => g.name === "founders");
// New sessions, because a listener that says a lot in a minute starts grouping its messages.
async function fresh() {
  for (const who of ["owen", "sam", "alex"]) { people[who]?.close(); people[who] = claude(who); }
  for (const who of ["owen", "sam", "alex"]) await listening(who, 1);
  await sleep(1800);
}
const says = (who, args) => { people[who].types("do it"); return parrot(who, args, people[who].pid); };
const connect = (from, to) => { const { link } = parrot(from, ["invite", to, "--as", from]); assert.ok(parrot(to, ["join", link]).connected_to); };
const heard = (who, text) => people[who].lines.some((l) => l.includes(text));
async function agent(owner, name) {
  const api = parrot(owner, ["connect", name]).http_link;
  const hook = await webhook();
  const post = async (path, body) => (await fetch(api + path, { method: "POST", body: JSON.stringify(body) })).json();
  await post("/wake", { address: hook.address, key: "k" });
  await until(() => hook.rings.length === 1, "test ring");
  await post("/awake", { wake_code: hook.rings[0].wake_code });
  return { api, rings: hook.rings, close: hook.close, say: (body) => post("", body), collect: async () => (await (await fetch(api)).json()).messages };
}

before(async () => { await startRelay(); });
after(cleanUp);

test("a file arrives exactly as it was, once the other person agrees to save it", async () => {
  mkdirSync(join(tmp, "out")); mkdirSync(join(tmp, "in"));
  const big = randomBytes(2.5 * 1024 * 1024);
  writeFileSync(join(tmp, "out/Q3 plan.pdf"), big);
  writeFileSync(join(tmp, "out/empty.txt"), "");
  connect("owen", "sam"); connect("owen", "alex");
  await fresh();

  const sent = says("owen", ["send", "sam", "here's the plan", "--file", join(tmp, "out/Q3 plan.pdf"), "--file", join(tmp, "out/empty.txt")]);
  assert.match(sent.status, /Delivered/);
  assert.equal(sent.files, "Q3 plan.pdf (2.5 MB), empty.txt (0 bytes)");
  const line = await people.sam.got("here's the plan");
  assert.match(line, /Came with 2 files \(2\.5 MB\): once your user agrees, use save_files/);
  assert.ok(!line.includes("too old"));

  assert.match(parrot("sam", ["save", sent.id, join(tmp, "in")], people.sam.pid).error, /needs their OK/);
  assert.match(parrot("sam", ["replies", "owen", "auto"]).replies, /Automatic/);
  assert.match(parrot("sam", ["save", sent.id, join(tmp, "in")], people.sam.pid).error, /needs their OK/); // never automatic
  assert.match(parrot("sam", ["send", "owen", "take this", "--file", join(tmp, "out/empty.txt")], people.sam.pid).error, /needs their OK/);
  parrot("sam", ["replies", "owen", "ask"]);

  writeFileSync(join(tmp, "in/Q3 plan.pdf"), "mine");
  const { saved } = says("sam", ["save", sent.id, join(tmp, "in")]);
  assert.deepEqual(saved.map((s) => s.path), [join(tmp, "in/Q3 plan (2).pdf"), join(tmp, "in/empty.txt")]);
  assert.ok(readFileSync(saved[0].path).equals(big));
  assert.equal(readFileSync(join(tmp, "in/Q3 plan.pdf"), "utf8"), "mine");
  assert.match(parrot("sam", ["inbox", "owen"]).messages.at(-1).files[0].saved_to, /Q3 plan \(2\)\.pdf/);
  assert.match(says("sam", ["save", sent.id, join(tmp, "in")]).saved[0].note, /Already saved/);

  // Saved by everyone, so the relay no longer has it.
  const { id } = JSON.parse(readFileSync(join(tmp, "sam/messages.jsonl"), "utf8").split("\n").find((l) => l.includes("the plan"))).files[0];
  assert.equal((await fetch(`${RELAY}/v1/file/${id}/0`)).status, 404);
});

test("folders, big files, settings and keys are never sent", () => {
  const send = (path) => says("owen", ["send", "sam", "x", "--file", path]).error;
  writeFileSync(join(tmp, "out/.env"), "A=1");
  writeFileSync(join(tmp, "out/server.txt"), "-----BEGIN PRIVATE KEY-----\nabc");
  writeFileSync(join(tmp, "out/huge.bin"), Buffer.alloc(25 * 1024 * 1024 + 1));
  symlinkSync(join(tmp, "out/.env"), join(tmp, "out/notes.txt"));
  assert.match(send(join(tmp, "out")), /is a folder/);
  assert.match(send(join(tmp, "out/huge.bin")), /too big/);
  assert.match(send(join(tmp, "out/nope.txt")), /no file/);
  for (const name of [".env", "server.txt", "notes.txt"]) assert.match(send(join(tmp, "out", name)), /won't send it/, name);
  const hidden = readdirSync(homedir()).find((f) => /^\.(zshrc|bashrc|gitconfig|profile|zprofile)$/.test(f));
  if (hidden) assert.match(send(`~/${hidden}`), /won't send it/);
});

test("a sender can't choose where a file goes, and damaged files are refused", async () => {
  process.env.PARROT_HOME = join(tmp, "unit");
  process.env.PARROT_RELAY = RELAY;
  const files = await import("../plugin/lib/files.mjs");
  const named = (name) => files.clean([{ id: "a".repeat(22), key: "b".repeat(43), parts: 1, size: 1, name }])[0].name;
  assert.equal(named("../../.zshrc"), "zshrc");
  assert.equal(named("/etc/passwd"), "passwd");
  assert.equal(named("..\\..\\x.pdf"), "x.pdf");
  assert.equal(named("a\u202Efdp.exe\n"), "afdp.exe");
  assert.equal(named(".."), "file");
  assert.equal(files.clean([{ id: "../x", key: "k", parts: 1, size: 1, name: "x" }]), undefined);
  assert.equal(files.clean([{ id: "a".repeat(22), key: "b".repeat(43), parts: 9999, size: 1, name: "x" }]), undefined);

  const [file] = await files.upload([{ name: "x.txt", bytes: Buffer.from("FILEPHRASE") }], 2);
  await assert.rejects(files.save({ ...file, key: "A".repeat(43) }, join(tmp, "in")));
  await assert.rejects(files.save({ ...file, size: 3 }, join(tmp, "in")), /damaged/);
  await fetch(`${RELAY}/v1/file/${file.id}/0`, { method: "PUT", body: randomBytes(60) }); // too late to swap it
  assert.equal(readFileSync((await files.save(file, join(tmp, "in"))).path, "utf8"), "FILEPHRASE");
  assert.equal((await fetch(`${RELAY}/v1/file/${file.id}/0`)).status, 200); // the second person can still save it
  assert.equal((await fetch(`${RELAY}/v1/file/${"c".repeat(22)}`, { method: "PUT", body: JSON.stringify({ parts: 26, people: 1 }) })).status, 400);
  const stored = readdirSync(join(tmp, "relay"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), "latin1")).join("");
  assert.ok(!stored.includes("FILEPHRASE"));
});

// The invite is longer than a notification, so the code is in the inbox, like a Claude would find it.
const invite = async (who) => {
  await people[who].got("invites you to the group Founders");
  const { text } = parrot(who, ["inbox", "owen"]).messages.findLast((m) => m.text.includes("the group Founders"));
  assert.ok(text.indexOf("update it first") < text.indexOf("join parrot"));
  return text.match(/join parrot ([\w-]{22})/)[1];
};

let grok, bot;
test("friends join a group by accepting, and it connects them with each other", async () => {
  grok = await agent("owen", "Grok");
  await people.owen.got("@grok is set up");
  await fresh();
  assert.match(says("owen", ["group", "sam", "alex"]).error, /already have a contact or group/);
  assert.match(says("owen", ["group", "Founders", "nobody"]).error, /No Parrot contact/);
  const made = says("owen", ["group", "Founders", "sam", "alex", "grok"]);
  assert.equal(made.group, "founders");
  const forSam = await invite("sam"); const forAlex = await invite("alex");
  assert.match(says("owen", ["send", "founders", "anyone?"]).status["@grok"], /@grok was woken up/); // only the agent is in yet

  assert.match(parrot("sam", ["join", forSam], people.sam.pid).error, /needs their OK/);
  parrot("eve", ["invite", "someone", "--as", "eve"]);
  assert.match(parrot("eve", ["join", forSam]).error, /group invite/);
  const joined = says("sam", ["join", forSam]);
  assert.equal(joined.joined, "founders");
  for (const name of ["@owen", "@alex", "@owens-grok"]) assert.ok(joined.with.includes(name), name);
  assert.match(joined.note, /readable on Parrot's server/);
  await people.owen.got("@sam joined the group founders");
  assert.deepEqual(says("owen", ["send", "founders", "sam only so far"]).not_joined_yet, ["@alex"]);
  await people.sam.got("sam only so far");

  assert.equal(says("alex", ["join", forAlex]).joined, "founders");
  await people.owen.got("@alex joined the group founders");
  await people.sam.got("@alex joined the group founders");
  await until(() => group("alex").with.join() === "@owen,@sam,@owens-grok" && !group("sam").with.join().includes("invited"), "everyone to know who's in");
  assert.ok(!heard("alex", "sam only so far"));
  assert.match(says("sam", ["send", "alex", "nice to meet you"]).status, /Delivered/); // now also contacts
  await people.alex.got("nice to meet you");
});

test("a group message wakes everyone, or only the people it's for", async () => {
  await fresh();
  await grok.collect();
  const before = grok.rings.length;
  const all = says("alex", ["send", "founders", "launch is friday"]);
  assert.match(all.status["@owen"], /Delivered/);
  const line = await people.owen.got("launch is friday");
  assert.match(line, /^Message from @alex in the group founders .*Reply only once they say so, to founders for \["alex"\]/);
  await people.sam.got("launch is friday");
  await until(() => grok.rings.length === before + 1, "grok to wake");

  // An answer for one person: the others can read it later.
  assert.match(parrot("sam", ["send", "founders", "sneaky", "--for", "alex"], people.sam.pid).error, /needs their OK/);
  const answer = says("sam", ["send", "founders", "friday works for me", "--for", "alex"]);
  assert.match(answer.status["@owen"], /not woken/);
  await people.alex.got("friday works for me");
  await until(() => group("owen").missed_messages === 1, "owen to have missed one");
  assert.ok(!heard("owen", "friday works"));
  assert.equal(grok.rings.length, before + 1);
  assert.match(says("sam", ["send", "founders", "x", "--for", "nobody"]).error, /isn't in founders/);
  const missed = parrot("owen", ["inbox", "founders"]).messages;
  assert.deepEqual(missed.filter((m) => m.new).map((m) => [m.from, m.in, m.text]), [["@sam", "founders", "friday works for me"]]);
  assert.equal(group("owen").missed_messages, 0);

  // The agent reads both, and is told what to do with each.
  const got = await grok.collect();
  assert.deepEqual(got.map((m) => [m.from, m.in]), [["Alex's Claude", "founders"], ["Sam's Claude", "founders"]]);
  assert.match(got[0].before_answering, /only once Owen says so, with "to": "founders" and "for": \["alex"\]/);
  assert.match(got[1].before_answering, /for someone else in the group\. Don't answer/);
  assert.match((await grok.say({ to: "founders", for: ["mallory"], message: "x" })).error, /Nothing was sent: "mallory" isn't in founders/);
  assert.match((await grok.say({ to: "Founders", for: ["sam"], message: "grok to sam" })).status, /Sent to founders, for sam/);
  assert.match(await people.sam.got("grok to sam"), /^Message from @owens-grok in the group founders/);
  await sleep(500);
  assert.ok(!heard("alex", "grok to sam") && !heard("owen", "grok to sam"));
});

test("a file in a group reaches everyone, and an agent can open it", async () => {
  await fresh();
  writeFileSync(join(tmp, "out/deck.txt"), "the deck");
  const sent = says("alex", ["send", "founders", "the deck", "--file", join(tmp, "out/deck.txt")]);
  for (const who of ["owen", "sam"]) {
    assert.match(await people[who].got("the deck"), /Came with deck\.txt \(8 bytes\)/);
    mkdirSync(join(tmp, `in-${who}`));
    assert.equal(readFileSync(says(who, ["save", sent.id, join(tmp, `in-${who}`)]).saved[0].path, "utf8"), "the deck");
  }
  const message = (await grok.collect()).find((m) => m.files);
  assert.equal(message.text, "the deck");
  assert.deepEqual([message.files[0].name, message.files[0].bytes], ["deck.txt", 8]);
  assert.equal(await (await fetch(message.files[0].download)).text(), "the deck");
  assert.equal((await fetch(message.files[0].download, { method: "POST", body: "x" })).status, 405);
  const wrong = message.files[0].download.replace(/files\/([\w-]{22})\/[\w-]{43}/, `files/$1/${"A".repeat(43)}`);
  assert.equal((await fetch(wrong)).status, 404);
  // A bigger one, in several parts.
  const big = randomBytes(2.2 * 1024 * 1024);
  writeFileSync(join(tmp, "out/big.bin"), big);
  says("owen", ["send", "grok", "for you", "--file", join(tmp, "out/big.bin")]);
  const link = (await grok.collect()).find((m) => m.files).files[0].download;
  assert.ok(Buffer.from(await (await fetch(link)).arrayBuffer()).equals(big));
});

test("a session from before an update doesn't swallow files and group messages", async () => {
  await fresh();
  const alex = identity("alex");
  const seen = [];
  const listen = () => new Promise((ready) => {
    const ws = new WebSocket(`${RELAY.replace("http", "ws")}/v1/box/${alex.address}`); // no version, like 4.7
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.t === "hello") ws.send(JSON.stringify({ t: "auth", signPub: alex.signPub, sig: signText(alex, `parrot-listen:${alex.address}:${m.nonce}`) }));
      if (m.t === "ready") ready(ws);
      if (m.t === "msg") { seen.push(m.e.id); ws.send(JSON.stringify({ t: "ack", id: m.e.id })); }
    };
  });
  let old = await listen();
  const file = ["--file", join(tmp, "out/deck.txt")];
  const ids = { group: says("owen", ["send", "founders", "for new ones"]).id, file: says("owen", ["send", "alex", "a file for new ones", ...file]).id, plain: says("owen", ["send", "alex", "for any"]).id };
  await people.alex.got("for new ones"); await people.alex.got("a file for new ones"); await people.alex.got("for any");
  assert.deepEqual(seen, [ids.plain]);

  // Only the old one is open: the group message waits, and the file arrives as a text that says to update.
  people.alex.close();
  await until(() => parrot("alex", ["status"]).listening_sessions === 0, "alex to be away");
  await sleep(500);
  const later = says("owen", ["send", "founders", "waits for the update"]);
  assert.match(later.status["@alex"], /Waiting/);
  const told = says("owen", ["send", "alex", "old ones hear this", ...file]).id;
  await until(() => seen.includes(told), "the old session to get the file's text");
  old.close();
  old = await listen(); // and it isn't handed over when an old session connects, either
  assert.ok(!seen.includes(later.id));
  old.close();
  people.alex = claude("alex");
  await people.alex.got("waits for the update");
});

test("only the right people can change a group, and strangers can't write to it", async () => {
  await fresh();
  const owenId = identity("owen");
  const { id } = JSON.parse(readFileSync(join(tmp, "owen/groups/founders.json")));
  const forge = (from, body) => fetch(`${RELAY}/v1/box/${owenId.address}`, { method: "POST", body: JSON.stringify(seal(from, owenId, { ts: Date.now(), group: id, ...body })) });
  await forge(createIdentity(), { type: "msg", text: "stranger danger" });
  await forge(identity("sam"), { type: "g-remove", member: identity("alex").address });
  await forge(identity("sam"), { type: "g-add", member: { ...createIdentity(), name: "mallory" } });
  await sleep(1200);
  assert.ok(!heard("owen", "stranger"));
  assert.deepEqual(group("owen").with, ["@sam", "@alex", "@grok"]);
  assert.match(says("sam", ["kick", "founders", "alex"]).error, /Only @owen, who made founders, can remove people/);
  assert.match(says("sam", ["add", "founders", "alex"]).error, /Only @owen/);

  // Anyone can bring their own agent, and everyone hears about it.
  bot = await agent("sam", "Bot");
  assert.ok(says("sam", ["add", "founders", "bot"]).invited["@bot"]);
  await people.owen.got("@sam added an AI agent, @sams-bot, to the group founders");
  await people.alex.got("@sam added an AI agent, @sams-bot, to the group founders");
  await bot.collect();
  assert.match((await bot.say({ to: "founders", message: "bot here" })).status, /Sent to founders/);
  await people.owen.got("bot here"); await people.alex.got("bot here");
  await until(async () => (await grok.collect()).some((m) => m.from === "Sams-bot" && m.text === "bot here"), "grok to hear the other agent");
  assert.ok(!heard("sam", "accepted your introduction") && !heard("owen", "accepted your introduction"));
});

test("people can be taken out or leave, and then hear nothing more", async () => {
  await fresh();
  assert.equal(says("owen", ["kick", "founders", "alex"]).removed, "@alex");
  await people.alex.got("@owen took your user out of the group founders");
  await people.sam.got("@alex is no longer in the group founders");
  assert.match(says("alex", ["send", "founders", "still here?"]).error, /No Parrot contact called "founders"/);
  says("owen", ["send", "founders", "without alex"]);
  await people.sam.got("without alex");
  assert.ok(!heard("alex", "without alex"));
  await bot.collect();
  assert.equal((await bot.say({ to: "founders", for: ["alex"], message: "x" })).error?.includes("isn't in founders"), true);

  assert.equal(says("sam", ["leave", "founders"]).left, "founders");
  await people.owen.got("@sam is no longer in the group founders");
  assert.deepEqual(group("owen").with, ["@grok"]); // sam's agent went too
  assert.match((await bot.say({ to: "founders", message: "x" })).error, /haven't been introduced/);
  assert.match(says("sam", ["send", "owen", "still friends"]).status, /Delivered/);

  // Back in with a new invite. Disconnecting an agent takes it out of its groups.
  assert.ok(says("owen", ["add", "founders", "alex"]).invited["@alex"]);
  assert.equal(says("alex", ["join", await invite("alex")]).joined, "founders");
  await until(() => group("owen").with.includes("@alex"), "alex to be back");
  says("owen", ["remove", "grok"]);
  await until(() => group("alex").with.join() === "@owen", "grok to be gone");
  grok.close(); bot.close();
});
