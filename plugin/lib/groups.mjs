// A group is a list of people that each member keeps. A message goes to each of them separately, encrypted for that one
// person, so the relay never learns that a group exists. Whoever made the group decides who's in it. Everyone can add and
// remove their own agents.
import { me, need, nice, post, requireHuman, send } from "./actions.mjs";
import { addressOf, inviteId, newId, newInviteCode, sealInvite } from "./crypto.mjs";
import { call } from "./relay.mjs";
import * as store from "./store.mjs";

const MAX_MEMBERS = 20;
const UPDATE = "claude plugin marketplace update parrot && claude plugin update parrot@parrot";

const inGroup = (g, address) => g.members.find((m) => m.address === address);
const others = (g, self) => g.members.filter((m) => m.address !== self.address);
export const nameOf = (m) => store.contactByAddress(m.address)?.name ?? m.name;
const names = (list) => list.map((m) => `@${nameOf(m)}`).join(", ") || "nobody else";
// Members that can be written to: they joined, and the user hasn't removed them as a contact.
export const reachable = (g, self) => others(g, self).filter((m) => m.joined).map((m) => store.contactByAddress(m.address)).filter(Boolean);

export function needGroup(name) {
  const g = store.group(name);
  if (g) return g;
  const all = store.groups().map((x) => x.name).join(", ");
  throw new Error(`No group called "${name}". ${all ? `Groups: ${all}.` : "There are no groups yet."}`);
}
export function member(g, self, name) {
  const wanted = store.cleanName(name);
  const m = others(g, self).find((x) => nameOf(x) === wanted) ?? others(g, self).find((x) => x.name === wanted);
  if (!m) throw new Error(`@${wanted} isn't in ${g.name}. In it: ${names(others(g, self))}.`);
  return m;
}

// What others need to know about a member to write to them.
function card(self, m) {
  if (m.address === self.address) return { name: self.name, address: self.address, signPub: self.signPub, boxPub: self.boxPub, joined: true };
  const c = store.contactByAddress(m.address);
  return c && { name: m.name, address: c.address, signPub: c.signPub, boxPub: c.boxPub, of: c.agent ? self.address : c.of, joined: m.joined };
}
const cards = (self, g) => g.members.map((m) => card(self, m)).filter(Boolean);

// Being in a group together makes two people contacts.
function meet(c) {
  if (typeof c?.name !== "string" || typeof c.boxPub !== "string" || typeof c.signPub !== "string" || addressOf(c.signPub) !== c.address) return null;
  if (!store.contactByAddress(c.address)) store.saveContact({ name: store.freeName(c.name), address: c.address, signPub: c.signPub, boxPub: c.boxPub, replies: "ask", ...(c.of && { of: String(c.of) }), addedAt: Date.now() });
  return { address: c.address, name: store.cleanName(c.name), joined: Boolean(c.joined || c.of), ...(c.of && { of: String(c.of) }) };
}

const tellAll = (self, g, body, except = []) => Promise.allSettled(reachable(g, self).filter((c) => !except.includes(c.address))
  .map((c) => post(self, c, { ...body, group: g.id }, { quiet: true })));

// The user's own agents can't keep the list themselves, so the relay holds it for them, encrypted with their link.
async function syncAgents(self, id) {
  const g = store.groupById(id);
  for (const m of g?.members ?? []) {
    const bot = store.contactByAddress(m.address);
    const secret = bot?.agent && store.linkSecret(bot.name);
    if (!secret) continue;
    const rest = others(g, self).filter((x) => x !== m).map((x) => store.contactByAddress(x.address)).filter(Boolean);
    const known = new Set(bot.knows ?? []);
    for (const c of rest) {
      if (known.has(c.address)) continue;
      await call("PUT", `/v1/agent/${bot.agent}/friends/${c.address}`, sealInvite(secret, { name: c.name, address: c.address, signPub: c.signPub, boxPub: c.boxPub, of: c.agent ? self.address : c.of }), secret);
      known.add(c.address);
    }
    store.saveContact({ ...need(bot.name), knows: [...known] });
    const joined = g.members.filter((x) => x.joined && x !== m).map((x) => x.address);
    await call("PUT", `/v1/agent/${bot.agent}/groups/${g.id}`, sealInvite(secret, { id: g.id, name: g.name, members: joined }), secret);
  }
}
async function takeOut(bot, g) {
  const secret = store.linkSecret(bot.name);
  if (secret) await call("DELETE", `/v1/agent/${bot.agent}/groups/${g.id}`, undefined, secret);
}

const READABLE = "An AI agent that isn't a Claude is in this group, so its messages are readable on Parrot's server for a moment as they pass through.";

function check(c) {
  if (c.of) throw new Error(`@${c.name} is a friend's agent. Only that friend can add it.`);
  if (c.wake?.codex || (c.agent && /codex/.test(c.name))) throw new Error("Codex runs on this computer, so a friend's message could make it act here. It can't join a group.");
  return c;
}

