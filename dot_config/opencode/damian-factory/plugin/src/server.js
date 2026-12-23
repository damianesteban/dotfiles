import { Plugin } from "@opencode/plugin"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Factory } from "./rpc.js"
import { directory, dispatch } from "./dispatch.js"

export default Plugin.define({
  id: "damian-factory",
  async setup(ctx) {
    await ctx.rpc.register(Factory, {
      async changes({ ticket }) {
        if (!/^[A-Z]+-\d+$/.test(ticket)) throw Error("Invalid ticket")
        const cwd = `/Users/damianesteban/src/eddi/factory-${ticket.toLowerCase()}`
        try {
          const { stdout } = await promisify(execFile)("git", ["--no-optional-locks", "status", "--short", "--branch"], { cwd, timeout: 3000 })
          return { status: stdout.trimEnd() }
        } catch {
          return { status: "Worktree unavailable" }
        }
      },
    })
    if (ctx.location.directory !== directory) return
    await ctx.tool.transform(editor => {
      editor.namespace({ name: "factory", description: "Damian's Linear dispatcher" })
      editor.add({
        name: "outcome",
        description: "Read the outcome of an independent factory run",
        options: { namespace: "factory", codemode: true },
        input: {
          type: "object", properties: { sessionID: { type: "string" } },
          required: ["sessionID"], additionalProperties: false,
        },
        async execute({ sessionID }) {
          if (!sessionID.startsWith("ses_factory_")) throw Error("Invalid factory ID")
          const session = await ctx.session.get({ sessionID })
          return { content: session.outcome ?? "active" }
        },
      })
      editor.add({
        name: "launch",
        description: "Start an independent factory-runner. Reserved for the damian-factory automation.",
        options: { namespace: "factory", codemode: true },
        input: {
          type: "object",
          properties: {
            ticket: { type: "string" }, title: { type: "string" },
            key: { type: "string" }, prompt: { type: "string" }, preview: { type: "boolean" },
          },
          required: ["ticket", "title", "key", "prompt"],
          additionalProperties: false,
        },
        async execute(input, context) {
          if (context.sessionID !== "ses_d9d9fdfebffeB57EIfZP1mmUS9") throw Error(`Not the factory dispatcher: ${context.sessionID}`)
          return { content: await dispatch(ctx.session, input) }
        },
      })
    })
  },
})
