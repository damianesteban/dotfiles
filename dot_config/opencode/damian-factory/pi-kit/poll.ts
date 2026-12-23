#!/usr/bin/env bun
// Linear → Pi factory poller. launchd runs this every 2 minutes.
// Usage: bun poll.ts            one tick
//        bun poll.ts --dry-run  one tick, print decisions, start and post nothing
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOME = homedir();
const DIR = join(HOME, ".pi/agent/factory");
const STATE = join(DIR, "state.json");
const PAUSE = join(DIR, "PAUSE");
const LOGS = join(DIR, "logs");
const RUNNER = join(DIR, "runner.md");

const cfg = {
  label: process.env.FACTORY_LABEL ?? "",
  repo: process.env.FACTORY_REPO ?? "",
  worktreeRoot: process.env.FACTORY_WORKTREE_ROOT ?? "",
  model: process.env.FACTORY_MODEL ?? "anthropic/claude-opus-5-5",
  maxActive: Number(process.env.FACTORY_MAX_ACTIVE ?? 1),
  pi: process.env.FACTORY_PI ?? "pi",
};
const PREFIX = `🤖 **${cfg.label}** · `;
const QUESTIONS = PREFIX + "❓ Questions";
const FINAL = ["✅", "⚠️", "⛔"].map((s) => PREFIX + s);
const DRY = process.argv.includes("--dry-run");

type Ticket = {
  status: "queued" | "running" | "idle";
  queuedAt: number;
  told?: boolean;
  pid?: number;
  answered?: string;
  dispatchedAt?: number;
};
type State = { tickets: Record<string, Ticket> };
type Comment = { id: string; body: string; createdAt: string };
type Issue = {
  id: string;
  identifier: string;
  title: string;
  url: string;
  branchName: string;
  comments: { nodes: Comment[] };
};

function apiKey(): string {
  if (process.env.LINEAR_API_KEY) return process.env.LINEAR_API_KEY;
  return execFileSync("security", ["find-generic-password", "-s", "pi-factory-linear", "-w"], {
    encoding: "utf8",
  }).trim();
}

async function linear<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: apiKey() },
    body: JSON.stringify({ query, variables }),
  });
  const json = (await res.json()) as { data?: T; errors?: unknown };
  if (!res.ok || json.errors) throw new Error(`Linear: ${res.status} ${JSON.stringify(json.errors)}`);
  return json.data as T;
}

const alive = (pid?: number) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function dispatch(issue: Issue, kind: "new" | "answers"): number | undefined {
  const id = issue.identifier;
  const prompt = [
    `Factory dispatch. Kind: ${kind === "new" ? "New run" : "Answers received"}.`,
    `Ticket: ${id}, ${issue.title}`,
    `URL: ${issue.url}`,
    `Branch: ${issue.branchName}`,
    `Factory label: ${cfg.label}`,
    `Comment prefix (exact): ${PREFIX}`,
    `Worktree: ${join(cfg.worktreeRoot, `factory-${id.toLowerCase()}`)}`,
    `Primary checkout (do not edit): ${cfg.repo}`,
    "",
    kind === "new"
      ? "Follow your factory runner instructions from step 1."
      : "The human replied to your latest Questions comment. Read the replies on the ticket and continue in the existing worktree.",
  ].join("\n");
  if (DRY) {
    console.log(`[dry-run] would start ${kind} run for ${id}`);
    return undefined;
  }
  mkdirSync(LOGS, { recursive: true });
  const out = openSync(join(LOGS, `${id.toLowerCase()}.log`), "a");
  const child = spawn(
    cfg.pi,
    [
      "-p",
      "--session-id", `factory-${id.toLowerCase()}`,
      "--model", cfg.model,
      "--append-system-prompt", RUNNER,
      prompt,
    ],
    { cwd: cfg.repo, detached: true, stdio: ["ignore", out, out] },
  );
  child.unref();
  return child.pid;
}

async function main() {
  for (const [k, v] of Object.entries(cfg)) if (v === "") throw new Error(`Set FACTORY_${k.toUpperCase()}`);
  if (existsSync(PAUSE)) return console.log("paused");
  const st: State = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { tickets: {} };
  const now = Date.now();

  const data = await linear<{ issues: { nodes: Issue[] } }>(
    `query($label: String!) {
      issues(first: 50, filter: {
        assignee: { isMe: { eq: true } },
        labels: { some: { name: { eq: $label } } },
        state: { type: { nin: ["completed", "canceled"] } }
      }) { nodes { id identifier title url branchName
        comments(first: 100) { nodes { id body createdAt } } } }
    }`,
    { label: cfg.label },
  );
  const open = data.issues.nodes;
  const byId = new Map(open.map((i) => [i.identifier, i]));
  for (const id of Object.keys(st.tickets)) if (!byId.has(id)) delete st.tickets[id];

  let active = 0;
  const queued: Issue[] = [];
  const answered: { issue: Issue; questionsId: string }[] = [];
  for (const issue of open) {
    const t = (st.tickets[issue.identifier] ??= { status: "queued", queuedAt: now });
    if (t.status === "queued") {
      queued.push(issue);
      continue;
    }
    if (alive(t.pid)) {
      active++;
      continue;
    }
    t.status = "idle";
    const comments = [...issue.comments.nodes].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const bot = comments.filter((c) => c.body.startsWith(PREFIX));
    const last = bot[bot.length - 1];
    if (!last || FINAL.some((p) => last.body.startsWith(p))) continue;
    if (!last.body.startsWith(QUESTIONS) || last.id === t.answered) continue;
    const since = Math.max(Date.parse(last.createdAt), t.dispatchedAt ?? 0);
    if (comments.some((c) => !c.body.startsWith(PREFIX) && Date.parse(c.createdAt) > since))
      answered.push({ issue, questionsId: last.id });
  }

  queued.sort((a, b) => st.tickets[a.identifier].queuedAt - st.tickets[b.identifier].queuedAt);
  let next: { issue: Issue; kind: "new" | "answers"; questionsId?: string } | undefined;
  if (answered.length > 0 && active < cfg.maxActive) next = { ...answered[0], kind: "answers" };
  else if (queued.length > 0 && active < cfg.maxActive) next = { issue: queued.shift()!, kind: "new" };

  for (const [i, issue] of queued.entries()) {
    const t = st.tickets[issue.identifier];
    if (t.told) continue;
    const body = `${PREFIX}⏳ Queued (position ${i + 1})\n\nA run is already in progress. This ticket starts automatically when it finishes. Remove the label to cancel.`;
    if (DRY) console.log(`[dry-run] would post Queued on ${issue.identifier}`);
    else
      await linear(`mutation($id: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } }`, {
        id: issue.id,
        body,
      });
    t.told = true;
  }

  if (next) {
    const id = next.issue.identifier;
    const pid = dispatch(next.issue, next.kind);
    st.tickets[id] = {
      ...st.tickets[id],
      status: "running",
      pid,
      dispatchedAt: now,
      ...(next.questionsId ? { answered: next.questionsId } : {}),
    };
  }
  console.log(new Date().toISOString(), `open=${open.length} active=${active} queued=${queued.length} started=${next?.issue.identifier ?? "-"}`);
  if (!DRY) {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(STATE, JSON.stringify(st, null, 2));
  }
}

main().catch((e) => {
  console.error(new Date().toISOString(), String(e));
  process.exit(1);
});
