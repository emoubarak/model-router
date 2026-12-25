# OpenCode adapter

Routes each prompt you type in OpenCode (V2 server plugins) by the rules of your `model-router` config:
the prompt is classified at admission, `apply` decides what its level means for the session (never below the
model you picked), and the session model is switched before the request goes out. See
[docs/adapters.md](../../docs/adapters.md) for how the hook was chosen.

## Install

Copy this folder into a project's plugin folder, or reference it by path from `opencode.jsonc`:

```sh
mkdir -p .opencode/plugins/model-router
cp adapters/opencode/index.ts adapters/opencode/router.ts .opencode/plugins/model-router/
```

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/model-router/adapters/opencode",
      "options": { "command": ["model-router"], "config": "/path/to/config.toml" }
    }
  ]
}
```

`model-router` must be on the server's `PATH` (the client and the server are the same machine for a local
install). Options: `command` (default `["model-router"]`, or `$MODEL_ROUTER_COMMAND`), `config` (passed to
model-router as `--config`), `timeoutMs` (default 8000). `MODEL_ROUTER_DEBUG=1` logs each decision on stderr.

## Writing your levels for OpenCode

Model ids in `config.toml` may be written `provider/id` (for example `anthropic/claude-sonnet-5-5`) or bare;
a bare id keeps the session's provider. When the config uses the `provider/id` form, the adapter also passes
the session model that way to `apply`, so the never-below-your-pick rule sees the same id. The effort of a level becomes the model variant; if the target model
has no such variant, OpenCode refuses it and the switch is retried without one. Selecting a model by hand in
the picker turns routing off for that session, as `/model` does in the Claude Code adapter.

## Tests

```sh
node --test adapters/opencode/router.test.ts
```
