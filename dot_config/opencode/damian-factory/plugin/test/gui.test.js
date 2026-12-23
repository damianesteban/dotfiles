import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { JSDOM } from "jsdom"

test("the Desktop titlebar opens the built panel and its agent button targets the runner", async () => {
  const dom = new JSDOM("<main></main>")
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const modules = new Map()
  for (const id of ["solid-js", "solid-js/web", "@opencode/plugin/gui", "@opencode/plugin/rpc"]) modules.set(id, await import(id))
  const bundle = readFileSync(new URL("../dist/gui-experimental.cjs", import.meta.url), "utf8")
  const exports = {}
  new Function("require", "exports", bundle)(id => modules.get(id), exports)
  const registry = new Map()
  const { Panel, TitlebarItem } = modules.get("@opencode/plugin/gui")
  const session = { id: "ses_runner", agent: "factory-runner", title: "Ticket", time: { created: 1, updated: 2 }, location: { directory: "/work" }, cost: 1, tokens: { cache: {} } }
  let panel, target
  exports.default.setup({
    id: "damian-factory", add: (key, value) => registry.set(key, value),
    sessions: { current: () => ({ id: "ses_source" }) },
    layout: { open: key => { panel = key } },
    tabs: { open: ref => { target = ref } },
    client: {
      experimental: { automation: { list: async () => [{ name: "damian-factory: independent sessions", status: "active", state: { tickets: {} }, action: { args: { maxActive: 1 } } }] } },
      session: { active: async () => ({ ses_runner: {} }), get: async () => session, form: { list: async () => [] } },
      permission: { list: async () => [] }, message: { list: async () => ({ data: [] }) },
    },
  })
  registry.get(TitlebarItem)().run()
  assert.equal(panel, "damian-factory:agents")
  const agents = registry.get(Panel)
  assert.equal(agents.list({ open: ["agents"] })[0].title, "Factory Agents")
  const root = document.querySelector("main")
  const dispose = modules.get("solid-js/web").render(() => agents.render({}), root)
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.match(root.textContent, /1\/1 running/)
    assert.match(root.textContent, /factory-runner/)
    root.querySelector("section > button").click()
    assert.deepEqual(target, { server: "sidecar", id: "ses_runner" })
  } finally {
    dispose()
    dom.window.close()
  }
})
