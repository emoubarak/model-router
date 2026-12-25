# Pi adapter

Extension that routes each prompt you type in Pi by the rules of your `model-router` config: on
`before_agent_start` the prompt is classified, `apply` decides what its level means for the session (never
below the model you picked), and Pi switches model (and thinking level) for the run. When the run settles,
the session gets its own model back, unless you changed it by hand meanwhile. See
[docs/adapters.md](../../docs/adapters.md) for how the hooks were chosen.

## Install

Copy this folder to Pi's global extensions folder, or load it for one run with `pi -e`:

```sh
mkdir -p ~/.pi/agent/extensions/model-router
cp adapters/pi/index.ts adapters/pi/router.ts ~/.pi/agent/extensions/model-router/
pi -e ~/.pi/agent/extensions/model-router/index.ts   # quick test
```

`model-router` must be on Pi's `PATH`. Settings come from the environment: `MODEL_ROUTER_COMMAND` (binary,
default `model-router`), `MODEL_ROUTER_CONFIG` (config file), `MODEL_ROUTER_TIMEOUT_MS` (default 8000),
`MODEL_ROUTER_DEBUG=1` (decision logs on stderr).

## Writing your levels for Pi

Model ids in `config.toml` may be written `provider/id` (for example `anthropic/claude-sonnet-4-5`) or bare;
a bare id keeps the session's provider and is also matched against Pi's available models. When the config
uses the `provider/id` form, the adapter also passes the session model that way to `apply`, so the
never-below-your-pick rule sees the same id. The effort of a
level becomes Pi's thinking level (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`); any other
word is ignored. Changing the model with `/model` or Ctrl+P during a session turns routing off until the
next session.

## Tests

```sh
node --test adapters/pi/router.test.ts
```
