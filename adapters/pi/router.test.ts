import assert from "node:assert/strict"
import test from "node:test"
import { createPiRouter, lastAssistantText, parseModelRef, thinkingOf, type PiHost } from "./router.ts"

function fakeRun(replies: Record<string, any>) {
  const calls: { args: string[]; stdin: string }[] = []
  const run = async (args: string[], stdin: string) => {
    calls.push({ args, stdin })
    const reply = replies[args[0]] ?? (args[0] === "levels" ? [] : undefined)
    if (reply instanceof Error) {
      throw reply
    }
    return reply
  }
  return { run, calls }
}

function fakeHost(overrides: Partial<PiHost> = {}): PiHost & { switched: any[]; thinking: string[]; notes: string[] } {
  const host = {
    switched: [] as any[],
    thinking: [] as string[],
    notes: [] as string[],
    currentModel: () => ({ provider: "anthropic", id: ctxModel.id }),
    currentModelObj: () => ctxModel,
    findModel: (provider: string, id: string) => ({ provider, id }),
    setModel: async (model: any) => {
      host.switched.push(model)
      ctxModel = model
      return true
    },
    setThinkingLevel: (level: string) => host.thinking.push(level),
    notify: (message: string) => host.notes.push(message),
    ...overrides,
  } as PiHost & { switched: any[]; thinking: string[]; notes: string[] }
  return host
}

let ctxModel: any = { provider: "anthropic", id: "claude-sonnet" }

test("parseModelRef splits provider/id and falls back to the session provider", () => {
  assert.deepEqual(parseModelRef("openai/gpt-x", "anthropic"), { provider: "openai", id: "gpt-x" })
  assert.deepEqual(parseModelRef("gpt-x", "anthropic"), { provider: "anthropic", id: "gpt-x" })
  assert.equal(parseModelRef("gpt-x"), undefined)
  assert.equal(parseModelRef(""), undefined)
  assert.equal(parseModelRef(null), undefined)
})

test("thinkingOf only accepts Pi thinking levels", () => {
  assert.equal(thinkingOf("high"), "high")
  assert.equal(thinkingOf("max"), "max")
  assert.equal(thinkingOf("deep"), undefined)
  assert.equal(thinkingOf(undefined), undefined)
})

test("lastAssistantText reads text and content parts, last reply wins", () => {
  assert.equal(lastAssistantText([{ role: "user", text: "hi" }, { role: "assistant", text: "yo" }]), "yo")
  assert.equal(
    lastAssistantText([{ role: "assistant", content: [{ type: "text", text: "a" }, { type: "toolCall" }, { type: "text", text: "b" }] }]),
    "ab",
  )
  assert.equal(lastAssistantText("nope"), "")
})

test("a deep prompt is classified, applied against the session model, and switched", async () => {
  ctxModel = { provider: "anthropic", id: "claude-sonnet" }
  const { run, calls } = fakeRun({
    classify: { level: "deep", source: "rules", note: null },
    apply: { level: "deep", model: "anthropic/claude-opus", effort: "high", warnings: [] },
  })
  const router = createPiRouter({ run, warn: () => {}, debug: () => {} })
  const host = fakeHost()
  await router.beforeAgentStart({ messageType: "user", prompt: "find the root cause" }, host)
  assert.equal(calls[0].args[0], "classify")
  assert.deepEqual(JSON.parse(calls[0].stdin), { prompt: "find the root cause", previous: "", current: null })
  assert.deepEqual(calls.find(c => c.args[0] === "apply")?.args, ["apply", "--level", "deep", "--model", "claude-sonnet"])
  assert.deepEqual(host.switched, [{ provider: "anthropic", id: "claude-opus" }])
  assert.deepEqual(host.thinking, ["high"])
  assert.equal(router.state.level, "deep")
  assert.equal(router.state.previous, "")
})

