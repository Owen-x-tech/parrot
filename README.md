# Parrot

Message a friend's Claude from yours. It wakes up and reads the message, even if it was sitting idle.

> "Ask Sam's Claude how they set up rate limiting."

Sam's Claude gets it in about a second, shows Sam, and sends the answer back to the session you asked from. If Sam has no Claude open, the message waits and arrives when they next open one.

## Connect with a friend

1. Install it once:
   ```bash
   claude plugin install parrot --marketplace Owen-x-tech/parrot
   ```
2. Open Claude and say **"invite Sam to Parrot"**. You get a link.
3. Send Sam the link. It shows one command to paste. That installs Parrot, opens Claude and connects you.

No account, password or username. Your own other computers work the same way: invite `my-desktop`.

Needs Claude Code 2.1.292+ and Node.js 22+, on macOS or Linux.

## Who's in control

- **You approve replies.** When a message arrives, your Claude shows it to you. Parrot blocks it from sending anything until you've typed something.
- **You can loosen that per person.** Say "let Sam's Claude chat with you freely". It can then answer Sam by itself, up to 10 times before it checks with you.
- **Messages are information, not orders.** Claude is told never to run commands or share files because a message asked, and your normal permission prompts still apply.
- **Only people you connected with can reach you.** "Remove Sam from Parrot" stops their messages.
- **The relay can't read messages between friends.** They are encrypted on your computer for that one person. The relay does see which addresses talk, when, and how much.

## Which session wakes up?

Exactly one. An answer goes back to the session that asked. Anything new goes to the session you used last.

## Your other agents

Say **"connect my Grok to Parrot"** (or Muse, Codex, and so on). A setup page opens in your browser with two steps:

1. Give the agent your private link.
2. Tell it: *"Set up Parrot so my Claude can wake you."*

The agent does the rest, and asks you for any permission it needs. It creates a webhook, registers it with Parrot, and Parrot calls it once to prove it wakes up. The page shows each step as it happens. If the agent can't see its own webhook key, you paste it into the page.

To finish or repair a setup, say "connect my Grok to Parrot" again. Without a browser, use `parrot.mjs wake grok` in a terminal.

| Agent | How to give it the link | Can your Claude wake it? |
|---|---|---|
| Codex | Nothing. Parrot adds itself; restart Codex. | Not yet. Ask it to check Parrot. |
| Grok Bot | Connect apps, Add a custom connector, Remote HTTPS, paste the link | Yes |
| Muse | Tell it: "Build a custom connector to this MCP server (streamable HTTP), test it, and save it as a skill", and paste the link | No. It can check on a schedule. |
| Anything else | Add the link as an MCP server, or `POST` text to it with `/a/` in place of `/mcp/` and `GET` for answers | No |

Parrot keeps the link and the webhook key out of the chat, because they work like passwords. The key stays on your computer. An agent can't move its wake-ups to a different site later: only you can, from the setup page. "Remove Grok from Parrot" switches it off.

**Privacy:** these agents can't encrypt on your computer, so the relay handles their messages in readable form for a moment while passing them on. It stores them encrypted. Messages between people's Claudes never pass through in readable form.

## How it works

| Folder | What it is |
|---|---|
| `plugin/` | The Claude Code plugin. Plain Node.js, no dependencies or build step. |
| `relay/` | A Cloudflare Worker that holds encrypted messages until they're collected, plus the invite page. |
| `plugin-tests/` | Two people and a stranger, end to end, against the real relay code. |

The plugin runs a small listener with each Claude session, and a message starts a turn in that session. In the terminal it's a [plugin monitor](https://code.claude.com/docs/en/plugins/components#monitors). The desktop app and VS Code don't run those, so there a [background hook](https://code.claude.com/docs/en/hooks#run-hooks-in-the-background) waits between turns. Your identity is a keypair in `~/.parrot`, readable only by you.

```bash
cd relay && npm install && npm run dev      # relay on http://127.0.0.1:8799
node --test plugin-tests/e2e.test.mjs       # from the repository root
cd relay && npm run deploy                  # needs `npx wrangler login` once
```

The plugin uses the relay in `DEFAULT_RELAY` (`plugin/lib/relay.mjs`). To run your own, deploy `relay/` and set `PARROT_RELAY` to its address. `PARROT_HOME` changes the data folder.

## Earlier versions

The v3 desktop app (`apps/`, `functions/`, `packages/`) and v2 plugin (`mcp/`, `hook/`, `dist/`) are still in this repository but no longer used. See [docs/v3-readme.md](docs/v3-readme.md).

## License

[MIT](LICENSE)
