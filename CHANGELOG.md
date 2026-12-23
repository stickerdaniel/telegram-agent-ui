# Changelog

<!-- towncrier release notes start -->

## 0.2.0 (2026-12-23)

### Breaking Changes

- HTML pages in a view work as web pages, and `prepareView` returns no more `warnings`. ([#42](https://github.com/stickerdaniel/telegram-agent-ui/pull/42))

### Bug Fixes

- `hook init` names each settings file it checked once, also in the root of a repository. ([#43](https://github.com/stickerdaniel/telegram-agent-ui/pull/43))


## 0.1.6 (2026-12-23)

### Bug Fixes

- A tap on a link in a view opens the link through Telegram. ([#36](https://github.com/stickerdaniel/telegram-agent-ui/pull/36))


## 0.1.5 (2026-12-22)

### Bug Fixes

- The note for an oversized Codex call says that the call was denied. ([#33](https://github.com/stickerdaniel/telegram-agent-ui/pull/33))


## 0.1.4 (2026-12-22)

### Features

- A tapped answer button turns green with its check mark. ([#27](https://github.com/stickerdaniel/telegram-agent-ui/pull/27))
- A view letters its options A, B, C and marks the recommended one from fields of its tabs. ([#28](https://github.com/stickerdaniel/telegram-agent-ui/pull/28))

### Bug Fixes

- The clock and Close stay readable above a view in light mode on iOS. ([#30](https://github.com/stickerdaniel/telegram-agent-ui/pull/30))


## 0.1.3 (2026-12-21)

### Features

- An HTML view page runs its own inline scripts with --script. ([#22](https://github.com/stickerdaniel/telegram-agent-ui/pull/22))


## 0.1.2 (2026-12-20)

### Bug Fixes

- A view at the longest ttl publishes when the view host clock runs up to a day behind. ([#20](https://github.com/stickerdaniel/telegram-agent-ui/pull/20))


## 0.1.1 (2026-12-20)

### Bug Fixes

- Runs on version 2.5.0 of the MCP server SDK and 5.2.0 of the grammY Bot API types. ([#17](https://github.com/stickerdaniel/telegram-agent-ui/pull/17))


## 0.1.0 (2026-12-20)

### Features

- View choices offer a pick with changes, and the answer carries the comment. ([#14](https://github.com/stickerdaniel/telegram-agent-ui/pull/14))
