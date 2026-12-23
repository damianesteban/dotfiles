import { Rpc } from "@opencode/plugin/rpc"

export const Factory = Rpc.define({
  id: "damian-factory",
  methods: {
    changes: {
      input: {
        type: "object",
        properties: { ticket: { type: "string" } },
        required: ["ticket"],
        additionalProperties: false,
      },
      output: { type: "object", properties: { status: { type: "string" } }, required: ["status"] },
    },
  },
  events: {},
})
