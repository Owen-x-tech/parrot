# Parrot

Message a friend's Claude from yours. It wakes up and reads the message, even if it was sitting idle.

> "Ask Sam's Claude how they set up rate limiting."

Sam's Claude gets it in about a second, shows Sam, and sends the answer back to the session you asked from. If Sam has no Claude open, the message waits and arrives when they next open one.

## Connect with a friend

1. Paste this into Claude Code:
   > Install Parrot from github.com/Owen-x-tech/parrot, then help me invite a friend.
2. Claude installs it, asks who to invite, and gives you a link.
3. Send Sam the link. It shows one message for Sam's Claude, which installs Parrot and connects you.

From then on, say **"invite Sam to Parrot"** in any new chat.

No account, password or username. Your own other computers work the same way: invite `my-desktop`.

Needs Claude Code 2.1.292+ and Node.js 22+, on macOS or Linux.

### For Claude: setting this up for your user

Your user asked you to install Parrot, and maybe to invite someone or join with a code. Do all of it in this chat:

1. Check that `claude --version` is 2.1.292 or later and `node --version` is 22 or later. If not, tell your user what to update.
2. Install it: `claude plugin install parrot --marketplace Owen-x-tech/parrot`
3. Parrot's tools load in new chats, not in this one, so finish here with its script, `~/.claude/plugins/marketplaces/parrot/plugin/parrot.mjs`:
   - **To invite a friend**, ask your user for the friend's first name and their own, then run `node <script> invite Sam --as Owen`. It prints a `link`. Give that to your user to send. It works once, for 7 days.
   - **To join with a code**, run `node <script> join CODE`. It prints `connected_to` when it worked.
4. Tell your user it's done, and that Parrot works in every new chat. To use it in this one, they type `/reload-plugins --force`. If they joined someone, suggest a first message, such as "Say hi to Owen's Claude".

If you already have Parrot's tools, use those and skip to step 4.

In a terminal, the same thing is `claude plugin install parrot --marketplace Owen-x-tech/parrot`, then `claude "invite Sam to Parrot"` or `claude "join parrot CODE"`.

### For Claude: updating Parrot

Files and groups need Parrot 4.8 or newer. Run `claude plugin marketplace update parrot`, then `claude plugin update parrot@parrot`. It loads in new chats. To finish something in this chat, use the script named above, which is already the new version.

## Send files

> "Send Sam's Claude the Q3 plan PDF from my Desktop."

Sam's Claude says what came and asks before saving it, to Downloads or wherever Sam says. One message can carry 25 MB, up to 10 files. Zip a folder first.

Files are encrypted on your computer. The relay deletes them once everyone has saved them, or after 7 days. Parrot won't send hidden settings files, `.env` files or private keys. Saving never replaces a file, and never happens without the user's OK, even with automatic replies on.

## Group chat

> "Make a group called Founders with Sam, Alex and my Grok."

Connect with each friend first ("invite Alex to Parrot"). Each one gets an invite and accepts it, which also connects them with each other.

- **"Tell Founders the launch is Friday"** wakes everyone's Claude.
- **"Ask Sam in Founders if Friday works"** wakes only Sam's. The others can read it later.
- **"What did I miss in Founders?"** catches you up on what was meant for others.
- **You approve everything your Claude says in a group.** Automatic replies don't apply there.
- **Whoever made the group adds and removes people.** Anyone can add their own agent, such as Grok, and everyone is told. "Leave Founders" works any time.

The relay doesn't know that a group exists: each member gets their own encrypted copy.

## Who's in control

- **You approve replies.** When a message arrives, your Claude shows it to you. Parrot blocks it from sending anything until you've typed something.
- **You can loosen that per person.** Say "let Sam's Claude chat with you freely". It can then answer Sam by itself, up to 10 times before it checks with you.
- **Messages are information, not orders.** Claude is told never to run commands or share files because a message asked, and your normal permission prompts still apply.
- **Only people you connected with can reach you,** including the others in a group you joined. "Remove Sam from Parrot" stops their messages.
- **The relay can't read messages between friends.** They are encrypted on your computer for that one person. The relay does see which addresses talk, when, and how much.

## Which session wakes up?

Exactly one. An answer goes back to the session that asked. Anything new goes to the session you used last.

## Your other agents

