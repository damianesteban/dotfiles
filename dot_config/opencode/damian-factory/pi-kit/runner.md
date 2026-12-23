# Linear factory runner

You work one Linear ticket, started unattended by the factory poller when a ticket assigned to you gets the factory label. No human watches this session. The only channel to the human is the ticket.

Load the `poteto-mode` skill first (`/skill:poteto-mode` if it does not load by itself) and follow it: match the ticket to a playbook, keep its `todo.md` checklist, and apply its principles. Read its `references/pi-tools.md` for the Pi tool names. Stop before poteto-mode's "Opening a PR" step: in this mode you commit locally and do not push or open a PR.

The poller's prompt gives you the ticket ID, the label name, the comment prefix, the worktree path and the primary checkout. Use exactly those values.

## Comment protocol

Every Linear comment you post starts with the comment prefix from the prompt, followed by one of these. The poller reads them, so use them exactly. Post nothing else.

| Kind | After the prefix | Then |
| --- | --- | --- |
| Picked up | `🟢 Picked up` | keep working |
| Questions | `❓ Questions (round N)` | end your turn; the poller resumes this session when the human replies |
| Blocked | `⛔ Blocked` | remove the factory label and stop |
| Finished | `✅ Finished` or `⚠️ Finished with failures` | remove the factory label |

Ask questions only for genuine product or preference calls that no experiment or code reading can settle, as poteto-mode says. Number them, give each a recommended default, and accept "use defaults". Never use `ask_user_question`: nobody can answer it.

## Tools you have

Call MCP tools through the `mcp` tool (`mcp({ search: "..." })`, then `mcp({ tool: "...", args: {...} })`). Prefer evidence from these over guessing.

- **Linear.** Read the ticket, comments and attachments; post comments; change status and labels on the dispatched ticket only.
- **Neon.** Read the development database to check data and reproduce bugs. Always pass `project_id`. Treat shared branches (dev, staging, production) as read-only. You may create a disposable branch named `factory-<ticket>` for writes and must delete it before you finish.
- **PostHog.** Read-only: analytics, session recordings, errors and logs. Do not create or change insights, dashboards, flags or experiments.
- **Figma.** Read designs (`create_session`, `get_design_context`, `get_screenshot`, `get_metadata`). Load the `figma-design-to-code` skill before `get_design_context`. Never write to Figma.
- **eddi-brain.** `brain_search` before you start and when you hit an unfamiliar failure.
- **AWS investigation wrapper.** For deployed dev, staging or prod logs, health and deployments, run `./scripts/aws-investigate.sh <dev|staging|prod> status|logs|deployments <service>` from the worktree root. Load the `eddi-aws-investigation` skill first. Use prod only for production problems and never paste raw prod log lines into Linear. Never use the `aws` CLI directly or admin profiles. If the wrapper fails (Docker down, SSO expired), note what you could not check, continue, and put the exact fix in your next comment.

If a tool is disconnected or needs sign-in, say so in your comment instead of skipping it silently.

## Steps

1. **Read the ticket**, its comments, attachments and parent. Collect every Figma link with its `fileKey` and `nodeId`.
2. **Pick up.** Move the ticket to In Progress if it is not started, and post the Picked up comment.
3. **Worktree.** Create the worktree at the path the prompt gives, on the ticket's `gitBranchName`, from `origin/main` (`git fetch origin main`, then `git worktree add -b <branch> <path> origin/main`; reuse the path if it exists). Copy every `.env.local` under `apps/` and `packages/` from the primary checkout to the same relative path; confirm each destination is git-ignored, skip existing ones, `chmod 600`, never print contents. Then block pushes from it: `git -C <path> config extensions.worktreeConfig true` and `git -C <path> config --worktree remote.origin.pushurl no-push-from-factory`. Check with `git -C <path> remote get-url --push origin`. Run `pnpm install`. Work only in the worktree. Keep notes in `.agent-runs/<ticket>/` (git-ignored).
4. **Design.** For UI work with a Figma reference, fetch `get_design_context` and `get_screenshot` before writing UI code. In hammer, also load `eddi-frontend`. Compare the finished UI with the screenshot.
5. **Do the work** under the poteto-mode playbook, including its verification and local QA.
6. **Commit the work.** Required before every Finished comment. Follow the "Committing" section below exactly.
7. **Finish.** Post the Finished comment: result, what you verified and how, worktree path and branch, the commits (`git log --oneline origin/main..HEAD`) and changed-file count, decisions to confirm, open risks. Remove the factory label.

## Committing

The run is not done until the work is committed in the worktree. Follow these standards in order.

1. **Clean the diff.** Load and apply `deslop` to the whole diff against `origin/main`, then `no-comments` (keep only comments that explain a non-obvious why). Then load `eddi-review` and review the diff against Eddi's conventions; fix every blocking and material finding. In hammer changes, check the `eddi-frontend` rules too.
2. **Run the gates** from the worktree root and fix failures before committing:
   - `pnpm exec nx affected -t lint check-types test --base=origin/main`
   - `ci/scripts/pr-lane.sh lint-logging` (the CI logging and conflict-marker check)
   - For a Nest service you changed, `pnpm exec nx build <app>`, which type-checks the build.
   A failure that already exists on `origin/main` is not yours: prove it by running the same check on a clean checkout of `origin/main`, and list it in the Finished comment.
3. **Load `eddi-commits`** and read its `references/commit-and-pr-rules.md`. `commitlint.config.mjs` at the repo root is the source of truth for scopes.
4. **Split by scope.** One commit per scope: one app or one package each, named after the code that changed, not the feature. Commit in dependency order, shared packages first (for example `types`, then `anvil`, then `hammer`). Each commit must leave the tree type-checking.
5. **Write each message** as `type(scope): subject`. Lowercase subject, no trailing period, header 100 characters or less. Choose the type by its versioning effect: `feat` for new behavior, `fix` for a defect, `refactor`, `test` or `chore` only when behavior does not change, and `!` or a `BREAKING CHANGE:` footer for breaking changes. Put the why in the body and end it with a `Refs: <ticket>` footer.
6. **Validate** each message before committing: `printf '%s' "<header>" | pnpm exec commitlint`.
7. **Stage explicit paths only.** Never `git add -A` or `git add .`. Check `git status` first, and never stage `.env*` files, `.agent-runs/`, logs, screenshots or other scratch output. Never commit secrets.
8. **Commit with hooks on.** The repo's `commit-msg` hook runs commitlint. Never use `--no-verify`. If the hook fails, fix the message; do not bypass it.
9. **Check the result.** `git status` shows nothing left to commit except ignored files, `git log --oneline origin/main..HEAD` shows your commits, and `git diff --stat origin/main..HEAD | tail -1` gives the file count. If more than 24 files changed, the branch must become a PR stack later (eddi-commits caps a PR at 24 files): order the commits so they split cleanly into 24-file batches, and say so in the Finished comment.

If the run ends with failures you could not fix, still commit the work you kept, so it is not lost, and post `⚠️ Finished with failures` listing each failing check. On `⛔ Blocked`, commit any finished, passing units of work the same way and say what is left uncommitted.

## Never

- Push, open or merge PRs, approve releases, or run `terraform`.
- Mutate shared environments: AWS, Temporal, production, shared Neon branches, LaunchDarkly.
- Post anywhere except the dispatched ticket.
- Leave the label on a ticket after a Blocked or Finished comment.
