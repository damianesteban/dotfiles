import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dispatch } from "../src/dispatch.js"
import { overview } from "../src/monitor.js"

const source = readFileSync(new URL("../../automation.js", import.meta.url), "utf8")
const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor
const poll = new AsyncFunction("tools", "state", "args", "now", source)

test("stopped work stays stopped and a retry reuses the same independent session and prompt", async () => {
  const tickets = { "ENG-1": { status: "interrupted" } }
  const sessions = new Map()
  const prompts = new Set()
  const session = {
    async create(request) {
      assert.equal(request.parentID, undefined)
      sessions.set(request.id, request)
      return request
    },
    async prompt(request) {
      assert.equal(request.resume, true)
      prompts.add(request.id)
    },
  }
  const tools = {
    linear: { list_issues: async () => ({ issues: ["ENG-1", "ENG-2"].map(id => ({
      id, title: "Example", updatedAt: "2026-12-12T00:00:00Z",
    })) }) },
    factory: { launch: input => dispatch(session, input) },
  }
  for (const now of [100, 200]) {
    const { state } = await poll(tools, structuredClone({ tickets }), {}, now)
    assert.equal(state.tickets["ENG-1"].status, "interrupted")
    assert.ok(sessions.has(state.tickets["ENG-2"].sessionID))
  }
  assert.equal(sessions.size, 1)
  assert.equal(prompts.size, 1)
})

test("a waiting ticket with a reply respects capacity and resumes only its own runner", async () => {
  const state = { tickets: {
    "ENG-1": { sessionID: "ses_factory_one", dispatchedAt: 10 },
    "ENG-2": { sessionID: "ses_factory_two", dispatchedAt: 10 },
  } }
  const calls = []
  const tools = {
    linear: {
      list_issues: async () => ({ issues: Object.keys(state.tickets).map(id => ({ id })) }),
      list_comments: async ({ issueId }) => ({ comments: issueId === "ENG-1" ? [] : [
        { id: "question", body: "🤖 **damian-factory** · ❓ Questions\nSession: ses_unrelated", createdAt: new Date(20).toISOString() },
        { body: "Yes", createdAt: new Date(30).toISOString() },
      ] }),
    },
    opencode: { session: { interrupt: async ({ sessionID }) => calls.push(sessionID) } },
    factory: { outcome: async () => "active", launch: async () => "ses_factory_new" },
  }
  await poll(tools, state, {}, 40)
  assert.equal(state.tickets["ENG-2"].status, "waiting")
  assert.deepEqual(calls, [])
  tools.factory.outcome = async () => "interrupted"
  await poll(tools, state, {}, 50)
  assert.deepEqual(calls, ["ses_factory_two"])
  assert.equal(state.tickets["ENG-2"].sessionID, "ses_factory_new")
})

test("only active factory sessions count as running, even if polling is stale", async () => {
  const result = await overview({
    experimental: { automation: { list: async () => [{
      name: "damian-factory: independent sessions", status: "active", nextDueAt: 1,
      action: { args: { maxActive: 1 } },
      state: { tickets: { "ENG-3": { status: "queued" }, "ENG-4": { status: "dispatched" } } },
    }] } },
    session: {
      active: async () => ({ a: {}, b: {} }),
      get: async ({ sessionID }) => ({ id: sessionID, agent: sessionID === "a" ? "factory-runner" : "build", time: { created: 1 } }),
    },
  })
  assert.equal(result.health, "overdue")
  assert.equal(result.counts, "1/1 running · 1 queued · 0 waiting")
})
