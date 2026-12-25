# Harness adapters: who can change the model per prompt

`route` and `run` already work with any agent. An adapter is the extra piece that routes each prompt you type by
itself, inside the harness. Every adapter calls the same two verbs of the `model-router` command: `classify`
(prompt in, level out) then `apply` (what a level means for a session already on a model, never below the model
the user picked). What differs is only how each harness exposes a prompt and a model switch.

Surveyed on 2026-12-25 against the official documentation of each harness, and the versions installed on the
machine that built the adapters (OpenCode v2.6.7, Pi 1.10.0, Codex CLI 0.173.0).

| Harness | Hook that sees the prompt | Can change the model for that prompt | Adapter |
|---|---|---|---|
| Claude Code | plugin hooks (`prompt.submit`, `turn.step`) | yes, per turn, session model untouched | `variants/default/` (see [README](../README.md#claude-code-adapter)) |
| OpenCode (V2) | server plugin `session.hook("prompt")` | yes, `ctx.session.switchModel` at admission | [`adapters/opencode/`](../adapters/opencode/) |
| Pi | extension `before_agent_start` | yes, `pi.setModel()` before the run starts | [`adapters/pi/`](../adapters/pi/) |
| Codex | `UserPromptSubmit`, `PreModelRequest` | **no** (see below) | none possible today |

## OpenCode V2

Source: [server plugins](https://opencode.ai/docs/build/plugins/server).

- The `prompt` session hook runs once per prompt, at admission, before attachment and skill resolution. It
  receives the prompt text and can edit it. Provider scoping is unavailable there because model resolution
  happens after admission, which is exactly where the router needs to act next.
- `ctx.session.switchModel({ sessionID, model })` changes the model used by subsequent requests, across
  providers. Called from the `prompt` hook (during admission, before the request is built), it decides the
  model of the prompt being admitted.
- There is also an experimental `experimental.model.resolve` hook that substitutes the model of one request,
  but only within the same provider, and the session keeps its selected model. The adapter does not use it:
  `switchModel` covers the cross-provider case the resolve hook cannot, and one mechanism is enough.

Limits of the OpenCode adapter: effort becomes the model `variant`, and a variant the model does not have is
refused by OpenCode, so the adapter retries the switch without it. A model selected by hand in the picker is
heard through the `session.model.selected` event and turns routing off for that session.

## Pi

Source: [extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md).

- `before_agent_start` fires before a run starts, after input handling and prompt-template expansion, and
  carries the expanding prompt (`event.messageType` is `"user"` for typed prompts).
- `pi.setModel(model)` sets the model of the current session; the change is recorded in the session history
  and restored when the session resumes, but it does not change the `defaultProvider`/`defaultModel` of new
  sessions. `pi.setThinkingLevel()` does the same for the thinking level, clamped to the model. The model
  object comes from `ctx.modelRegistry.find(provider, id)`.
- Because `setModel` sticks to the session, the adapter records the session's own model before switching and
  restores it at `agent_settled` (the final idle boundary; `agent_end` can still be followed by retries or
  queued work), unless the user changed the model by hand meanwhile. A `model_select` that the adapter did
  not cause turns routing off for the session.

## Codex: no adapter, and why

Source: [hooks](https://developers.openai.com/codex/hooks).

- `PreModelRequest` and `PostModelRequest` run for each model request attempt and receive the active `model`,
  but the documentation is explicit: "Hook output is diagnostic only. It can't change the model's context or
  block a request." There is no model field to set.
- `UserPromptSubmit` runs before a prompt is sent and can add `additionalContext` or block the prompt. It has
  no output that changes the model either.
- No other hook event carries a model-setting output; `/model` changes the model by hand only.

So Codex cannot route per prompt from a hook today. What works from outside: `model-router route` prints the
level and model to launch with (`codex --model <id>`), and `model-router run` with an `[engine]` of type
`command` sends the task to Codex itself. If Codex ever lets a hook set the model (for example on
`PreModelRequest` or `UserPromptSubmit`), an `adapters/codex/` folder calling the same `classify` and `apply`
verbs is the place it would go.