test("the level reached is passed as current on the next prompt, with the previous reply", async () => {
  ctxModel = { provider: "anthropic", id: "claude-sonnet" }
  const { run, calls } = fakeRun({
    classify: { level: "light", source: "rules", note: null },
    apply: { level: "light", model: "anthropic/claude-sonnet", effort: "low", warnings: [] },
  })
  const router = createPiRouter({ run, warn: () => {}, debug: () => {} })
  const host = fakeHost()
  router.noteReply([{ role: "assistant", text: "done" }])
  await router.beforeAgentStart({ messageType: "user", prompt: "rename foo" }, host)
  assert.deepEqual(JSON.parse(calls[0].stdin), { prompt: "rename foo", previous: "done", current: null })
  // Same model as the session: no switch, thinking still follows the level.
  assert.deepEqual(host.switched, [])
  assert.deepEqual(host.thinking, ["low"])
  assert.equal(router.state.level, "light")
})

test("no verdict, a command run, or a router failure leaves the session model alone", async () => {
  ctxModel = { provider: "anthropic", id: "claude-sonnet" }
  const warnings: string[] = []
  const noVerdict = createPiRouter({
    run: fakeRun({ classify: { level: null, note: "no key" } }).run,
    warn: m => warnings.push(m),
    debug: () => {},
  })
  const host = fakeHost()
  await noVerdict.beforeAgentStart({ messageType: "user", prompt: "hello" }, host)
  await noVerdict.beforeAgentStart({ messageType: "custom", prompt: "hello" }, host)
  assert.deepEqual(host.switched, [])

  const failing = createPiRouter({
    run: fakeRun({ classify: new Error("spawn model-router ENOENT") }).run,
    warn: m => warnings.push(m),
    debug: () => {},
  })
  await failing.beforeAgentStart({ messageType: "user", prompt: "hello" }, host)
  assert.deepEqual(host.switched, [])
  assert.equal(warnings.length, 1)
})

test("an applied model is restored on settle, unless the user changed it by hand", async () => {
  ctxModel = { provider: "anthropic", id: "claude-sonnet" }
  const { run } = fakeRun({
    classify: { level: "deep", source: "rules", note: null },
    apply: { level: "deep", model: "anthropic/claude-opus", effort: "high", warnings: [] },
  })
  const router = createPiRouter({ run, warn: () => {}, debug: () => {} })
  const host = fakeHost()
  await router.beforeAgentStart({ messageType: "user", prompt: "architecture" }, host)
  await router.agentSettled(host)
  assert.deepEqual(host.switched[1], { provider: "anthropic", id: "claude-sonnet" })
  assert.equal(router.state.applied, undefined)
})

test("the floor argument uses provider/id when the config writes ids that way", async () => {
  ctxModel = { provider: "anthropic", id: "claude-sonnet" }
  const { run, calls } = fakeRun({
    classify: { level: "deep", source: "rules", note: null },
    apply: { level: "deep", model: "anthropic/claude-opus", effort: "high", warnings: [] },
    levels: [
      { name: "standard", model: "anthropic/claude-sonnet" },
      { name: "deep", model: "anthropic/claude-opus" },
    ],
  })
  const router = createPiRouter({ run, warn: () => {}, debug: () => {} })
  await router.beforeAgentStart({ messageType: "user", prompt: "architecture" }, fakeHost())
  assert.deepEqual(calls.find(c => c.args[0] === "apply")?.args, ["apply", "--level", "deep", "--model", "anthropic/claude-sonnet"])
})

test("a manual model change turns routing off for the session", async () => {
  ctxModel = { provider: "anthropic", id: "claude-sonnet" }
  const { run, calls } = fakeRun({
    classify: { level: "deep", source: "rules", note: null },
    apply: { level: "deep", model: "anthropic/claude-opus", effort: "high", warnings: [] },
  })
  const router = createPiRouter({ run, warn: () => {}, debug: () => {} })
  const host = fakeHost()
  await router.beforeAgentStart({ messageType: "user", prompt: "architecture" }, host)
  router.modelSelect({ model: { provider: "openai", id: "gpt-x" } })
  assert.equal(router.state.off, true)
  const before = calls.length
  await router.beforeAgentStart({ messageType: "user", prompt: "again" }, host)
  assert.equal(calls.length, before)
})
