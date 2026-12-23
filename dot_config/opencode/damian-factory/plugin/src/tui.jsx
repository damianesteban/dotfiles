import { Plugin } from "@opencode/plugin/tui"
import { For, Show } from "solid-js"
import { dashboard, watch } from "./view.js"

function Sidebar({ ctx, open }) {
  const { data, error } = watch(() => ctx.client, 15000)
  return <box marginTop={1} onMouseDown={open}>
    <text><b>The Factory</b></text>
    <text fg={ctx.theme.text.base}>Factory Agents  ›  /factory</text>
    <text>{error() ? "Offline" : data()?.counts ?? "Connecting…"}</text>
  </box>
}

function Page({ ctx, back }) {
  const ui = dashboard(() => ctx.client)
  const move = delta => {
    const rows = ui.rows()
    if (rows.length) ui.select(rows[(rows.indexOf(ui.current()) + delta + rows.length) % rows.length].id)
  }
  const visit = () => {
    const sessionID = ui.current()?.sessionID
    if (sessionID) ctx.ui.router.navigate({ type: "session", sessionID })
  }
  ctx.keymap.layer(() => ({
    mode: "global", priority: 20,
    commands: [
      { bind: "escape", run: back }, { bind: "return", run: visit },
      { bind: "up", run: () => move(-1) }, { bind: "down", run: () => move(1) },
    ],
  }))
  return <box flexGrow={1} padding={1} gap={1}>
    <text><b>The Factory  /  Factory Agents</b></text>
    <Show when={ui.error()}><text>Update failed: {ui.error()}</text></Show>
    <Show when={ui.data()} fallback={<text>Connecting…</text>}>
      <text>{ui.data().health} · Linear poll {ui.data().poll} · {ui.data().counts}</text>
      <scrollbox flexGrow={1} focused>
        <For each={ui.rows()} fallback={<text>No factory tickets</text>}>{row =>
          <box onMouseDown={() => ui.select(row.id)}>
            <text>{ui.current()?.id === row.id ? "▶ " : "  "}{row.id}  ·  {row.phase}  ·  {row.issue?.title}</text>
          </box>
        }</For>
        <Show when={ui.current()}>
          <box marginTop={1} gap={1}>
            <text onMouseDown={visit}><b>{ui.current().id}</b>{ui.current().sessionID ? "  › Open session" : ""}</text>
            <For each={ui.fields()}>{field =>
              <box><text><b>{field[0]}</b></text><text wrapMode="word">{field[1]}</text></box>
            }</For>
          </box>
        </Show>
      </scrollbox>
    </Show>
    <text>↑ ↓ Select agent    Enter Open session    PgUp/PgDn Scroll    Esc Back</text>
  </box>
}

export default Plugin.define({
  id: "damian-factory",
  setup(ctx) {
    let previous = { type: "home" }
    const open = () => {
      const route = ctx.ui.router.current()
      if (route.name !== "factory-agents") previous = route
      ctx.ui.router.navigate({ type: "plugin", name: "factory-agents" })
    }
    const slot = ctx.ui.slot({ prepend: "sidebar.content", render: () => <Sidebar ctx={ctx} open={open} /> })
    const route = ctx.ui.router.register({
      name: "factory-agents", render: () => <Page ctx={ctx} back={() => ctx.ui.router.navigate(previous)} />,
    })
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [{ id: "factory.open", title: "Factory Agents", group: "The Factory", palette: true, slash: { name: "factory" }, run: open }],
    }))
    return () => { slot(); route() }
  },
})
