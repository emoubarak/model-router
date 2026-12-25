// The OpenCode side of model-router: classify the prompt at admission, ask what the level means for this
// session, switch the session model. Everything about levels and models lives in the `model-router` command
// and its config.toml; this file only translates between OpenCode events and that command's `classify` /
// `apply` contract (the same one the Claude Code and Pi adapters use). The plugin wiring lives in index.ts;
// the OpenCode calls are injected so this logic is testable without OpenCode.

export type RunFn = (args: string[], stdin: string) => Promise<any>
export type ModelRef = { providerID: string; id: string; variant?: string }

export interface OpencodeDeps {
  run: RunFn
  getSessionModel(sessionID: string): Promise<ModelRef | undefined>
  getPreviousText(sessionID: string): Promise<string>
  switchModel(sessionID: string, model: ModelRef): Promise<void>
  warn(message: string): void
  debug(message: string): void
}

type SessionState = {
  off: boolean
  level?: string
  previous: string
  applied?: string
  warned: Set<string>
}

const refKey = (ref: { providerID: string; id: string } | undefined) => (ref ? `${ref.providerID}/${ref.id}` : "")

// The command compares model ids as written (case and provider prefix included), so the floor argument must
// use the form the config uses: `provider/id` when a level says so, the bare id otherwise.
export function normalId(model: unknown): string {
  return typeof model === "string"
    ? model.trim().toLowerCase().replace(/\[[^\]]*\]$/, "").replace(/(-\d{8}|-\d{4}-\d{2}-\d{2}|-latest)$/, "")
    : ""
}

export function floorForm(levelIds: ReadonlySet<string>, session: { providerID: string; id: string }): string {
  const full = `${session.providerID}/${session.id}`
  return levelIds.has(normalId(full)) ? full : session.id
}

// "provider/id" splits on the first slash; a bare id keeps the session's provider. No provider known: no switch.
export function parseModelRef(model: unknown, fallbackProvider?: string): { providerID: string; id: string } | undefined {
  if (typeof model !== "string" || !model.trim()) {
    return undefined
  }
  const trimmed = model.trim()
  const slash = trimmed.indexOf("/")
  if (slash > 0) {
    return { providerID: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) }
  }
  return fallbackProvider ? { providerID: fallbackProvider, id: trimmed } : undefined
}

function modelOf(raw: any): any {
  const data = raw?.data ?? raw
  return data?.model ?? raw?.info?.model ?? data?.info?.model ?? raw?.session?.model
}

export function sessionModelOf(raw: unknown): ModelRef | undefined {
  const model = modelOf(raw as any)
  if (!model || typeof model.id !== "string") {
    return undefined
  }
  const providerID = model.providerID ?? model.provider
  return {
    providerID: typeof providerID === "string" ? providerID : "",
    id: model.id,
    ...(typeof model.variant === "string" && model.variant ? { variant: model.variant } : {}),
  }
}

// The end of the last assistant reply, best effort across the shapes session context can take.
export function previousTextOf(raw: unknown): string {
  const data: any = (raw as any)?.data ?? raw
  const messages = Array.isArray(data) ? data : Array.isArray(data?.messages) ? data.messages : []
  for (let i = messages.length - 1; i >= 0; i--) {
    const item: any = messages[i]
    const role = item?.role ?? item?.info?.role
    if (role !== "assistant") {
      continue
    }
    if (typeof item.text === "string" && item.text) {
      return item.text
    }
    const parts = item.parts ?? item.content
    if (Array.isArray(parts)) {
      const text = parts
        .filter((part: any) => (part?.type === "text" || part?.type === undefined) && typeof part.text === "string")
        .map((part: any) => part.text)
        .join("")
      if (text) {
        return text
      }
    }
    if (typeof item.content === "string" && item.content) {
      return item.content
    }
  }
  return ""
}

function selectedOf(raw: any): { sessionID?: string; model?: ModelRef } {
  const sessionID = raw?.sessionID ?? raw?.info?.id ?? raw?.data?.sessionID ?? raw?.session?.id
  return { sessionID: typeof sessionID === "string" ? sessionID : undefined, model: sessionModelOf(raw) }
}

