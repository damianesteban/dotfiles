import { Factory } from "./rpc.js"

const name = "damian-factory: independent sessions"
const directory = "/Users/damianesteban/src/eddi/eddi-monorepo"

export function elapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export async function overview(client) {
  const [jobs, active] = await Promise.all([
    client.experimental.automation.list({ directory }),
    client.session.active(),
  ])
  const job = jobs.find(a => a.name === name)
  if (!job) throw Error("Factory automation not found on this server")
  const tickets = job.state?.tickets ?? job.action.args.initialState.tickets
  const rows = Object.entries(tickets).map(([id, t]) => ({ ...t, id }))
  const current = await Promise.all(Object.keys(active).map(sessionID =>
    client.session.get({ sessionID }).catch(() => null)))
  for (const session of current) {
    if (session?.agent !== "factory-runner") continue
    const row = rows.find(t => t.sessionID === session.id)
    if (row) row.running = true
    else rows.push({
      id: session.id, sessionID: session.id, running: true,
      issue: { title: session.title }, dispatchedAt: session.time.created,
    })
  }
  const priority = ["running", "waiting", "dispatched", "queued", "blocked", "failed", "interrupted", "finished"]
  for (const row of rows) {
    row.phase = row.running && row.status !== "waiting" ? "running" : row.status
  }
  rows.sort((a, b) => priority.indexOf(a.phase) - priority.indexOf(b.phase) || a.queuedAt - b.queuedAt)
  const now = Date.now()
  const health = job.status !== "active" ? job.status :
    job.lastOutcome === "failed" ? "poll failed" :
    now > job.nextDueAt + 60000 ? "overdue" : "online"
  const count = phase => rows.filter(t => t.phase === phase).length
  const counts = `${count("running")}/${job.action.args.maxActive} running · ${count("queued")} queued · ${count("waiting")} waiting`
  const poll = job.lastRunAt ? `${elapsed(now - job.lastRunAt)} ago` : "pending"
  return { rows, health, counts, poll, now }
}

export async function details(client, row) {
  const { sessionID, issue, id } = row
  const fields = []
  if (issue?.url) fields.push(["Linear", `${issue.status} · ${issue.url}`])
  if (row.note) fields.push(["Factory update", row.note])
  if (!sessionID) return [...fields, ["Queued", new Date(row.queuedAt).toLocaleString()]]
  const ref = { sessionID }
  const [session, messages, permissions, forms, git] = await Promise.all([
    client.session.get(ref),
    client.message.list({ ...ref, order: "desc", limit: 16, type: "assistant" }),
    client.permission.list(ref),
    client.session.form.list(ref),
    issue?.gitBranchName ? client.rpc(Factory).changes({ ticket: id }).catch(() => null) : null,
  ])
  const { time, model, tokens, cost } = session
  const tools = messages.data.flatMap(m => m.content.filter(c => c.type === "tool")).slice(0, 6)
  const activity = tools.map(t => `${new Date(t.time.created).toLocaleTimeString()}  ${t.name} · ${t.state.status}`)
  const error = messages.data[0]?.error
  const requests = [...permissions.map(p => `${p.action}: ${p.resources.join(", ")}`), ...forms.map(f => f.title)]
  const end = row.running ? Date.now() : time.idle ?? time.updated
  return [
    ["Agent", `${session.agent} · ${model?.providerID}/${model?.id}`],
    ["Session", sessionID],
    ["Execution", row.running ? "running" : session.outcome ?? "idle"],
    ["Runtime", `${elapsed(end - time.created)} · updated ${new Date(time.updated).toLocaleString()}`],
    ["Usage", `${tokens.input} in · ${tokens.output} out · ${tokens.reasoning} reasoning · $${cost.toFixed(3)}`],
    ["Cache", `${tokens.cache.read} read · ${tokens.cache.write} written`],
    ["Needs input", requests.join("\n")],
    ["Error", error?.message ?? error?.name ?? error?.type],
    ["Recent tools", activity.join("\n")],
    ...fields,
    ["Worktree", issue?.gitBranchName ? `/Users/damianesteban/src/eddi/factory-${id.toLowerCase()}` : session.location.directory],
    ["Branch and changes", git?.status ?? issue?.gitBranchName],
  ].filter(([, value]) => value)
}
