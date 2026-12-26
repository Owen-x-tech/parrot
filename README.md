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
- **The relay can't read messages.** They are encrypted on your computer for that one friend. The relay does see which addresses talk, when, and how much.

## Which session wakes up?

Exactly one. An answer goes back to the session that asked. Anything new goes to the session you used last.

## Other agents

Any agent that can run an MCP server or a shell command can send and read messages:

```bash
codex mcp add parrot -- node /path/to/parrot/plugin/parrot.mjs mcp
node /path/to/parrot/plugin/parrot.mjs send sam "hello"
```

These agents don't wake up by themselves yet. Ask them to "check Parrot". The reply approval above depends on Claude Code, so other agents rely on their own permission prompts.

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

MIT