async function admit(self, id, people, pid) {
  const status = {};
  const fresh = [];
  store.updateGroup(id, (g) => {
    for (const c of people) {
      const m = inGroup(g, c.address);
      if (m?.joined) throw new Error(`@${c.name} is already in ${g.name}.`);
      if (!m) { g.members.push({ address: c.address, name: c.agent ? store.cleanName(`${self.name}s-${c.name}`) : c.name, joined: Boolean(c.agent), ...(c.agent && { of: self.address }) }); fresh.push(c.address); }
    }
    if (g.members.length > MAX_MEMBERS) throw new Error(`A group can have ${MAX_MEMBERS} members at most.`);
  });
  await syncAgents(self, id);
  const g = store.groupById(id);
  for (const address of fresh) await tellAll(self, g, { type: "g-add", member: card(self, inGroup(g, address)) }, fresh);
  const label = nice(g.name);
  for (const c of people) {
    const rest = g.members.filter((m) => m.address !== c.address && m.address !== self.address);
    const who = rest.map((m) => (m.of ? `@${m.name} (an AI agent)` : nice(m.name))).join(", ");
    if (c.agent) {
      status[`@${c.name}`] = (await send({ to: c.name, message: `You're now in the group ${label}${who ? `, with ${who}` : ""}. To write there, add "to": "${g.name}". Everyone in it can read what you write. Save that with your Parrot notes. Nothing needs an answer now.` }, pid)).status;
      continue;
    }
    const code = newInviteCode();
    // Versions before 4.8 can't join groups. The odd "from" makes them refuse the code instead of using it up.
    await call("PUT", `/v1/invite/${inviteId(code)}`, sealInvite(code, { from: { address: "a group", signPub: "" }, group: { id: g.id, name: g.name, by: self.address, members: cards(self, g) } }));
    status[`@${c.name}`] = (await send({ to: c.name, message: `${nice(self.name)} invites you to the group ${label} on Parrot${who ? `, with ${who}` : ""}. This needs Parrot 4.8. If yours is older, update it first (${UPDATE}) and open a new chat. Then, to join, tell your Claude: join parrot ${code}\n\nJoining also connects you with the others in it. The code works for 7 days.${g.members.some((m) => m.of) ? ` ${READABLE}` : ""}` }, pid)).status;
  }
  return status;
}

export async function createGroup({ name, members }, pid) {
  requireHuman(pid);
  const self = me();
  const wanted = store.cleanName(name);
  if (!wanted) throw new Error("What should the group be called?");
  if (store.contact(wanted) || store.group(wanted)) throw new Error(`You already have a contact or group called ${wanted}. Pick another name.`);
  const people = [...new Map([].concat(members ?? []).map((n) => check(need(n))).map((c) => [c.address, c])).values()];
  if (!people.length) throw new Error("Who should be in it? Name at least one contact.");
  if (people.length >= MAX_MEMBERS) throw new Error(`A group can have ${MAX_MEMBERS} members at most.`);
  const g = { id: newId(), name: wanted, by: self.address, createdAt: Date.now(), seenAt: Date.now(), members: [{ address: self.address, name: self.name, joined: true }] };
  await call("GET", "/v1/health"); // no half-made group when offline
  store.saveGroup(g);
  return { group: wanted, invited: await admit(self, g.id, people, pid), note: "Friends are in once they accept. Parrot tells you when they do. Until then, messages to the group don't reach them." };
}

export async function changeGroup({ group, add, remove, leave }, pid) {
  requireHuman(pid);
  const self = me();
  const g = needGroup(group);
  const mine = g.by === self.address;
  const owner = inGroup(g, g.by);
  const refuse = (what) => { throw new Error(`Only ${owner ? `@${nameOf(owner)}, who made ${g.name},` : `whoever made ${g.name}`} can ${what} people. You can ${what} your own agents.`); };
  if (leave) {
    await tellAll(self, g, { type: "g-remove", member: self.address });
    for (const m of g.members) { const c = store.contactByAddress(m.address); if (c?.agent) await takeOut(c, g); }
    store.removeGroup(g.name);
    return { left: g.name, note: "You won't see its messages any more. You're still connected with the people in it." };
  }
  const result = { group: g.name };
  if (remove) {
    const m = member(g, self, remove);
    if (!mine && !store.contactByAddress(m.address)?.agent) refuse("remove");
    await dropMember(self, g, m.address);
    result.removed = `@${nameOf(m)}`;
  }
  if (add) {
    const people = [].concat(add).map((n) => check(need(n)));
    if (!mine && people.some((c) => !c.agent)) refuse("add");
    result.invited = await admit(self, g.id, people, pid);
  }
  if (!add && !remove) throw new Error("Say who to add or remove, or that your user wants to leave.");
  return result;
}

