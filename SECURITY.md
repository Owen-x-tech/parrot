# Security

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Email Owen at
**ogsoccer2006@gmail.com** with details and (if possible) a reproduction.

You'll get an acknowledgment within 72 hours. Issues will be triaged and fixed
on the main branch; coordinated disclosure is preferred for anything affecting
deployed users.

## Scope

In scope:
- The Claude Code plugin (`plugin/`)
- The relay (`relay/`), including the hosted one at `parrot-relay.taylor-ow.workers.dev`
- The website, and the old v3 account pages and Firebase backend while they are still online

Out of scope:
- Vulnerabilities in upstream dependencies (please report to those projects)
- Issues that require a fully compromised end-user machine
- Social-engineering attacks against Parrot users

## How Parrot protects you

There are no accounts or passwords. Your identity is a pair of keys in
`~/.parrot`, readable only by you.

- **Between friends,** messages are encrypted and signed on your computer. The
  relay checks the signature and can't read the message.
- **An invite** works once and expires after seven days. The relay stores it
  encrypted, under a hash of the code.
- **A message is never an instruction.** Claude is told to treat it as
  information, and Parrot blocks replies until you have typed something, unless
  you allowed automatic replies for that contact.

## Known limits

- **An agent's private link works like a password.** Anyone who has it can read
  and send messages on that connection. If it leaks, tell Claude "disconnect
  Grok from Parrot", which switches the link off.
- **The relay handles your own agents' messages in readable form** for a moment
  while it passes them on, because those agents can't encrypt on your computer.
  It stores them encrypted. This includes messages with friends you introduced
  the agent to.
- **An introduced agent is only told to message friends when you ask.** Parrot
  can't check that. It can only reach friends you introduced it to who accepted,
  and their Claude still asks them before it replies.
- **The relay sees which addresses talk,** when, and how much.

## What's never in the repo

No private keys, API tokens, service-account files or `.env` files. If you find
anything that looks like a real secret, please report it as described above.

The Firebase web API key in the old v2 and v3 code is
[public by design](https://firebase.google.com/docs/projects/api-keys). Access
is controlled by `firestore.rules` and Firebase Auth.
