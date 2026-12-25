// The Pi side of model-router: classify the prompt, ask what the level means for this session, switch model.
// Everything about levels and models lives in the `model-router` command and its config.toml; this file only
// translates between Pi events and that command's `classify` / `apply` contract (the same one the Claude Code
// adapter uses). The pi wiring lives in index.ts; `host` is injected so this logic is testable without Pi.

export type RunFn = (args: string[], stdin: string) => Promise<any>
export type ModelRef = { provider: string; id: string }
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"

export interface PiHost {
  currentModel(): { provider: string; id: string } | undefined
  currentModelObj(): any
  findModel(provider: string, id: string): any
  setModel(model: any): Promise<boolean>
  setThinkingLevel(level: ThinkingLevel): void
  notify(message: string, level?: "info" | "warning" | "error"): void
}

export interface RouterDeps {
  run: RunFn
  warn(message: string): void
  debug(message: string): void
}

const THINKING: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]

// "provider/id" splits on the first slash; a bare id keeps the session's provider. No provider known: no switch.
export function parseModelRef(model: unknown, fallbackProvider?: string): ModelRef | undefined {
  if (typeof model !== "string" || !model.trim()) {
    return undefined
  }
  const trimmed = model.trim()
  const slash = trimmed.indexOf("/")
  if (slash > 0) {
    return { provider: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) }
  }
  return fallbackProvider ? { provider: fallbackProvider, id: trimmed } : undefined
}

export function thinkingOf(effort: unknown): ThinkingLevel | undefined {
  return typeof effort === "string" && THINKING.includes(effort) ? (effort as ThinkingLevel) : undefined
}

const refKey = (ref: { provider: string; id: string } | undefined) => (ref ? `${ref.provider}/${ref.id}` : "")

// The command compares model ids as written (case and provider prefix included), so the floor argument must
// use the form the config uses: `provider/id` when a level says so, the bare id otherwise.
export function normalId(model: unknown): string {
  return typeof model === "string"
    ? model.trim().toLowerCase().replace(/\[[^\]]*\]$/, "").replace(/(-\d{8}|-\d{4}-\d{2}-\d{2}|-latest)$/, "")
    : ""
}

export function floorForm(levelIds: ReadonlySet<string>, session: { provider: string; id: string }): string {
  const full = `${session.provider}/${session.id}`
  return levelIds.has(normalId(full)) ? full : session.id
}

// The end of the last assistant reply in a messages list, best effort across Pi message shapes.
export function lastAssistantText(messages: unknown): string {
  if (!Array.isArray(messages)) {
    return ""
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const message: any = messages[i]
    if (message?.role !== "assistant") {
      continue
    }
    if (typeof message.text === "string" && message.text) {
      return message.text
    }
    if (Array.isArray(message.content)) {
      const text = message.content
        .filter((part: any) => part?.type === "text" && typeof part.text === "string")
        .map((part: any) => part.text)
        .join("")
      if (text) {
        return text
      }
    }
  }
  return ""
}

