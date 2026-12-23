import { Command, Panel, Plugin, TitlebarItem } from "@opencode/plugin/gui"
import { For, Show } from "solid-js"
import { dashboard } from "./view.js"

function Agents({ ctx }) {
  const ui = dashboard(() => ctx.client)
  const button = { padding: "8px 12px", "border-radius": "6px", cursor: "pointer", "text-align": "left" }
  return <section style={{ height: "100%", overflow: "auto", padding: "16px", "font-size": "13px", "line-height": "1.55", "overflow-wrap": "anywhere" }}>
    <h2 style={{ "font-size": "17px", "font-weight": 600 }}>The Factory</h2>
    <Show when={ui.error()}><p role="alert">Update failed: {ui.error()}</p></Show>
    <Show when={ui.data()} fallback={<p>Connecting…</p>}>
      <div style={{ opacity: 0.75 }}>{ui.data().health} · Linear poll {ui.data().poll}</div>
      <p>{ui.data().counts}</p>
      <nav aria-label="Factory Agents" style={{ display: "grid", gap: "4px", margin: "16px 0" }}>
        <For each={ui.rows()} fallback={<p>No factory tickets</p>}>{row =>
          <button style={{ ...button, background: ui.current()?.id === row.id ? "color-mix(in srgb, currentColor 10%, transparent)" : "transparent" }}
            aria-pressed={ui.current()?.id === row.id} onClick={() => ui.select(row.id)}>
            <strong>{row.id} · {row.phase}</strong><br />{row.issue?.title}
          </button>
        }</For>
      </nav>
      <Show when={ui.current()?.sessionID}>{sessionID =>
        <button style={{ ...button, border: "1px solid currentColor" }}
          onClick={() => ctx.tabs.open({ server: "sidecar", id: sessionID() }, { focus: true })}>Open session ↗</button>
      }</Show>
      <dl>
        <For each={ui.fields()}>{field => <>
          <dt style={{ "margin-top": "14px", "font-weight": 600 }}>{field[0]}</dt>
          <dd style={{ "white-space": "pre-wrap", "user-select": "text" }}>{field[1]}</dd>
        </>}</For>
      </dl>
    </Show>
  </section>
}

export default Plugin.define({
  setup(ctx) {
    function open() {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(`${ctx.id}:agents`, session, { tab: "select" })
    }
    ctx.add(Panel, {
      id: "agents", region: "side",
      list: ({ open }) => open.includes("agents") ? [{ id: "agents", title: "Factory Agents", closable: "compact" }] : [],
      render: () => <Agents ctx={ctx} />,
    })
    ctx.add(Command, () => ({ id: "agents", title: "The Factory: Factory Agents", run: open }))
    ctx.add(TitlebarItem, () => ctx.sessions.current() ? { id: "factory", label: "The Factory", icon: "status", run: open } : undefined)
  },
})
