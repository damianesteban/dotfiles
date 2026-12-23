import { createSignal, createResource, onCleanup } from "solid-js"
import { overview, details } from "./monitor.js"

export function watch(client, interval = 5000) {
  const [data, setData] = createSignal()
  const [error, setError] = createSignal()
  let closed = false
  let timer
  async function refresh() {
    try {
      const result = await overview(client())
      if (!closed) {
        setData(result)
        setError()
      }
    } catch (e) {
      if (!closed) setError(e.message)
    } finally {
      if (!closed) timer = setTimeout(refresh, interval)
    }
  }
  onCleanup(() => { closed = true; clearTimeout(timer) })
  void refresh()
  return { data, error }
}

export function dashboard(client) {
  const { data, error } = watch(client)
  const [selected, select] = createSignal()
  const rows = () => data()?.rows ?? []
  const current = () => rows().find(t => t.id === selected()) ?? rows()[0]
  const [fields] = createResource(current, async row => {
    try {
      return await details(client(), row)
    } catch (e) {
      return [["Details unavailable", e.message], ["Session", row.sessionID]]
    }
  })
  return { data, error, rows, current, fields, select }
}