export function createPiRouter(deps: RouterDeps) {
  const state = {
    off: false,
    level: undefined as string | undefined,
    previous: "",
    userModel: undefined as any,
    applied: undefined as ModelRef | undefined,
    applying: false,
    warned: new Set<string>(),
  }

  let levelIds: Set<string> | undefined
  async function floorModel(current: { provider: string; id: string } | undefined): Promise<string | undefined> {
    if (!current?.id) {
      return undefined
    }
    if (!levelIds) {
      try {
        const rows = await deps.run(["levels"], "")
        if (Array.isArray(rows)) {
          levelIds = new Set(
            rows.flatMap((level: any) => [level?.model, ...(Array.isArray(level?.also) ? level.also : [])]).map(normalId),
          )
        }
      } catch {
        return current.id
      }
    }
    return levelIds ? floorForm(levelIds, current) : current.id
  }

  const warnOnce = (key: string, message: string) => {
    if (!state.warned.has(key)) {
      state.warned.add(key)
      deps.warn(message)
    }
  }

  async function beforeAgentStart(event: any, host: PiHost): Promise<void> {
    if (event?.messageType !== "user" || state.off) {
      return
    }
    const prompt = typeof event.prompt === "string" ? event.prompt.trim() : ""
    if (!prompt) {
      return
    }
    const current = host.currentModel()
    let verdict: any
    let chosen: any
    try {
      verdict = await deps.run(
        ["classify"],
        JSON.stringify({ prompt, previous: state.previous, current: state.level ?? null }),
      )
      if (!verdict?.level) {
        deps.debug(`no level for this prompt${verdict?.note ? `: ${verdict.note}` : ""}`)
        return
      }
      const args = ["apply", "--level", String(verdict.level)]
      const floor = await floorModel(current)
      if (floor) {
        args.push("--model", floor)
      }
      chosen = await deps.run(args, "")
    } catch (error) {
      warnOnce("router", `model-router unavailable, session model stands: ${(error as Error)?.message ?? error}`)
      return
    }
    for (const warning of (chosen?.warnings as string[] | undefined) ?? []) {
      warnOnce(warning, `model-router: ${warning}`)
    }
    const target = parseModelRef(chosen?.model, current?.provider)
    if (!target) {
      warnOnce("ref", `model-router: cannot place model '${chosen?.model}' without a provider, left as it is`)
      return
    }
    if (refKey(target) === refKey(current)) {
      state.level = chosen.level ?? verdict.level
      const thinking = thinkingOf(chosen.effort)
      if (thinking && thinking !== undefined) {
        host.setThinkingLevel(thinking)
      }
      deps.debug(`${state.level} -> ${target.provider}/${target.id} (already the session model)`)
      return
    }
    const model = host.findModel(target.provider, target.id)
    if (!model) {
      warnOnce(`find:${target.provider}/${target.id}`, `model-router: model ${target.provider}/${target.id} not found in Pi, left as it is`)
      return
    }
    state.userModel ??= host.currentModelObj()
    state.applying = true
    let ok = false
    try {
      ok = await host.setModel(model)
    } finally {
      state.applying = false
    }
    if (!ok) {
      warnOnce(`set:${target.provider}/${target.id}`, `model-router: Pi refused ${target.provider}/${target.id} (no API key?), left as it is`)
      return
    }
    state.applied = target
    state.level = chosen.level ?? verdict.level
    const thinking = thinkingOf(chosen.effort)
    if (thinking) {
      host.setThinkingLevel(thinking)
    }
    host.notify(`model-router: ${state.level} -> ${target.provider}/${target.id}`)
    deps.debug(`${state.level} -> ${refKey(target)}`)
  }

  // A model change we did not ask for (the /model picker, Ctrl+P cycling) is the user's choice: routing stops
  // for this session, the model they picked stands. Our own setModel/restore sets `applying` first.
  function modelSelect(event: any): void {
    if (state.applying || !state.applied) {
      return
    }
    const next = event?.model ? { provider: String(event.model.provider ?? ""), id: String(event.model.id ?? "") } : undefined
    if (next && refKey(next) !== refKey(state.applied)) {
      state.off = true
      state.applied = undefined
      deps.debug("model changed by hand: routing off for this session")
    }
  }

  function noteReply(messages: unknown): void {
    const text = lastAssistantText(messages)
    if (text) {
      state.previous = text.slice(-2000)
    }
  }

  // After the run settles, give the session its own model back when the user did not change it meanwhile:
  // the next prompt then starts from their pick, and `apply` (with the floor) decides from there.
  async function agentSettled(host: PiHost): Promise<void> {
    if (!state.applied || !state.userModel) {
      return
    }
    if (refKey(host.currentModel()) !== refKey(state.applied)) {
      state.applied = undefined
      return
    }
    const back = state.userModel
    const applied = state.applied
    state.applied = undefined
    state.applying = true
    try {
      await host.setModel(back)
    } finally {
      state.applying = false
    }
    deps.debug(`restored ${applied.provider}/${applied.id} -> session model`)
  }

  return { beforeAgentStart, modelSelect, noteReply, agentSettled, state }
}