export function createOpencodeRouter(deps: OpencodeDeps) {
  const sessions = new Map<string, SessionState>()

  const stateOf = (sessionID: string): SessionState => {
    let state = sessions.get(sessionID)
    if (!state) {
      state = { off: false, previous: "", warned: new Set() }
      sessions.set(sessionID, state)
    }
    return state
  }

  let levelIds: Set<string> | undefined
  async function floorModel(sessionModel: ModelRef | undefined): Promise<string | undefined> {
    if (!sessionModel?.id) {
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
        return sessionModel.id
      }
    }
    return levelIds ? floorForm(levelIds, sessionModel) : sessionModel.id
  }

  const warnOnce = (state: SessionState, key: string, message: string) => {
    if (!state.warned.has(key)) {
      state.warned.add(key)
      deps.warn(message)
    }
  }

  async function onPrompt(event: any): Promise<void> {
    const sessionID = event?.sessionID
    const text = typeof event?.prompt?.text === "string" ? event.prompt.text.trim() : ""
    if (typeof sessionID !== "string" || !text || text.startsWith("/")) {
      return
    }
    const state = stateOf(sessionID)
    if (state.off) {
      return
    }
    const sessionModel = await deps.getSessionModel(sessionID).catch(() => undefined)
    // The previous reply moves on every turn: read it again for each prompt, and only fall back to the
    // last one seen when the context cannot be read this time.
    const fetched = (await deps.getPreviousText(sessionID).catch(() => "")).slice(-2000)
    if (fetched) {
      state.previous = fetched
    }
    let verdict: any
    let chosen: any
    try {
      verdict = await deps.run(
        ["classify"],
        JSON.stringify({ prompt: text, previous: state.previous, current: state.level ?? null }),
      )
      if (!verdict?.level) {
        deps.debug(`no level for this prompt${verdict?.note ? `: ${verdict.note}` : ""}`)
        return
      }
      const args = ["apply", "--level", String(verdict.level)]
      const floor = await floorModel(sessionModel)
      if (floor) {
        args.push("--model", floor)
      }
      // OpenCode calls the unset variant "default": it carries no effort, and sending it as the session
      // effort would make `apply` keep it instead of the level's own effort.
      if (sessionModel?.variant && sessionModel.variant !== "default") {
        args.push("--effort", sessionModel.variant)
      }
      chosen = await deps.run(args, "")
    } catch (error) {
      warnOnce(state, "router", `model-router unavailable, session model stands: ${(error as Error)?.message ?? error}`)
      return
    }
    for (const warning of (chosen?.warnings as string[] | undefined) ?? []) {
      warnOnce(state, warning, `model-router: ${warning}`)
    }
    const target = parseModelRef(chosen?.model, sessionModel?.providerID)
    if (!target) {
      warnOnce(state, "ref", `model-router: cannot place model '${chosen?.model}' without a provider, left as it is`)
      return
    }
    state.level = chosen.level ?? verdict.level
    const variant =
      typeof chosen.effort === "string" && chosen.effort && chosen.effort !== "default" ? chosen.effort : undefined
    const unchanged =
      refKey(target) === refKey(sessionModel) && (!variant || variant === sessionModel?.variant)
    if (unchanged) {
      deps.debug(`${state.level} -> ${refKey(target)} (already the session model)`)
      return
    }
    try {
      await deps.switchModel(sessionID, variant ? { ...target, variant } : target)
    } catch {
      try {
        await deps.switchModel(sessionID, target)
      } catch (error) {
        warnOnce(state, `switch:${refKey(target)}`, `model-router: OpenCode refused ${refKey(target)}, left as it is (${(error as Error)?.message ?? error})`)
        return
      }
    }
    state.applied = refKey(target)
    deps.debug(`${state.level} -> ${refKey(target)}${variant ? ` (${variant})` : ""}`)
  }

  // A model selection we did not ask for (the model picker) is the user's choice: routing stops for that
  // session. Our own switchModel selects the applied model, so it compares equal and is ignored.
  function onModelSelected(raw: any): void {
    const { sessionID, model } = selectedOf(raw)
    if (!sessionID || !model) {
      return
    }
    const state = sessions.get(sessionID)
    if (state?.applied && refKey(model) !== state.applied) {
      state.off = true
      state.applied = undefined
      deps.debug("model changed by hand: routing off for this session")
    }
  }

  return { onPrompt, onModelSelected, sessions }
}
