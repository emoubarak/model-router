# Your own configuration

The engine is this repository. Your settings live in a folder of your own, laid over the default variant at
build time. The clone's `instance/` folder is ignored by git, so it is a good place for them (`--instance instance`):

```
my-router/
  config.json                  merged over variants/default/settings.json
  .claude-plugin/plugin.json   optional: your own name, version, description
  hooks/router.test.ts         optional: tests written for your settings
```

```bash
python3 tools/build.py --instance ~/my-router --out ~/.claude/skills/model-router
python3 tools/build.py --instance ~/my-router --out ~/.claude/skills/model-router --check
```

Any file of the variant can be replaced by putting a file at the same path in your folder, except its `README.md` and
`.gitignore`, which stay your own notes. In `config.json`, objects are
merged key by key; strings, numbers and lists replace the default. The config is written into the plugin when it is
built, so rebuild after a change.

| Variable | Meaning | Default |
|---|---|---|
| `MODEL_ROUTER_INSTANCE` | your folder (same as `--instance`) | none |
| `MODEL_ROUTER_OUT` | output folder (same as `--out`) | `dist/<plugin name>` |

Both variables are ignored when `--variant` is given. Keep your folder for this config only: everything in it is copied
into the plugin.

## What goes where

The folder may hold a `config.toml` (the keys are in the [README](../README.md#configuration)): it is copied into the
plugin, which passes it to `model-router`. Without one, the command reads its usual config.

`config.json` sets the plugin's own settings: `text` (every line it shows; `{name}` placeholders are filled in),
`defaultMode` (`auto`, `off` or a level), `people` (prompt origins that are classified), `envOnly` (origins classified
only when `CLAUDE_ROUTE=auto`), `command` (how to start `model-router`; by default this clone) and `timeoutMs`.

A `config.json` from 0.1 (`routes`, `classifier`, `request`, `sensitivePattern`) still builds: those keys are converted
into `config.toml`. Its `hooks/router.test.ts`, if any, tests 0.1 behaviour and needs rewriting.

## A variant kept elsewhere

A variant has its own levels and classifier, without the command. It is a folder with `.claude-plugin/plugin.json`, `hooks/` (`hooks.json`, `register.ts`, `classify.ts` holding the
`// @@LEVELS@@` marker, `variant.ts`, tests, and `turn.ts` if its levels come from outside; else `core/turn.ts` is used) and `types/`. `variant.ts` exports `config` (see `RouterConfig` in
`core/router-core.ts`) and `classifyPrompt`. Use it to classify prompts another way while keeping the state machine:

```bash
python3 tools/build.py --variant ~/my-variants/other --out /where/the/plugin/goes
```

`settings.json` is optional in your own variant.

## Cost report

`replay/replay.py` (inside the built plugin) reads `~/.claude/projects`. `MODEL_ROUTER_TRANSCRIPTS` replaces that glob and
`MODEL_ROUTER_PRICES` overrides the prices of `replay/prices.json`. To set them for good, put `replay/replay.json` in your folder:

```json
{ "transcripts": ["~/.claude/projects/*/*.jsonl", "~/other-machine/projects/*/*.jsonl"] }
```
