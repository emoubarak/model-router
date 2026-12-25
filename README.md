# model-router

<p align="center"><img src="docs/banner.svg" alt="model-router: Your rules decide which model gets each task" width="640"></p>

[![tests](https://github.com/emoubarak/model-router/actions/workflows/tests.yml/badge.svg)](https://github.com/emoubarak/model-router/actions/workflows/tests.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

**Send "rename this" and "redesign this" to different models, by rules you write.**

- **Your levels, in one file.** Names, model ids, effort and patterns are yours. An optional decision model takes what no rule settles.
- **Any agent or endpoint.** `route` answers with JSON, `run` sends the task to a command line agent or an OpenAI-compatible endpoint.
- **Harness adapters** route each prompt you type in Claude Code, OpenCode and Pi, and never go below the model you picked.

```text
$ echo 'rename foo to bar' \
  | ./model-router \
    --config examples/config.toml \
    route \
  | jq -c '{level, model}'
{"level":"light","model":"your-small-model"}
$ echo 'find the root cause of this deadlock' \
  | ./model-router \
    --config examples/config.toml \
    route \
  | jq -c '{level, model}'
{"level":"deep","model":"your-strongest-model"}
# the same small task, from a session
# where you picked your-main-model
$ echo 'rename foo to bar' \
  | ./model-router \
    --config examples/config.toml \
    route --floor your-main-model \
  | jq -c '{level, model}'
{"level":"light","model":"your-main-model"}
```

It is not [skill-router](https://github.com/emoubarak/skill-router), which suggests skills.

## Install

Linux or macOS, Python 3.11 or later, no dependencies.

```sh
git clone https://github.com/emoubarak/model-router
mkdir -p ~/.local/bin
ln -s "$PWD/model-router/model-router" ~/.local/bin/model-router   # or: uv tool install ./model-router
mkdir -p ~/.config/model-router
cp -n model-router/examples/config.toml ~/.config/model-router/config.toml   # then put your model ids in it
model-router install
model-router doctor
```

With the example config, `doctor` prints (the path is yours):

```
[ok] python: 3.14
[ok] config: ~/.config/model-router/config.toml: light, standard, deep
[ok] classifier: rules
[warning] catalog: no [catalog] source: unknown ids cannot be detected
```

## Use

```sh
printf 'rename foo to bar' | model-router route          # level, model, effort and warnings, as JSON
printf 'why does this deadlock?' | model-router run      # the same, then sent to that level's engine
model-router route --floor your-main-model "fix a typo"  # never below the model you picked
model-router models                                      # unknown or superseded model ids
```

Put a private task on stdin, not on the command line. `model-router --help` lists every verb.

### Claude Code adapter

A plugin that routes each prompt you type. It calls the command above, so both read the same rules.

```sh
python3 tools/build.py
claude --plugin-dir dist/model-router
```

To load it in every session, build into your skills folder with `--out ~/.claude/skills/model-router`. Needs Claude
Code with plugin hooks modules (tested with 2.1.357). See [docs/instance.md](docs/instance.md).

- `/route auto|off|<level>`.
- Your choice wins: `/model`, `/effort`, their pickers, an effort changed with the keyboard, or `--model` and `--effort`
  at launch turn routing off.
- **Never below the model you picked.** Routing only replaces your session's model with a strictly higher one, never
  lowers your effort, and leaves a model it cannot place alone. So start sessions on the lowest model you
  accept and let it move up. `/route <level>` is a choice of yours and can go lower.
- Inside a conversation the model only moves up, because a switch writes the history to the prompt cache again.

### OpenCode and Pi adapters

Same contracts, other harnesses: [`adapters/opencode/`](adapters/opencode/README.md) (V2 server plugin, switches the
session model at prompt admission) and [`adapters/pi/`](adapters/pi/README.md) (extension, switches model and thinking
level per run, then gives the session its model back). Codex has no hook that can change the model per prompt, so it
has no adapter; [docs/adapters.md](docs/adapters.md) gives the survey and sources.

## Configuration

`~/.config/model-router/config.toml`; `MODEL_ROUTER_HOME` moves the folder, `MODEL_ROUTER_CONFIG` names the file. Keys go
in `secrets.env` beside it (mode 600) or in the environment.

| Table | What it sets |
|---|---|
| `[[levels]]` | weakest first: `name`, `model`, `effort`, `criteria`, `also` (ids that count as this level), `min_confidence`, `explicit_only`, `engine` |
| `[engine]` | what `run` calls: `type = "command"` (any CLI agent, `{model}` and `{effort}` filled in) or `"openai"` (any compatible endpoint: `base_url`, `api_key_env`) |
| `[classifier]` | `type = "rules"` (default) or `"model"` (below). `"engine"` and `"systemone"` ask a model without trying the rules first |
| `[[rules]]`, `default_level` | for `rules`: `pattern` and `level` |
| `[safety]` | `sensitive_pattern`, `sensitive_level`, `keep_effort` |
| `[catalog]`, `[superseded]` | where existing ids are listed (`url`, `command`, `file`), and replacements you declare |

### Decide with a model

With `type = "model"`, a matching rule still decides, for free. Anything else is put to a decision model:

| `provider` | Needs | Key read from |
|---|---|---|
| `jev` (default) | nothing else | `TYPESAFE_API_KEY` |
| `openrouter`, `openai` | `model` | `OPENROUTER_API_KEY`, `OPENAI_API_KEY` |
| `ollama` | `model` | none |
| `custom` | `base_url`, `model` | `key_env`, if set |
| `command` | `command`, and `model` if it holds `{model}` | your agent's own |

It gets 5 seconds (`timeout_ms`). If it fails, the level stays as it is and `note` says why.

A configured id is reported as superseded when the catalog, a session or `[superseded]` shows a higher version of it, and
as unknown when a catalog is configured and does not list it. Without a catalog, unknown ids cannot be detected.

A 0.1 `config.json` is converted with `model-router migrate config.json`; `tools/build.py --instance` does it by itself.

## Scope

- Owns the choice of level, model and effort, and, in the Claude Code adapter, `/route` and a cost report.
- Leaves running the task to the engine or the harness. Does not route subagents or load skills.
- Hook adapters exist for Claude Code, OpenCode and Pi. Codex has none (no hook can set its model); any other harness or script uses `route` or `run`.

## Data sources

| Data | Source | How | Why not an official API |
|---|---|---|---|
| Task and end of the previous reply | the caller | stdin, or a harness hook adapter | |
| Verdict | local rules, or the decision model of the provider you picked | local, or HTTPS | |
| Model ids | your `[catalog]`, and models seen in sessions (`~/.local/state/model-router`) | file, command or `/models` | |
| Cost report | local transcripts under `~/.claude/projects`, prices in `replay/prices.json` | file reads | |

With `rules`, nothing leaves your machine. With another classifier, the prompt and the end of the previous reply are
sent to the service you configured, with token-shaped strings masked. A prompt matching `sensitive_pattern` is never
sent. Masking is pattern matching: it does not recognise an ordinary password in the previous reply.

## Works with

Nothing required. Works with any CLI agent or OpenAI-compatible endpoint you name; without an `[engine]`, `route` still
works and `run` does not.

## Tests

```sh
python3 -m unittest discover -s tests
node --test adapters/opencode/router.test.ts adapters/pi/router.test.ts
python3 tools/build.py && claude plugin test dist/model-router
```

Both run offline: classifiers, the command and the harness are stubbed.

## Limits

- The launch-flag check of the adapter reads `/proc/self/cmdline`, so it works on Linux only.
- The adapter starts the command once per prompt and once per new (level, model, effort).
- Versions are read from model ids. A vendor that renames a line instead of numbering it needs `[superseded]`.

## License

MIT
