import assert from "node:assert/strict"
import test from "node:test"
import { createOpencodeRouter, parseModelRef, previousTextOf, sessionModelOf } from "./router.ts"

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

function harness(run: any, sessionModel: any = { providerID: "anthropic", id: "claude-sonnet", variant: "high" }) {
  const switched: { sessionID: string; model: any }[] = []
  const warnings: string[] = []
  const router = createOpencodeRouter({
    run,
    getSessionModel: async () => sessionModel,
    getPreviousText: async () => "previous reply",
    switchModel: async (sessionID, model) => {
      switched.push({ sessionID, model })
    },
    warn: message => warnings.push(message),
    debug: () => {},
  })
  return { router, switched, warnings }
}

test("parseModelRef splits provider/id and falls back to the session provider", () => {
  assert.deepEqual(parseModelRef("openai/gpt-x", "anthropic"), { providerID: "openai", id: "gpt-x" })
  assert.deepEqual(parseModelRef("gpt-x", "anthropic"), { providerID: "anthropic", id: "gpt-x" })
  assert.equal(parseModelRef("gpt-x"), undefined)
  assert.deepEqual(parseModelRef("openai/gpt-x/y"), { providerID: "openai", id: "gpt-x/y" })
})

test("sessionModelOf reads the session model, wrapped or not", () => {
  assert.deepEqual(sessionModelOf({ model: { providerID: "a", id: "m", variant: "high" } }), {
    providerID: "a",
    id: "m",
    variant: "high",
  })
  assert.deepEqual(sessionModelOf({ data: { model: { providerID: "a", id: "m" } } }), { providerID: "a", id: "m" })
  assert.equal(sessionModelOf({}), undefined)
})

test("previousTextOf reads the last assistant text in its common shapes", () => {
  assert.equal(previousTextOf([{ role: "user", text: "hi" }, { role: "assistant", text: "yo" }]), "yo")
  assert.equal(
    previousTextOf({ messages: [{ info: { role: "assistant" }, parts: [{ type: "text", text: "a" }, { type: "reasoning", text: "no" }] }] }),
    "a",
  )
  assert.equal(previousTextOf(null), "")
})

test("a deep prompt is classified, applied against the session model, and switched with its effort as variant", async () => {
  const { run, calls } = fakeRun({
    classify: { level: "deep", source: "rules", note: null },
    apply: { level: "deep", model: "anthropic/claude-opus", effort: "max", warnings: [] },
  })
  const { router, switched } = harness(run)
  await router.onPrompt({ sessionID: "s1", prompt: { text: "find the root cause" } })
  assert.deepEqual(JSON.parse(calls[0].stdin), { prompt: "find the root cause", previous: "previous reply", current: null })
  assert.deepEqual(calls.find(c => c.args[0] === "apply")?.args, [
    "apply",
    "--level",
    "deep",
    "--model",
    "claude-sonnet",
    "--effort",
    "high",
  ])
  assert.deepEqual(switched, [{ sessionID: "s1", model: { providerID: "anthropic", id: "claude-opus", variant: "max" } }])
})

test("a bare model id keeps the session provider, and the reached level is passed as current next time", async () => {
  const { run, calls } = fakeRun({
    classify: { level: "light", source: "rules", note: null },
    apply: { level: "light", model: "claude-haiku", effort: undefined, warnings: [] },
  })
  const { router, switched } = harness(run, { providerID: "anthropic", id: "claude-sonnet" })
  await router.onPrompt({ sessionID: "s1", prompt: { text: "rename foo" } })
  assert.deepEqual(switched, [{ sessionID: "s1", model: { providerID: "anthropic", id: "claude-haiku" } }])
  await router.onPrompt({ sessionID: "s1", prompt: { text: "rename bar" } })
  assert.equal(JSON.parse(calls.filter(c => c.args[0] === "classify")[1].stdin).current, "light")
})

test("commands, empty prompts, no verdict and router failures never switch", async () => {
  const { run, calls } = fakeRun({ classify: { level: null, note: "no key" } })
  const { router, switched, warnings } = harness(run)
  await router.onPrompt({ sessionID: "s1", prompt: { text: "/route off" } })
  await router.onPrompt({ sessionID: "s1", prompt: { text: "  " } })
  await router.onPrompt({ sessionID: "s1", prompt: { text: "hello" } })
  assert.deepEqual(switched, [])
  assert.equal(calls.length, 1)

  const failing = harness(fakeRun({ classify: new Error("spawn model-router ENOENT") }).run)
  await failing.router.onPrompt({ sessionID: "s2", prompt: { text: "hello" } })
  assert.deepEqual(failing.switched, [])
  assert.equal(warnings.length + failing.warnings.length, 1)
})

