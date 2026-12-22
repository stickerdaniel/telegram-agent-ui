# Telegram Agent UI

[![npm](https://img.shields.io/npm/v/telegram-agent-ui)](https://www.npmjs.com/package/telegram-agent-ui)
[![ci](https://github.com/stickerdaniel/telegram-agent-ui/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/stickerdaniel/telegram-agent-ui/actions/workflows/ci.yml?query=branch%3Amain)
[![publish](https://github.com/stickerdaniel/telegram-agent-ui/actions/workflows/publish.yml/badge.svg?branch=main)](https://github.com/stickerdaniel/telegram-agent-ui/actions/workflows/publish.yml?query=branch%3Amain)
[![license Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Answer your coding agent from your phone. Claude Code, Codex or any other MCP client asks in your Telegram chat, you tap a button or reply, and the agent gets a typed answer. Mocks, diffs and screenshots open as a Telegram Mini App, where you pick one as it is or with changes. The permission hook moves tool approvals from the terminal to Telegram.

## Ask your agent

`ask_question` and `get_answer` ask in the chat and wait for your tap:

```text
Ask me on Telegram whether to merge fix/lock now or wait,
then go on with my answer.
```

`publish_view` and `ask_question` with `answerIn: 'view'` let you pick inside a view:

```text
Put the three layout mocks into a Telegram view
and let me pick one there.
```

`send_message` with `files` sends the result with its images:

```text
When the build passes, send me the before and after
screenshots on Telegram.
```

## Install

```sh
npm install -g telegram-agent-ui
```

It runs on Node 20 or newer and on Bun. Create a bot with [@BotFather](https://t.me/BotFather), then pair it with your private chat:

```sh
TELEGRAM_BOT_TOKEN=<token> telegram-agent-ui init
# Open https://t.me/my_agent_bot?start=k2m4xa7qp3re on your phone and tap Start.
```

`listen` receives your taps and replies. Keep it running while agents ask:

```sh
telegram-agent-ui listen
```

## Connect Claude Code, Codex, Cursor, VS Code or OpenCode

`mcp init` writes the entry `npx telegram-agent-ui@latest mcp` into the client's user config and keeps every other setting:

```sh
telegram-agent-ui mcp init --client claude
```

`--client` takes `claude`, `codex`, `cursor`, `vscode` or `opencode`. [MCP](docs/reference.md#mcp) lists the tools and the file of each client.

## Approve tool calls on Telegram

`hook init` sends every permission prompt of Claude Code or Codex to Telegram as `Allow` and `Deny`. A prompt without an answer is denied after 570 s, 30 s before the harness gives up on the hook.

```sh
telegram-agent-ui hook init --client claude
```

Run it from a global install, in each project you use the hook in. [Harness](docs/reference.md#harness) describes the settings it reads and the guarantees it gives.

## Show mocks and diffs in a view

A view shows Markdown, a diff, a gallery or your own HTML pages as tabs. It runs as a Worker in your own Cloudflare account, which holds no bot token. `view deploy` uses your `wrangler login`:

```sh
telegram-agent-ui view deploy
telegram-agent-ui view put --tab Compact mocks/compact.html --tab Wide mocks/wide.html
telegram-agent-ui ask --view <id> --answer-in view -o Compact -o Wide question.md
```

With `--answer-in view` each option opens its tab. The bottom of the view shows `Choose Compact` and `Compact with changes`, which takes a comment that the answer carries. A tab can say that it is an option, a comparison or the option you recommend: the view then puts A, B, C before the options and marks the recommended one. [Views](docs/reference.md#views) covers themes, routes, expiry and replacement.

## FAQ

<details>
<summary>Does the bot need a server?</summary>

No. `listen` polls Telegram from your machine. The view host is optional and runs in your Cloudflare account.

</details>

<details>
<summary>Who can answer?</summary>

The users that `init` paired, listed under `users` in the config. Anyone else gets the toast `You may not answer this question`.

</details>

<details>
<summary>Can I use it from my own program?</summary>

Yes. The package entry is a pure core of builders and a reducer, and `createChat` runs it over a transport and a store. [Core](docs/reference.md#core) shows both, and a bot on grammY uses `telegram-agent-ui/grammy`.

</details>

<details>
<summary>Where are the other commands?</summary>

[CLI](docs/reference.md#cli) lists `send`, `edit`, `close`, `fetch`, `topic` and the listener's hooks for your own router.

</details>

## Reference

<a id="core"></a><a id="cli"></a><a id="views"></a><a id="mcp"></a><a id="harness"></a>
[docs/reference.md](docs/reference.md) holds every entry, command, tool and hook: [Core](docs/reference.md#core), [CLI](docs/reference.md#cli), [Views](docs/reference.md#views), [MCP](docs/reference.md#mcp) and [Harness](docs/reference.md#harness).

## License

Apache License 2.0, see [LICENSE](LICENSE).