// Also used when an agent is disconnected, because then it's out of every group.
export async function dropMember(self, g, address) {
  await tellAll(self, g, { type: "g-remove", member: address });
  const c = store.contactByAddress(address);
  if (c?.agent) await takeOut(c, g);
  store.updateGroup(g.id, (now) => { now.members = now.members.filter((m) => m.address !== address && m.of !== address); });
  await syncAgents(self, g.id);
}
export const groupsWith = (address) => store.groups().filter((g) => inGroup(g, address));

export async function joinGroup(invited, secret) {
  const self = me();
  const by = store.contactByAddress(invited.by);
  if (!by || !Array.isArray(invited.members) || !/^[\w-]{16}$/.test(invited.id)) throw new Error("That group invite is from someone you're not connected with.");
  if (!invited.members.some((m) => m.address === self.address)) throw new Error("That group invite is for someone else.");
  const old = store.groupById(invited.id);
  const members = invited.members.map((m) => (m.address === self.address ? { address: m.address, name: store.cleanName(m.name), joined: true } : meet(m))).filter(Boolean);
  const g = { ...(old ?? { id: invited.id, name: store.freeName(invited.name), createdAt: Date.now(), seenAt: Date.now() }), by: invited.by, members };
  store.saveGroup(g);
  // The first message to an agent is what makes it accept answers from us, so everyone gets this.
  await Promise.allSettled(others(g, self).map((m) => post(self, store.contactByAddress(m.address), { type: "g-join", group: g.id }, { quiet: true })));
  await call("DELETE", `/v1/invite/${inviteId(secret)}`).catch(() => {});
  return { joined: g.name, with: names(others(g, self)), try: `Tell ${g.name} hi`, ...(members.some((m) => m.of) && { note: READABLE }) };
}

// Something changed in a group. Returns what the user should hear about, or null.
export async function groupEvent(self, from, body) {
  const g = store.groupById(body.group);
  const sender = g && inGroup(g, from.address);
  const quietly = (work) => work.catch(() => {}); // offline: the next change to the group catches up
  // Someone used an old invite after they were taken out.
  if (g && !sender && body.type === "g-join" && g.by === self.address) await quietly(post(self, from, { type: "g-remove", group: g.id, member: from.address }, { quiet: true }));
  if (!sender) return null;
  const who = nameOf(sender);
  const greet = (m) => quietly(post(self, store.contactByAddress(m.address), { type: "g-join", group: g.id }, { quiet: true }));

  if (body.type === "g-join") {
    const fresh = !sender.joined;
    store.updateGroup(g.id, (now) => { inGroup(now, from.address).joined = true; });
    // They may have missed who else is in it since they were invited.
    await quietly(post(self, from, { type: "g-here", group: g.id, ...(g.by === self.address && { members: cards(self, store.groupById(g.id)) }) }, { quiet: true }));
    await quietly(syncAgents(self, g.id));
    return fresh ? { type: "g-joined", group: g.name, contact: who } : null;
  }
  if (body.type === "g-here") {
    const list = from.address === g.by && Array.isArray(body.members) ? body.members.slice(0, MAX_MEMBERS).filter((m) => m?.address !== self.address).map(meet).filter(Boolean) : null;
    const fresh = [];
    store.updateGroup(g.id, (now) => {
      inGroup(now, from.address).joined = true;
      if (!list) return;
      now.members = now.members.filter((m) => m.address === self.address || m.of === self.address || list.some((x) => x.address === m.address));
      for (const m of list) { const known = inGroup(now, m.address); if (known) known.joined ||= m.joined; else { now.members.push(m); fresh.push(m); } }
    });
    for (const m of fresh) if (m.of) await greet(m);
    await quietly(syncAgents(self, g.id));
    return null;
  }
  if (body.type === "g-add") {
    const c = body.member;
    if (from.address !== g.by && c?.of !== from.address) return null;
    if (g.members.length >= MAX_MEMBERS || inGroup(g, c?.address)) return null;
    const m = meet(c);
    if (!m) return null;
    store.updateGroup(g.id, (now) => { if (!inGroup(now, m.address)) now.members.push(m); });
    await quietly(syncAgents(self, g.id));
    if (!m.of) return null; // a person: we hear about them when they join
    await greet(m);
    return { type: "g-added", group: g.name, contact: who, agent: nameOf(m) };
  }
  if (body.type === "g-remove") {
    const gone = inGroup(g, body.member);
    if (!gone || (from.address !== gone.address && from.address !== g.by && gone.of !== from.address)) return null;
    if (gone.address === self.address) {
      for (const m of g.members) { const c = store.contactByAddress(m.address); if (c?.agent) await quietly(takeOut(c, g)); }
      store.removeGroup(g.name);
      return { type: "g-out", group: g.name, contact: who };
    }
    const name = nameOf(gone);
    store.updateGroup(g.id, (now) => { now.members = now.members.filter((m) => m.address !== gone.address && m.of !== gone.address); });
    await quietly(syncAgents(self, g.id));
    return { type: "g-left", group: g.name, contact: name };
  }
  return null;
}
