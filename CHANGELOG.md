# Changelog

## 0.5.0 (2027-01-02)

### Features

- A question with tabs takes a pick on its message and in its view. ([#75](https://github.com/stickerdaniel/telegram-agent-ui/pull/75))
- A closed question keeps its options, and a tap on another one corrects the answer. ([#76](https://github.com/stickerdaniel/telegram-agent-ui/pull/76))
- close --answer marks an answer that came as text or as a reaction with a green button. ([#77](https://github.com/stickerdaniel/telegram-agent-ui/pull/77))
- A tap on a desktop picture in a view opens it full screen, a second tap closes it. ([#105](https://github.com/stickerdaniel/telegram-agent-ui/pull/105))
- chat description sets the text on the info page of a group. ([#106](https://github.com/stickerdaniel/telegram-agent-ui/pull/106))
- pin keeps a message on top of the chat, and send --link adds a button that opens a link. ([#107](https://github.com/stickerdaniel/telegram-agent-ui/pull/107))

### Bug Fixes

- A sideways scroll right after an arrow key in a text field changes the tab. ([#88](https://github.com/stickerdaniel/telegram-agent-ui/pull/88))
- A tab that loads after you scroll opens at your place while its images still load. ([#92](https://github.com/stickerdaniel/telegram-agent-ui/pull/92))
- `view put` refuses a page that cuts off a picture on a phone or desktop screen. ([#100](https://github.com/stickerdaniel/telegram-agent-ui/pull/100))
- `view put` refuses a page that hides its desktop version on a phone. ([#102](https://github.com/stickerdaniel/telegram-agent-ui/pull/102))
- A video starts from the beginning each time its tab shows, and stops when it hides. ([#103](https://github.com/stickerdaniel/telegram-agent-ui/pull/103))
- `secret wait` ends at once on SIGTERM and SIGINT, and the form stays open. ([#104](https://github.com/stickerdaniel/telegram-agent-ui/pull/104))
- A pick in a view shows in the message at once. Run view deploy to update the view host. ([#108](https://github.com/stickerdaniel/telegram-agent-ui/pull/108))
- view put refuses a page tab that the view's theme breaks, and names --raw. ([#109](https://github.com/stickerdaniel/telegram-agent-ui/pull/109))


## 0.4.0 (2027-01-01)

### Features

- `secret ask` asks for passwords in a form, and `secret run` gives them to one command. ([#48](https://github.com/stickerdaniel/telegram-agent-ui/pull/48))
- The skill reports milestones on Telegram, not every small step. ([#62](https://github.com/stickerdaniel/telegram-agent-ui/pull/62))
- The skill shows a GitHub draft as an image before you approve it. ([#66](https://github.com/stickerdaniel/telegram-agent-ui/pull/66))
- A view with a phone screenshot before the first desktop screenshot is refused. ([#69](https://github.com/stickerdaniel/telegram-agent-ui/pull/69))
- `listen` takes messages from several chats of one bot, and `chat add` adds one. ([#70](https://github.com/stickerdaniel/telegram-agent-ui/pull/70))
- `chat photo` sets the photo of a group. ([#73](https://github.com/stickerdaniel/telegram-agent-ui/pull/73))
- The agent skill checks each HTML page of a view at phone width before sending it. ([#74](https://github.com/stickerdaniel/telegram-agent-ui/pull/74))
- The same picture sits at the same height in every page tab, and the place stays in pixels. ([#78](https://github.com/stickerdaniel/telegram-agent-ui/pull/78))
- Test a chat and its view host with `fakeBotApi`, `memoryStorage` and `launchKey`. ([#80](https://github.com/stickerdaniel/telegram-agent-ui/pull/80))
- Send what an agent writes in a repository to the group of its project. ([#81](https://github.com/stickerdaniel/telegram-agent-ui/pull/81))
- `send` and `ask` put a label below each picture, and `telegram-agent-ui/label` draws it. ([#83](https://github.com/stickerdaniel/telegram-agent-ui/pull/83))
- `ask --version-of` replaces an open question and says so on its old message. ([#85](https://github.com/stickerdaniel/telegram-agent-ui/pull/85))
- An album with a phone screenshot before the first desktop screenshot is refused. ([#94](https://github.com/stickerdaniel/telegram-agent-ui/pull/94))
- `view put` prints a picture of each page at 1280 and 390 px and refuses empty pictures. ([#98](https://github.com/stickerdaniel/telegram-agent-ui/pull/98))

### Bug Fixes

- A video over 10 MiB keeps its shape, and one without a readable size is refused. ([#61](https://github.com/stickerdaniel/telegram-agent-ui/pull/61))
- A pick between tabs without roles gets a warning, and `ask --strict` refuses it. ([#68](https://github.com/stickerdaniel/telegram-agent-ui/pull/68))
- A listener or a question keeps its lock when another process has a different time zone. ([#71](https://github.com/stickerdaniel/telegram-agent-ui/pull/71))


## 0.3.0 (2026-12-25)

### Features

- A view keeps typed comments, stays open until it expires and offers `Try again`. ([#45](https://github.com/stickerdaniel/telegram-agent-ui/pull/45))
- A view copies images and videos of other sites and refuses one that does not load. ([#46](https://github.com/stickerdaniel/telegram-agent-ui/pull/46))
- New command `react <message id> <emoji>` puts a reaction on a message, or clears it. ([#49](https://github.com/stickerdaniel/telegram-agent-ui/pull/49))
- Several people can answer in one group: the bot shows who picked what and who is missing. ([#52](https://github.com/stickerdaniel/telegram-agent-ui/pull/52))
- `send` and `ask` take `--reply-to <message id>` to reply to a message of the chat. ([#53](https://github.com/stickerdaniel/telegram-agent-ui/pull/53))
- In a group, a message that would mention a stranger is refused before it goes out. ([#55](https://github.com/stickerdaniel/telegram-agent-ui/pull/55))
- A command enters what somebody agreed to in the chat, and reactions reach the agent. ([#57](https://github.com/stickerdaniel/telegram-agent-ui/pull/57))
- `ask --recommend` colours the option you recommend, and marks it in a group. ([#59](https://github.com/stickerdaniel/telegram-agent-ui/pull/59))
- New command `delete <message id>...` deletes messages the bot sent, and only those. ([#63](https://github.com/stickerdaniel/telegram-agent-ui/pull/63))
- A pick with a comment shows as `Eli wants changes: “Smaller icons”` in the group table. ([#64](https://github.com/stickerdaniel/telegram-agent-ui/pull/64))

### Bug Fixes

- After a restart, `listen` shows an answered poll at once, not after up to 50 seconds. ([#47](https://github.com/stickerdaniel/telegram-agent-ui/pull/47))
- An answered question keeps its answer when it expires. ([#54](https://github.com/stickerdaniel/telegram-agent-ui/pull/54))
- The view draws a question like its Telegram message, HTML tags included. ([#58](https://github.com/stickerdaniel/telegram-agent-ui/pull/58))
- An answer from a view carries the time of the tap, not of its delivery. ([#60](https://github.com/stickerdaniel/telegram-agent-ui/pull/60))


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
