When interacting with Cloudflare, use the cf CLI unless the project has a Wrangler configuration file.

When creating an Eddi monorepo worktree for Damian, copy every `.env.local` under `apps/` and `packages/` from the primary checkout into the same relative path in the new worktree. Verify each destination is git-ignored, use owner-only file permissions, and never print the contents, commit the files, or overwrite an existing destination without asking.

For Damian's Eddi feature work, QA each feature locally before starting the next. Use the existing development login and read-only development database access when needed.

For local Eddi Warden QA that invokes Bedrock, use `AWS_PROFILE=eddi-dev-admin AWS_SHARED_CREDENTIALS_FILE=/dev/null` (Eddi dev account `257688634333`). This selects IAM Identity Center without letting stale entries in `~/.aws/credentials` override it. The profile for local Eddi dev AWS work, including renewing the sign-in, is `eddi-dev-admin`. If the SSO session is expired (Bedrock calls fail with "Token is expired"), start the renewal with `AWS_SHARED_CREDENTIALS_FILE=/dev/null aws sso login --profile eddi-dev-admin`; it opens Damian's browser and he approves it with Google SSO. Check the session before a long QA run, because an expired one fails every preview and run at its first step. Deployed AWS investigations still use the restricted investigation container.

For Eddi development browser QA as `damian+agent@eddifi.ai`, read `TEST_USER_PASSWORD` from `/Users/damianesteban/src/eddi/eddi-monorepo/.env.pwd` in the primary checkout. Pass it directly to the sign-in form without printing it or storing its value in context.

## Autonomy and handoffs

- Do the work yourself when tools and permissions allow it. Ask Damian to act only when a human is required, such as for approval, sign-in, or privileged access the assistant does not have. Complete all other steps first.
- When Damian must act, explain why his action is required. Give the exact console path or copy-paste command, the account or environment, any values he must supply, and what success looks like.

## pstack model configuration

Use these overrides when an explicitly invoked pstack skill delegates work. The source sheet is `/Users/damianesteban/.config/opencode/pstack-models.md`; keep this block synchronized with it when rerunning setup-pstack. These are exact OpenCode provider/model IDs, not Claude Code family aliases. `inherit-parent` and `auto` mean omit the subagent model parameter. Each panel entry counts as one agent. `default effort: session` means do not select an explicit variant; explicit effort uses `provider/model#variant` after checking model support.

feature, refactoring: anthropic/claude-opus-5-5
bug-fix: anthropic/claude-fable-5-1
perf-issue: anthropic/claude-fable-5-1
hillclimb: anthropic/claude-fable-5-1
judgment and prose: anthropic/claude-opus-5-5
strongest judgment: anthropic/claude-fable-5-1
how explorer: anthropic/claude-opus-5-5
how explainer: anthropic/claude-opus-5-5
why investigators: anthropic/claude-opus-5-5
why synthesizer: anthropic/claude-opus-5-5
reflect tooling: anthropic/claude-opus-5-5
reflect judgment, divergent, synthesizer: anthropic/claude-opus-5-5
arena runners: anthropic/claude-opus-5-5, anthropic/claude-fable-5-1, anthropic/claude-sonnet-5-5
arena cross-judge pool: anthropic/claude-opus-5-5, anthropic/claude-fable-5-1, anthropic/claude-sonnet-5-5
swarm workers: anthropic/claude-opus-5-5
architect runners: anthropic/claude-opus-5-5, anthropic/claude-fable-5-1, anthropic/claude-sonnet-5-5
interrogate reviewers: anthropic/claude-opus-5-5, anthropic/claude-fable-5-1, anthropic/claude-sonnet-5-5

default effort: session

OpenCode's skills-only pstack installation has no automatic routing hook. Invoke poteto-mode explicitly; the sheet's session hook setting has no effect here.