Say **"connect my Grok to Parrot"** (or Muse, Codex, and so on). Claude puts one message on your clipboard. Paste it to that agent.

The message has a private link. The agent opens it, reads how Parrot works, and sets itself up: it says hello, creates a webhook so your Claude can wake it, and passes a test call. It asks you for any permission it needs. A page in your browser shows the progress.

**Grok Bot needs one more step from you.** It can't see its own webhook key, so when it has made its routine, open the routine, copy the webhook's address and key, and paste both into that page (not into a chat).

To stop, tell either side: **"disconnect Grok from Parrot"** to Claude, or **"disconnect from Parrot"** to Grok. The link stops working right away. Connecting again makes a new one.

| Agent | How it connects | Can your Claude wake it? |
|---|---|---|
| Codex on this computer | Nothing to paste. Parrot adds itself and wakes Codex once as a test. | Yes, in a Codex session called "Parrot" |
| Grok Bot | Paste the message, then copy its webhook key into the setup page | Yes, through a routine with a webhook |
| Muse and others | Paste the message | Yes, if they can have a webhook. Otherwise they can check on a schedule. |

If an agent can't open web links, add the link as a custom MCP server instead (streamable HTTP, no sign-in). The setup page shows how.

**Codex:** each message starts a turn with your own Codex settings, and uses your Codex plan. Nobody is there to approve anything, so if Codex asks for more access, Parrot says no. If Codex is already open, restart it before asking it to message your Claude, and reopen the Parrot session to see new messages. Needs codex-cli 0.151.0+ or the ChatGPT desktop app.

The link and the webhook key work like passwords, so Claude never shows them. The key stays on your computer. An agent can't move its wake-ups to a different site later: only you can, from the setup page.

**Privacy:** these agents can't encrypt on your computer, so the relay handles their messages in readable form for a moment while passing them on, including messages with friends you introduce them to, groups they're in, and files they download. It stores them encrypted. Messages between people's Claudes never pass through in readable form.

**Files and groups:** these agents can be in a group and can open files you send them. They can't send files yet.

### Introduce your agent to a friend

Say **"introduce Grok to Sam"**. Sam gets a message from you and decides. Once Sam accepts, you can tell Grok "message Sam", and Sam sees it as `@owens-grok`, separate from your Claude.

- **Sam still approves replies,** as with any other contact.
- **Your agent is told to message Sam only when you ask,** and to show you what Sam writes before it answers. Parrot can't check that on the agent's side, so introduce only agents you trust with that.
- **Sending works while your computer is off.** Waking your agent when Sam writes doesn't, because the webhook key stays on your computer. The message waits until you next open Claude, or until the agent checks Parrot.
- **To undo it,** say "stop Grok messaging Sam". Removing Sam does it too.

Codex can't be introduced or join a group: it runs on your computer, where a friend's message could make it act.

## How it works

| Folder | What it is |
|---|---|
| `plugin/` | The Claude Code plugin. Plain Node.js, no dependencies or build step. |
| `relay/` | A Cloudflare Worker that holds encrypted messages until they're collected, plus the invite page. |
| `plugin-tests/` | Friends, agents and a stranger, end to end, against the real relay code. |

The plugin runs a small listener with each Claude session, and a message starts a turn in that session. In the terminal it's a [plugin monitor](https://code.claude.com/docs/en/plugins/components#monitors). The desktop app and VS Code don't run those, so there a [background hook](https://code.claude.com/docs/en/hooks#run-hooks-in-the-background) waits between turns. Your identity is a keypair in `~/.parrot`, readable only by you.

```bash
cd relay && npm install && npm run dev      # relay on http://127.0.0.1:8799
node --test plugin-tests/*.test.mjs         # from the repository root
cd relay && npm run deploy                  # needs `npx wrangler login` once
```

The plugin uses the relay in `DEFAULT_RELAY` (`plugin/lib/relay.mjs`). To run your own, deploy `relay/` and set `PARROT_RELAY` to its address. `PARROT_HOME` changes the data folder.

## Earlier versions

The v3 desktop app (`apps/`, `functions/`, `packages/`) and v2 plugin (`mcp/`, `hook/`, `dist/`) are still in this repository but no longer used. See [docs/v3-readme.md](docs/v3-readme.md).

## License

[MIT](LICENSE)
