export const directory = "/Users/damianesteban/src/eddi/eddi-monorepo"

export async function dispatch(session, { ticket, title, key, prompt, preview = false }) {
  if (!/^[A-Z]+-\d+$/.test(ticket) || !/^[\w-]{1,120}$/.test(key)) throw Error("Invalid dispatch")
  const suffix = `factory_${ticket}_${key}`
  const runner = await session.create({
    id: `ses_${suffix}`,
    title: `Factory · ${ticket} · ${title}`,
    agent: "factory-runner",
    model: { providerID: "anthropic", id: "claude-opus-5-5" },
    location: { directory },
  })
  if (runner.parentID || runner.agent !== "factory-runner") throw Error("Unexpected factory session")
  await session.prompt({ sessionID: runner.id, id: `msg_${suffix}`, text: prompt, resume: !preview })
  return runner.id
}
