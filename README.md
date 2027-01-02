# Telegram Agent UI

[![npm](https://img.shields.io/npm/v/telegram-agent-ui)](https://www.npmjs.com/package/telegram-agent-ui)
[![ci](https://github.com/stickerdaniel/telegram-agent-ui/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/stickerdaniel/telegram-agent-ui/actions/workflows/ci.yml?query=branch%3Amain)
[![publish](https://github.com/stickerdaniel/telegram-agent-ui/actions/workflows/publish.yml/badge.svg?branch=main)](https://github.com/stickerdaniel/telegram-agent-ui/actions/workflows/publish.yml?query=branch%3Amain)
[![license Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Answer your coding agent from your phone. Claude Code, Codex or another agent asks in your private Telegram chat, or in a group where several people pick and a table shows who chose what. You tap a button or reply, and the agent gets a typed answer. Plans, diffs, screenshots and custom HTML pages open in a tabbed view from the chat. You pick a tab as your answer, with a comment if you want changes. A hook sends Claude Code and Codex permission prompts to Telegram with `Allow` and `Deny`.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/banner/banner-dark.webp">
    <img src="docs/banner/banner-light.webp" width="100%" alt="Animation of three Telegram cards: tapping 'Merge now' on 'Merge it now or wait for the CI run?' turns the button green, a permission prompt for git push origin fix/lock is allowed, and a view switches between layouts A, B and C before one is picked.">
  </picture>
</p>

## Install

```sh
npm install -g telegram-agent-ui
```

It runs on Node 20 or newer and on Bun. Create a bot with [@BotFather](https://t.me/BotFather), then pair it with your private chat:

```sh
TELEGRAM_BOT_TOKEN=<token> telegram-agent-ui init
# Open https://t.me/<your_bot>?start=k2m4xa7qp3re on your phone and tap Start.
```

`listen` receives your taps and replies. Keep it running while agents ask:

```sh
telegram-agent-ui listen
```

Add the [telegram-agent-ui skill](skills/telegram-agent-ui/SKILL.md) to your agent. It tells the agent when to reach you on Telegram and which command to run:

```sh
npx skills add stickerdaniel/telegram-agent-ui
```

## Ask your agent

`ask` sends a question. `wait` waits for your answer:

```text
Ask me on Telegram whether to merge fix/lock now or wait,
then go on with my answer.
```

`view put` publishes a view. `ask --view` lets you pick on the message or inside the view:

```text
Put the three layout mocks into a Telegram view
and let me pick one there.
```

`send --file` sends a message with files:

```text
When the build passes, send me the before and after
screenshots on Telegram.
```

`delete` removes messages that the bot sent in the last 48 hours:

```text
Delete the screenshots you sent me on Telegram.
```

`secret ask` opens a one-time form for a password or token in your private chat. `secret run` passes the value to a command without showing it to the chat or the agent. The form needs the view host from `view deploy` ([Secrets](docs/reference.md#secrets)):

```text
Ask me on Telegram for the staging registry token,
then log in and push the image.
```

## Approve tool calls on Telegram

`hook init` writes the hook into Claude Code or Codex settings. The hook sends permission prompts to Telegram: tool name and input with `Allow` and `Deny`. Oversized calls get a Telegram note without buttons: Claude Code asks in the terminal and Codex denies them. Unanswered prompts are denied after 570 s, before the harness cancels the hook at 600 s.

```sh
telegram-agent-ui hook init --client claude
```

Run it from a global install, in each project you use the hook in. [Harness](docs/reference.md#harness) describes the settings it reads and the guarantees it gives.

## Show mocks and diffs in a view

A view shows Markdown, a diff, a gallery or your own HTML pages as tabs. It runs as a Worker in your own Cloudflare account, which holds no bot token. `view deploy` uses your `wrangler login`:

```sh
telegram-agent-ui view deploy
telegram-agent-ui view put \
  --tab-json '{"label":"Compact","file":"mocks/compact.html","role":"option"}' \
  --tab-json '{"label":"Wide","file":"mocks/wide.html","role":"option","recommended":true}'
telegram-agent-ui ask --view <id> -o Compact -o Wide question.md
```

A tab is an `option` or a `comparison`. The view puts A, B, C before the options and marks the recommended one. Each option belongs to the tab of its label. You can pick on the message or in the view. The bottom of the view shows `Choose A` and `A with changes`, which takes a comment that the answer carries. [Views](docs/reference.md#views) covers themes, routes, expiry and replacement.

## Decide together in a group

Set `chat` in the config to the id of a group and list its people under `users`, as many as you want. A question with options then carries a table: who picked which option, who wants changes and who has not picked yet.

```text
Ask the group on Telegram whether to ship Compact or Wide.
Dana decides, and everybody else can vote.
```

`ask --decider <user id>` lets the choice of one person answer the question. When somebody agrees in the chat instead of tapping, the agent enters it with `pick`. [In a group](docs/reference.md#in-a-group) covers the setup.

## Connect a client over MCP

<a id="connect-claude-code-codex-cursor-vs-code-or-opencode"></a>
The skill is the default. Clients without skills send, ask, publish views and fetch files over MCP. You still run `init`, `listen` and `view deploy` in the shell. `mcp init` writes the entry `npx telegram-agent-ui@latest mcp` into the client's user config and keeps every other setting:

```sh
telegram-agent-ui mcp init --client claude
```

`--client` takes `claude`, `codex`, `cursor`, `vscode` or `opencode`. [MCP](docs/reference.md#mcp) lists the tools and each client's config file.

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

[CLI](docs/reference.md#cli) lists `send`, `edit`, `close`, `fetch`, `react`, `topic` and the listener's hooks for your own router.

</details>

## Reference

<a id="core"></a><a id="cli"></a><a id="views"></a><a id="mcp"></a><a id="harness"></a>
[docs/reference.md](docs/reference.md) holds every entry, command, tool and hook: [Core](docs/reference.md#core), [CLI](docs/reference.md#cli), [Views](docs/reference.md#views), [MCP](docs/reference.md#mcp) and [Harness](docs/reference.md#harness).

## License

Apache License 2.0, see [LICENSE](LICENSE).