test("a refused variant falls back to switching without it", async () => {
  const { run } = fakeRun({
    classify: { level: "deep", source: "rules", note: null },
    apply: { level: "deep", model: "anthropic/claude-opus", effort: "ultra", warnings: [] },
  })
  const attempts: any[] = []
  const router = createOpencodeRouter({
    run,
    getSessionModel: async () => ({ providerID: "anthropic", id: "claude-sonnet" }),
    getPreviousText: async () => "",
    switchModel: async (_sessionID, model) => {
      attempts.push(model)
      if (model.variant) {
        throw new Error("unknown variant")
      }
    },
    warn: () => {},
    debug: () => {},
  })
  await router.onPrompt({ sessionID: "s1", prompt: { text: "architecture" } })
  assert.deepEqual(attempts, [
    { providerID: "anthropic", id: "claude-opus", variant: "ultra" },
    { providerID: "anthropic", id: "claude-opus" },
  ])
})

test("the unset variant 'default' is neither sent as effort nor applied as variant", async () => {
  const { run, calls } = fakeRun({
    classify: { level: "deep", source: "rules", note: null },
    apply: { level: "deep", model: "anthropic/claude-opus", effort: "default", warnings: [] },
  })
  const { router, switched } = harness(run, { providerID: "anthropic", id: "claude-sonnet", variant: "default" })
  await router.onPrompt({ sessionID: "s1", prompt: { text: "architecture" } })
  assert.deepEqual(calls.find(c => c.args[0] === "apply")?.args, ["apply", "--level", "deep", "--model", "claude-sonnet"])
  assert.deepEqual(switched, [{ sessionID: "s1", model: { providerID: "anthropic", id: "claude-opus" } }])
})

test("each prompt reads the latest previous reply, not the first one seen", async () => {
  const { run, calls } = fakeRun({
    classify: { level: "light", source: "rules", note: null },
    apply: { level: "light", model: "anthropic/claude-sonnet", effort: "low", warnings: [] },
  })
  const replies = ["first reply", "second reply"]
  const router = createOpencodeRouter({
    run,
    getSessionModel: async () => ({ providerID: "anthropic", id: "claude-sonnet" }),
    getPreviousText: async () => replies.shift() ?? "",
    switchModel: async () => {},
    warn: () => {},
    debug: () => {},
  })
  await router.onPrompt({ sessionID: "s1", prompt: { text: "rename foo" } })
  await router.onPrompt({ sessionID: "s1", prompt: { text: "rename bar" } })
  const classified = calls.filter(c => c.args[0] === "classify").map(c => JSON.parse(c.stdin).previous)
  assert.deepEqual(classified, ["first reply", "second reply"])
})

test("the floor argument uses provider/id when the config writes ids that way", async () => {
  const { run, calls } = fakeRun({
    classify: { level: "deep", source: "rules", note: null },
    apply: { level: "deep", model: "anthropic/claude-opus", effort: "high", warnings: [] },
    levels: [
      { name: "standard", model: "anthropic/claude-sonnet" },
      { name: "deep", model: "anthropic/claude-opus" },
    ],
  })
  const { router } = harness(run)
  await router.onPrompt({ sessionID: "s1", prompt: { text: "architecture" } })
  assert.deepEqual(calls.find(c => c.args[0] === "apply")?.args, [
    "apply",
    "--level",
    "deep",
    "--model",
    "anthropic/claude-sonnet",
    "--effort",
    "high",
  ])
})

test("a manual model selection turns routing off for that session only", async () => {
  const { run, calls } = fakeRun({
    classify: { level: "deep", source: "rules", note: null },
    apply: { level: "deep", model: "anthropic/claude-opus", effort: "high", warnings: [] },
  })
  const { router, switched } = harness(run)
  await router.onPrompt({ sessionID: "s1", prompt: { text: "architecture" } })
  // Our own switch echoes back as a selection of the applied model: ignored.
  router.onModelSelected({ sessionID: "s1", model: { providerID: "anthropic", id: "claude-opus" } })
  assert.equal(router.sessions.get("s1")?.off, false)
  router.onModelSelected({ sessionID: "s1", model: { providerID: "openai", id: "gpt-x" } })
  assert.equal(router.sessions.get("s1")?.off, true)
  const before = calls.length
  await router.onPrompt({ sessionID: "s1", prompt: { text: "again" } })
  assert.equal(calls.length, before)
  assert.equal(switched.length, 1)
})
