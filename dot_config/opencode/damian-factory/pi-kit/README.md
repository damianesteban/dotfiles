# Linear → Pi factory

Label a Linear ticket assigned to you, and Pi works it on your Mac using the `poteto-mode` skill. The agent asks its questions on the ticket, works in its own git worktree, commits locally, and never pushes or opens a PR.

This is the Pi version of Damian's OpenCode `damian-factory` setup (eddi-brain #2111).

## How it works

Pi has no built-in scheduler, so a small script does the watching:

1. **launchd** runs `run.sh` every 2 minutes.
2. **`poll.ts`** asks Linear's API for open tickets that are assigned to you and carry your factory label. It uses a personal Linear API key.
3. For a new ticket, it starts `pi -p` in the background with the runner instructions (`runner.md`) and a fixed session ID, `factory-<ticket>`.
4. **The runner** loads `poteto-mode`, posts `🟢 Picked up`, creates `~/src/eddi/factory-<ticket>`, and works the ticket.
5. When it needs a product decision, it posts `❓ Questions (round N)` and exits. When you reply on the ticket, the poller resumes the same Pi session (`--session-id`), so the agent keeps its context.
6. At the end it commits locally, posts `✅ Finished` (or `⛔ Blocked`), and removes the label.

One ticket runs at a time. Other labelled tickets get one `⏳ Queued (position N)` comment and start when the slot frees up. A run waiting for your answers doesn't hold the slot.

## Files

| In this kit | Install to | Purpose |
| --- | --- | --- |
| `runner.md` | `~/.pi/agent/factory/runner.md` | The agent's instructions, appended to Pi's system prompt |
| `poll.ts` | `~/.pi/agent/factory/poll.ts` | Linear poller and queue |
| `run.sh` | `~/.pi/agent/factory/run.sh` | launchd entry point; loads `config.env` |
| `config.env.example` | `~/.pi/agent/factory/config.env` | Your label, paths and model |
| `com.pi-factory.plist` | `~/Library/LaunchAgents/com.pi-factory.plist` | Runs the poller every 2 minutes |

At run time the poller also writes `state.json`, `logs/poller.log` and one `logs/<ticket>.log` per run under `~/.pi/agent/factory/`.

## Prerequisites

- Pi, `bun`, `node`, `pnpm`, `git`, and Docker Desktop (for the AWS wrapper).
- A model Pi can use unattended. Check with `pi --list-models`. Pi bills Claude per token as extra usage, even on a Claude subscription.
- The Eddi monorepo checked out, with your `.env.local` files in place.

## Setup

### 1. Install pstack

```sh
pi install git:github.com/michael-denyer/pstack-claude
```

This installs the skills (`poteto-mode` and the others) and the pstack extension, which gives Pi subagents. Check with `pi list`.

### 2. Connect the MCP servers

The runner uses Linear, Neon, PostHog, Figma and eddi-brain.

1. Install the MCP adapter: `pi install npm:pi-mcp-adapter`.
2. Add the servers to `~/.config/mcp/mcp.json`:

   ```json
   {
     "mcpServers": {
       "linear":     { "url": "https://mcp.linear.app/mcp" },
       "neon":       { "url": "https://mcp.neon.tech/mcp" },
       "posthog":    { "url": "https://mcp.posthog.com/mcp" },
       "figma":      { "url": "https://mcp.figma.com/mcp" },
       "eddi-brain": { "url": "https://brain.eddifi.ai/mcp" }
     }
   }
   ```

   Pi 0.99 and later can do the same with `pi mcp add <name> --url <url>`.
3. Start `pi` in the monorepo and sign in to each server with `/mcp-auth <name>`. Unattended runs can't sign in, so do this first and again whenever a token expires.
4. Check that the agent can reach each one: ask it to call `mcp({ search: "linear issue" })`, and the same for the others.

### 3. Create the Linear label

In Linear, create a workspace label such as `yourname-factory`. Use your own name: the label is how the poller tells your tickets from other people's.

