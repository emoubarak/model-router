// OpenCode V2 server plugin: route each prompt by the `model-router` command's rules. Copy this folder to
// .opencode/plugins/model-router/ in a project (or load it by path from the `plugins` list in opencode.jsonc).
// Options (plugins entry object form): `command` (how to start model-router; default `model-router` on PATH,
// or $MODEL_ROUTER_COMMAND), `config` (config file for the command), `timeoutMs` (default 8000).
// MODEL_ROUTER_DEBUG=1 logs each decision on stderr.
import { execFile } from "node:child_process"
import { Plugin } from "@opencode/plugin"
import { createOpencodeRouter, previousTextOf, sessionModelOf } from "./router.ts"

const DEBUG = process.env.MODEL_ROUTER_DEBUG === "1"

function debug(message: string): void {
  if (DEBUG) {
    console.error(`model-router: ${message}`)
  }
}

function commandOf(options: any): { binary: string; prefix: string[]; timeoutMs: number } {
  const fromOption = options?.command
  const argv: string[] = Array.isArray(fromOption)
    ? fromOption.map(String)
    : typeof fromOption === "string" && fromOption
      ? [fromOption]
      : process.env.MODEL_ROUTER_COMMAND
        ? [process.env.MODEL_ROUTER_COMMAND]
        : ["model-router"]
  return {
    binary: argv[0] ?? "model-router",
    prefix: [
      ...argv.slice(1),
      ...(typeof options?.config === "string" && options.config ? ["--config", options.config] : []),
    ],
    timeoutMs: Number(options?.timeoutMs || process.env.MODEL_ROUTER_TIMEOUT_MS || 8000) || 8000,
  }
}

export default Plugin.define({
  id: "model-router",
  async setup(ctx) {
    const { binary, prefix, timeoutMs } = commandOf((ctx as any).options)

    const run = (args: string[], stdin: string): Promise<any> =>
      new Promise((resolve, reject) => {
        const child = execFile(binary, [...prefix, ...args], { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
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

    const router = createOpencodeRouter({
      run,
      getSessionModel: async sessionID => sessionModelOf(await ctx.session.get({ sessionID } as any)),
      getPreviousText: async sessionID => previousTextOf(await ctx.session.context({ sessionID } as any)),
      switchModel: async (sessionID, model) => {
        await ctx.session.switchModel({ sessionID, model } as any)
      },
      warn: message => console.error(message),
      debug,
    })

    await ctx.session.hook("prompt", (event: any) => router.onPrompt(event))

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          signal: controller.signal,
          types: ["session.model.selected"],
        } as any)) {
          router.onModelSelected(event)
        }
      } catch {
        // The event stream ended or this build does not carry the event: manual switches are then
        // only honoured through the `apply` floor, never fought below the picked model.
      }
    })()

    debug("loaded")
    return () => controller.abort()
  },
})
