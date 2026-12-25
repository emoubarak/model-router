// Pi extension: route each prompt by the `model-router` command's rules. Copy this folder to
// ~/.pi/agent/extensions/model-router/ (or load with `pi -e ./index.ts`). Options come from the environment:
// MODEL_ROUTER_COMMAND (binary, default `model-router` on PATH), MODEL_ROUTER_CONFIG (config file),
// MODEL_ROUTER_TIMEOUT_MS (default 8000), MODEL_ROUTER_DEBUG=1 for decision logs on stderr.
import { execFile } from "node:child_process"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { createPiRouter, type PiHost } from "./router.ts"

const DEBUG = process.env.MODEL_ROUTER_DEBUG === "1"
const TIMEOUT_MS = Number(process.env.MODEL_ROUTER_TIMEOUT_MS || 8000) || 8000

function debug(message: string): void {
  if (DEBUG) {
    console.error(`model-router: ${message}`)
  }
}

function run(args: string[], stdin: string): Promise<any> {
  const binary = process.env.MODEL_ROUTER_COMMAND || "model-router"
  const argv = [...(process.env.MODEL_ROUTER_CONFIG ? ["--config", process.env.MODEL_ROUTER_CONFIG] : []), ...args]
  return new Promise((resolve, reject) => {
    const child = execFile(binary, argv, { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || "").trim().replace(/^model-router: /, "")
        reject(new Error(detail || error.message))
        return
      }
      try {
        resolve(JSON.parse(stdout))
      } catch {
        reject(new Error("model-router returned output that is not JSON"))
      }
    })
    child.stdin?.end(stdin)
  })
}

export default function (pi: ExtensionAPI) {
  const router = createPiRouter({
    run,
    warn: message => console.error(message),
    debug,
  })

  const hostOf = (ctx: any): PiHost => ({
    currentModel: () => (ctx.model ? { provider: String(ctx.model.provider), id: String(ctx.model.id) } : undefined),
    currentModelObj: () => ctx.model,
    findModel: (provider, id) =>
      ctx.modelRegistry?.find?.(provider, id) ??
      ctx.modelRegistry?.getAvailable?.().find((m: any) => m.id === id),
    setModel: model => pi.setModel(model),
    setThinkingLevel: level => pi.setThinkingLevel(level),
    notify: (message, level) => ctx.ui?.notify?.(message, level ?? "info"),
  })

  pi.on("before_agent_start", async (event: any, ctx: any) => {
    await router.beforeAgentStart(event, hostOf(ctx))
  })
  pi.on("model_select", async (event: any) => {
    router.modelSelect(event)
  })
  pi.on("agent_end", async (event: any) => {
    router.noteReply(event.messages)
  })
  pi.on("agent_settled", async (_event: any, ctx: any) => {
    await router.agentSettled(hostOf(ctx))
  })
}