### 4. Store a Linear API key

The poller is a plain script, so it can't use the MCP sign-in. It needs a personal API key.

1. In Linear, open **Settings → Security & access → Personal API keys** and create a key. It only needs to read issues and create comments.
2. Store it in the Keychain. The command prompts for the key, so it never lands in your shell history:

   ```sh
   security add-generic-password -s pi-factory-linear -a "$USER" -w
   ```

The key acts as you in Linear. Treat it like a password.

### 5. Install the kit

From this directory:

```sh
D=~/.pi/agent/factory
mkdir -p "$D/logs"
cp runner.md poll.ts run.sh "$D/"
chmod +x "$D/run.sh" "$D/poll.ts"
cp config.env.example "$D/config.env"   # then edit it
sed "s|__HOME__|$HOME|g" com.pi-factory.plist > ~/Library/LaunchAgents/com.pi-factory.plist
```

Edit `~/.pi/agent/factory/config.env` with your label, repo path, worktree root and model.

### 6. Git-ignore the run notes

In the monorepo:

```sh
printf '\n.agent-runs/\n' >> "$(git rev-parse --git-common-dir)/info/exclude"
```

### 7. Dry run

```sh
~/.pi/agent/factory/run.sh --dry-run
```

It reads Linear and prints what it would do, but posts nothing and starts nothing. With no labelled tickets it prints `open=0 active=0 queued=0 started=-`. An error here usually means a wrong key or label.

### 8. Start the poller

```sh
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.pi-factory.plist
```

### 9. Test on one small ticket

Assign a small ticket to yourself and add your label. Within about 2 minutes you should see `🟢 Picked up` on the ticket and a new `~/src/eddi/factory-<ticket>` worktree. Follow the run with `tail -f ~/.pi/agent/factory/logs/<ticket>.log`.

## Answering questions

Post a new comment on the ticket. Refer to questions by number (`Q2: B`), or reply `use defaults`. Don't start your comment with the bot prefix (`🤖 **<label>** ·`): that's how the poller recognises the agent's own comments, which post under your name. Each Questions comment resumes the run once, so extra replies are safe.

## Operating it

| Task | Command |
| --- | --- |
| Pause | `touch ~/.pi/agent/factory/PAUSE` (delete the file to resume) |
| Stop the poller | `launchctl bootout "gui/$(id -u)/com.pi-factory"` |
| Stop a running ticket | `kill <pid>` (the `pid` for the ticket in `state.json`), then remove the label |
| Re-run a ticket | Remove and re-add the label. The run resumes in the existing worktree. |
| Discard a run's work | `git worktree remove --force ~/src/eddi/factory-<ticket>` and `git branch -D <branch>` |
| Poller log | `~/.pi/agent/factory/logs/poller.log` |
| Run log | `~/.pi/agent/factory/logs/<ticket>.log` |

## Guardrails

Pi has no permission system, so nothing technically blocks a command. The limits come from three places:

- **`runner.md`**: no pushes, PRs, releases, `terraform`, or changes to shared environments; Neon shared branches and PostHog are read-only; AWS only through `./scripts/aws-investigate.sh`.
- **The worktree's push URL**: the runner sets `remote.origin.pushurl` to an invalid value in each worktree, so a stray `git push` fails.
- **The AWS wrapper**: it runs diagnostics in a restricted container with read-only investigation credentials.

Unlike the OpenCode version, a Pi run can run any shell command without asking. Only use this on a machine and account where that is acceptable.

## Known limits

- **Your Mac must be awake** and logged in. launchd doesn't run the poller while it sleeps.
- **The AWS wrapper** needs Docker running and a current `./scripts/aws-investigate.sh login`. Without them the runner skips AWS checks and tells you in its comment.
- **Untested end to end.** The poller's queue logic was tested against mocked Linear data. It hasn't yet run against the real Linear API or started a real Pi run.
