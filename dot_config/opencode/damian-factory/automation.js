// Source for the "damian-factory" OpenCode automation (Code Mode, every 2 minutes, no model).
// Polls Linear for open tickets assigned to Damian with the trigger label and dispatches the
// factory-runner agent (poteto-mode). Tickets beyond MAX_ACTIVE wait in a FIFO queue and
// get one "Queued" comment. Each Questions comment is answered at most once.
// Automations can't be edited: pause and recreate with tools.automation.create, passing the
// live state as args.initialState so running tickets are not dispatched again.
const LABEL = args?.label ?? "damian-factory";
const MAX_ACTIVE = args?.maxActive ?? 1;
const PREFIX = "🤖 **damian-factory** · ";
const QUESTIONS = PREFIX + "❓ Questions";
const FINAL = [PREFIX + "✅", PREFIX + "⚠️", PREFIX + "⛔"];

const st = state ?? args?.initialState ?? { tickets: {} };
const issues = [];
let cursor;
do {
  const res = await tools.linear.list_issues({
    assignee: "me", label: LABEL, cursor, limit: 50,
    fields: ["id", "title", "url", "status", "statusType", "gitBranchName", "updatedAt"],
  });
  issues.push(...res.issues);
  cursor = res.hasNextPage ? res.cursor : undefined;
} while (cursor);
const open = issues.filter(
  (i) => i.statusType !== "completed" && i.statusType !== "canceled",
);
const byId = new Map(open.map((i) => [i.id, i]));

// Forget tickets that lost the label, so re-adding it starts (resumes) a run.
for (const id of Object.keys(st.tickets)) if (!byId.has(id)) delete st.tickets[id];

const byTime = (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt);
let active = 0;
const queued = [];
const answered = [];
for (const issue of open) {
  const t = (st.tickets[issue.id] ??= { status: "queued", queuedAt: now });
  t.issue = issue;
  if (t.status === "interrupted" || t.status === "failed") continue;
  if (t.status === "queued") {
    queued.push(issue);
    continue;
  }
  const { comments = [] } = await tools.linear.list_comments({ issueId: issue.id, limit: 100 });
  comments.sort(byTime);
  const bot = comments.filter((c) => (c.body ?? "").startsWith(PREFIX));
  const lastBot = bot[bot.length - 1];
  t.note = lastBot?.body;
  if (lastBot && Date.parse(lastBot.createdAt) >= t.dispatchedAt && FINAL.some((p) => lastBot.body.startsWith(p))) {
    t.status = lastBot.body.startsWith(PREFIX + "⛔") ? "blocked" : "finished";
    continue;
  }
  const waiting = lastBot && lastBot.body.startsWith(QUESTIONS) && lastBot.id !== t.answered && Date.parse(lastBot.createdAt) >= t.dispatchedAt;
  if (!waiting && t.sessionID) {
    const outcome = await tools.factory.outcome({ sessionID: t.sessionID });
    if (outcome === "interrupted" || outcome === "failed") {
      t.status = outcome;
      continue;
    }
  }
  if (!waiting) {
    t.status = "dispatched";
    active++;
    continue;
  }
  t.status = "waiting";
  const since = Math.max(Date.parse(lastBot.createdAt), t.dispatchedAt ?? 0);
  const replies = comments.filter(
    (c) => !(c.body ?? "").startsWith(PREFIX) && Date.parse(c.createdAt) > since,
  );
  if (replies.length > 0)
    answered.push({ issue, questionsId: lastBot.id, waitingSession: t.sessionID });
}

queued.sort((a, b) => st.tickets[a.id].queuedAt - st.tickets[b.id].queuedAt);

let next = null;
if (answered.length > 0 && active < MAX_ACTIVE) next = { ...answered[0], kind: "answers" };
else if (queued.length > 0 && active < MAX_ACTIVE) next = { issue: queued.shift(), kind: "new" };

// Tell still-waiting tickets once that they are queued.
for (const [i, issue] of queued.entries()) {
  const t = st.tickets[issue.id];
  if (t.told) continue;
  await tools.linear.save_comment({
    issueId: issue.id,
    body: `${PREFIX}⏳ Queued (position ${i + 1})\n\n${active} run(s) already in progress (limit ${MAX_ACTIVE}). This ticket starts automatically when a slot frees up. Remove the label to cancel.`,
  });
  t.told = true;
}

if (!next) return { state: st };

// The runner that asked may still be waiting on the same questions in OpenCode.
if (next.waitingSession) {
  await tools.opencode.session.interrupt({ sessionID: next.waitingSession });
}

const { issue, kind } = next;
const prompt = [
  `FACTORY mode dispatch from the damian-factory automation. Dispatch kind: ${kind === "new" ? "New run" : "Answers received"}.`,
  `Ticket: ${issue.id} — ${issue.title}`,
  `URL: ${issue.url}`,
  `Branch: ${issue.gitBranchName}`,
  `Worktree: /Users/damianesteban/src/eddi/factory-${issue.id.toLowerCase()}`,
  `Primary checkout (do not edit): /Users/damianesteban/src/eddi/eddi-monorepo`,
  "",
  "Follow your factory-runner instructions: load the poteto-mode skill first.",
  kind === "new"
    ? "Start at step 1."
    : "Damian replied on the ticket to your latest Questions comment, so the session that asked was stopped. Go to the existing worktree, read your notes in .agent-runs/, read the replies on the ticket, and continue.",
].join("\n");

const prev = st.tickets[issue.id];
const key = next.questionsId ?? String(Date.parse(issue.updatedAt));
const sessionID = await tools.factory.launch({ ticket: issue.id, title: issue.title, key, prompt });
if (typeof sessionID !== "string" || !sessionID.startsWith("ses_factory_")) throw Error("Dispatch failed");
st.tickets[issue.id] = {
  ...prev,
  sessionID,
  status: "dispatched",
  dispatchedAt: now,
  kind,
  ...(kind === "answers" ? { answered: next.questionsId } : {}),
};
return { state: st };
