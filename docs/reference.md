# Reference

Every entry, command, tool and hook of telegram-agent-ui. The [README](../README.md) shows how to install it and connect an agent. `facts/` holds the records the design rests on.

## Core

The entry `telegram-agent-ui` is the pure core: builders, `render`, `renderEdit`, `reduce`, `locate`, `classify` and `parseQuestion`. It makes no request and imports no Node API. A consumer runs the returned calls with its own transport and keeps the question in its own store, under a lock per question.

```ts
import { choice, reduce, render, renderEdit } from 'telegram-agent-ui';

const spec = choice({ markdown: 'Merge `fix/lock` now?' }, [{ label: 'Merge', style: 'primary' }, { label: 'Wait' }]);
const at = { chat: 111, ref: 'merge1' };

// The calls that send it: the body with its buttons, then any files.
const { steps, warnings } = render(spec, at);

// The question's state, event by event.
let { question } = reduce(undefined, { type: 'ask', spec, ...at, allow: [111] }, { now: Date.now() });
({ question } = reduce(question, { type: 'sent', sent: { chat: 111, message: 632, files: [], ref: 'merge1' } }, { now: Date.now() }));

// A tap from getUpdates: `calls` holds the toast, `handled` the answer.
const { question: answered, calls, handled } = reduce(question, { type: 'input', update }, { now: Date.now() });

// The edit that shows the mark on the picked button.
if (answered && answered.shown.want > answered.shown.done) await call(renderEdit(answered));
```

Labels in another language go through `mergeLabels({ yes: 'Ja', no: 'Nein' })`, which checks each label once. The view labels `choose`, `chooseChanged` and `confirmChanged` put the option where `{option}` stands, or after a label without it.

`createChat` is that loop over a transport and a store. It keeps nothing in memory that a restart needs: every method that touches a question takes the store's lock of `q:<ref>`, stores the new state and only then calls Telegram. `flush` repairs every message that does not show its question's state and delivers every answer that `onAnswer` has not received. Sends and edits of one chat start at least 1 s apart within a process. A non-photo attachment may have 50,000,000 bytes, the cloud Bot API's limit; `fileLimit: 2_000_000_000` raises it for a local server.

```ts
import { createChat, yesNo } from 'telegram-agent-ui';
import { fileStore } from 'telegram-agent-ui/store/file';

const chat = createChat({ call, store: fileStore(dir), chat: 111, onAnswer: async (answer) => console.log(answer.delivery, answer.answer) });

const outcome = await chat.send(yesNo({ markdown: 'Deploy `main` now?' }), { meta: { session: 's1' } });
// { kind: 'ok', ref: 'k7q2m4xa', status: 'pending', sent: { chat: 111, message: 632, files: [], ref: 'k7q2m4xa' }, warnings: [] }

// In the one process that polls getUpdates, which stops on TokenRefused:
await chat.flush({ restart: true }); // at start: repairs, and renews spent delivery attempts
await chat.handle(update); // a tap: the toast, the stored answer, the mark on the button
await chat.flush(); // onAnswer gets { ref, seq, answer, by, meta, delivery: 'k7q2m4xa:1' }

// In any other process on the same store:
await chat.wait('k7q2m4xa', { seconds: 10 }); // { status: 'answered', answer: { kind: 'choice', index: 0, label: 'Yes', value: 'yes' }, ... }
```

Bun imports the TypeScript sources. Node 20 and newer import the JavaScript and declarations in `dist/`, which `bun run build` writes; `bun run test:node` builds them, imports all 13 entries with `node` and runs the bin and its MCP server.

## CLI

`init` pairs a bot from @BotFather with your private chat. It reads the token from `TELEGRAM_BOT_TOKEN` or stdin, prints a link that opens the bot with `/start <code>`, and writes `$XDG_CONFIG_HOME/telegram-agent-ui/config.json` and the token in `.env` beside it, mode 0600.

```sh
telegram-agent-ui init
# Open https://t.me/<your_bot>?start=k2m4xa7qp3re on your phone and tap Start.
# {"bot":{"id":222,"username":"<your_bot>"},"chat":111,"users":[111],...}
```

`init` refuses with `conflict` while a listener of the bot runs, and keeps an `apiUrl` of an earlier config.

`listen` is the one process that polls Telegram. It holds a lease on the store, so a second `listen` exits 5. `--on-answer` runs a shell command with each answer as JSON on stdin, until it exits 0 within 30 s; `--on-message` gets each message that answers nothing, such as a reply to a choice question, with the question's `ref`, and each reaction. Both get each item at least once: an item whose command fails 5 times waits, and `info` lists it until the next `listen` starts. A supervisor process ends a command at its deadline and when the listener dies.

```sh
telegram-agent-ui listen --on-answer 'my-router' --meta-key session
```

Only updates of the configured chats, `chat` and those under [Several chats](#several-chats), from a user of the config's `users` reach a command; any other update is counted, and `info` shows the count as `updates.refused`. A tap of another user on a question still gets the toast `You may not answer this question`, and a question keeps the users it was asked with. A message for `--on-message` is `{ kind: 'message', message, by, text?, caption?, replyTo?, ref?, files }`, or for a forward `{ kind: 'forward', message, by, replyTo?, ref?, forwarded: { origin, text?, caption?, links, files } }`: a forward's words, links and files sit under `forwarded` alone, and a forward never answers a question. `by` is the sender, `{ id, name? }` as in an answer; for a forward it is the person who forwarded. An item that an older version stored in a group has `by: null`: its sender is unknown.

Reactions set, changed or removed by someone in `users` on any chat message arrive as `{ kind: 'reaction', message, by, emoji, ref? }`. `message` is the reacted message id. `emoji` lists that person's current reactions on it: `["👍"]`, or `[]` after removal. Custom emoji appear as `custom:<custom emoji id>` and paid reactions as `paid`. `ref` names the question when the message is a question. Each change is its own item. Items arrive in Telegram's order. A failed reaction retries like a message, up to 5 times. A newer reaction from the same person on the same message drops the failed one and is delivered instead, with no listener restart needed. An older state never arrives after a newer one, so the last item is always the last state. The listener drops anonymous reactions. Telegram sends group reactions only to a group admin bot. Private chats need no admin right. Telegram sends no reactions set by a bot.

```sh
# on stdin of --on-message:
# {"kind":"reaction","message":633,"by":{"id":111,"name":"Dana"},"emoji":["👍"]}
```

`--on-update` is for a program that keeps its own reading of Telegram. Its command gets every update of the configured chats as Telegram sent it, `{ key, epoch, updateId, update, handled }`, where `handled` says what the listener did with it: an answer, a repeat, a stale tap, `ignored`, or `{ error }` for a shape it could not read. With it the listener also asks for edits and reactions. Each update is stored before the listener moves on, so the command gets it at least once under one `key`: `up:m:<chat>:<message id>` for a message, `up:c:<callback query id>` for a tap, and `up:u:<epoch>:<update id>` for an edit or a reaction. The epoch rises whenever the update ids start over: after 6 days without an update, and when the Bot API URL changes. Taps run in a lane of their own, up to 4 commands at once with a 10 s deadline, so a hanging command never holds a tap back; everything else runs one command at a time with a 30 s deadline, in the order of the update ids. A command that fails is retried after 30 s, doubling to 10 minutes, without holding back the updates after it; `info` lists it after 5 failures. An exit 0 means that the program stored the update.

```sh
telegram-agent-ui listen --on-update 'my-desk ingest -'
```

`fetch <file id>` downloads a file the user sent and prints `{ id, path, bytes, cached }`. It reads only a file id that a message of an allowed user in a configured chat carried, which the listener records; any other id is refused with `forbidden` before a request goes out. Files go to `media/` in the store, one copy per file: a second fetch, also of another file id of the same file, returns that copy. The cloud Bot API serves files up to 20 MB. With a local Bot API server, `localFiles` in the config, or `TELEGRAM_AGENT_UI_LOCAL_FILES`, names its file directory beside `apiUrl`, and `fetch` copies a file from there, up to 2,000 MB.

`send --link <url>` puts a button under the message that opens an https address, and `--link-text` names it in place of `Open`. `pin <message id>` pins a message at the top of its chat, and `pin <message id> --off` takes the pin off. Telegram for iPhone shows that button in the pinned bar too, one tap away:

```sh
telegram-agent-ui send --link https://example.com - <<< 'Live site'
# {"chat":111,"message":640,"files":[],"link":{"text":"Open","url":"https://example.com"}}
telegram-agent-ui pin 640
# {"message":640,"pinned":true}
```

`topic create <name>` makes a topic in the private chat and prints its id, which `send --topic <id>` and `ask --topic <id>` take; a lost answer is not sent again, since it could make a second topic. `topic icons` lists the icons a topic may have, and `topic icon <id> <custom emoji id>` sets one. `send` and `ask` take `--reply-to <message id>` to reply to that message in the chat. They need topic mode, which a person turns on in @BotFather and `info` shows as `topics`. `react <message id> <emoji>` sets the bot's emoji on a message, or clears it without an emoji.

`ask` sends a question and returns at once. `wait` returns the answer, or `pending` after 10 s. A tap turns the picked button green with a `✓` before its label, and the other buttons lose their style.

```sh
telegram-agent-ui ask -o Merge -o Wait --meta '{"session":"s1"}' question.md
# {"ref":"k7q2m4xa","status":"pending","next":"push"}
telegram-agent-ui wait k7q2m4xa --seconds 50
# {"status":"answered","answer":{"kind":"choice","index":0,"label":"Merge"},"by":{"id":111,"name":"Dana"},"listener":{"alive":true}}
```

`close <ref>` ends a question, and a body names the result above the folded question. The option buttons stay with the pick green while somebody receives a correction: a running `listen` whose `--on-answer` gets this question (`"next": "push"`), or the `onAnswer` of `createChat`. A tap on another option then answers the question again, with a new `delivery` and the earlier answer as `previous`, and takes the result off the message until the next `close`. Without a receiver the picked button stays alone, and a tap gets the toast `This question is closed`. An `--answer-in view` question, a `--once` question, a permission-hook question, a question past `expiresAt` and a question that a version before this one closed are final in the same way. A question closed without a pick shows no option. Restart an older `listen` after an update: until then `close` leaves the pick alone.

`close <ref> --answer <label>` is for an answer that came as text or as a reaction. The message shows the label, 1 to 46 characters, as one green button above the view button. A label that equals an option marks that option, in place of a tapped one. A label that equals the pick changes nothing. A text question with its answer shows `labels.answered`, `✓ Answered`, without a label. A question closed without an answer and without a label shows no green. Such an answer is final for taps: the green button changes nothing. Its toast is `labels.answeredInChat`, `Answered in the chat. Reply to change it.`, when `listen` runs with `--on-message` or `--on-update`, which get that reply with the question's `ref` or as Telegram sent it, and `Already answered` otherwise. Programs call `chat.close(ref, body, { answer })`, and `createChat` takes `replies: true` when the program reads such replies.

`pick <ref> -o <label>` enters a choice for someone who agreed in the chat. The question then acts as if that person picked the option: `--decider`, `--once`, the table, the view, the button mark, `wait` and `--on-answer` work the same. `-o` matches the option label exactly. `--user <id>` names one of the question's users and is optional when there is only one. `--comment <text>` takes the change the person wants to the option, 1 to 2000 characters. Leave out a remark that asks for no change. Entered choices carry `entered: true` in `answer`, `votes` and `previous`. That field clears once the person taps or picks, even the same option. Their choice runs `--on-answer` as a new one. Taps change nothing on an answered `--once` question, so the field stays. Entering a choice the person already has changes nothing.

```sh
telegram-agent-ui pick k7q2m4xa -o 'Side tabs' --user 112 --comment 'Smaller icons'
# {"sent":{"chat":-1001234567890,"message":632,"files":[],"ref":"k7q2m4xa"},"ref":"k7q2m4xa","status":"pending","warnings":[]}
telegram-agent-ui pick k7q2m4xa --user 112 --clear
```

`pick <ref> --clear` removes an entered choice. `--clear` refuses choices the person made. Other people's choices stay. The last remaining choice becomes the answer again when there is no decider. The question becomes pending again if no choice answers it. Any earlier choice of that person does not return. Choices already sent to `--on-answer` do not re-run it, and the next choice gets a new `delivery` key.

`pick` refuses unknown refs, closed or expired questions, text questions, disallowed users, unknown labels and permission-hook questions without changing anything. The running listener delivers entered choices to `--on-answer` within 30 s. MCP has no tool for `pick`. Restart an older `listen` before the first `pick`, since it cannot read a question after `--clear`. Programs call `chat.pick(ref, { label, user?, comment? })` and `chat.unpick(ref, { user? })`.

`ask --version-of <ref>` asks a new version of an open question. The old message then starts with `Replaced by a newer question`, keeps its text folded, loses its answer buttons and takes no answer:

```sh
telegram-agent-ui ask --version-of k7q2m4xa -o 'Merge today' -o 'Merge on Monday' question.md
# {"ref":"p3x9d2wb","status":"pending","next":"push"}
```

The new question goes to the chat of the old one. With `--chat <name>` or `--home` it moves to another chat, and the old message names the group or the bot. In a supergroup the line links the new message; Telegram has no link to a message of a basic group or a private chat. If Telegram does not tell the title of the group, the line leaves it out. An unknown, closed, answered or already replaced question and one of a permission hook are refused before anything is sent. An answer that comes before the new message is out counts: the warning `replaced-answered` holds it, `--on-answer` gets it, and the new question stays open. If Telegram does not confirm the change of the old message, the warning `not-shown` names it and `listen` repeats it. If Telegram refuses the change, the warning carries the reason, and the old message keeps its look but takes no answer. A new question that is closed without an answer before its message is known leaves the old one open. Restart an older `listen` before the first `--version-of`. Programs pass `versionOf` to `chat.send`, and `replacement(old, next, labels)` returns the line and its link.

A body comes from a file or from `-` for stdin. A file must lie below the working directory or a directory of `publishRoots` in the config; a file outside them, a link that leaves them, a secret such as `.env`, and a working directory that is `/` or the home directory are refused before anything is sent.

`send` and `ask` take `--file <path>` up to 10 times. Each file goes out as a reply to the message: png, jpg, jpeg and webp as photos, mp4 as videos, any other file as a document. 2 or more photos and videos arrive as one album, 2 or more documents as another, and the buttons stay on the message. Every file is read under the roots and refusals of a body file, and its size is checked, before the message is sent. A phone screenshot before the first desktop screenshot is refused: desktop pictures come first. A files step that fails after the message exits 4 and names the step; `ask` again with the same `--ref` sends nothing and names the missing files again.

```sh
telegram-agent-ui send --file shots/before.png --file shots/after.png --file report.pdf result.md
# {"chat":111,"message":632,"files":[633,634,635]}
```

`--label "<tag>"` or `--label "<tag>: <title>"` puts a band with that text below a picture. With labels every `--file` is a png or jpg, and each takes one label, in the order of the files:

```sh
telegram-agent-ui send --file shots/before.png --label Before --file shots/after.png --label 'After: 32 px logo' result.md
```

A tag has 1 to 12 characters and a title up to 40, in Latin letters, digits and common punctuation. The band is grey for `Before` and `Old`, green for `After` and `New`, the same for the German `Vorher`, `Alt`, `Heute`, `Nachher` and `Neu`, a colour of its own for a tag that ends in `A` to `E` or `1` to `5`, and grey for any other. The picture goes out as a PNG of at most 2,560 px on its long side. A tall picture gets wider sides in the colours of its edges, so that the buttons of Telegram's full-screen viewer leave the band free. Any other file type, a file over 50 MB, a picture over 100 megapixels or 50,000 px on a side, a JPEG that EXIF rotates and a damaged picture are refused before the message is sent, also with `--dry-run`.

`telegram-agent-ui/label` draws the same band for a program that sends with its own bot. `album: true` sizes it for a picture of an album, and both functions throw the core's `ShapeError` for what they refuse:

```ts
import { labelImage, parseLabel } from 'telegram-agent-ui/label';

const png = await labelImage(await readFile('after.png'), parseLabel('After: 32 px logo'), { album: true });
```

`pictureOrderIssue(pictures)` takes the bytes of an album's pictures in order and returns why a phone screenshot before the first desktop screenshot is refused, else `undefined`.

`labelImage` needs a file system and WebAssembly. The renderer and its font load with the first label.

`delete <message id>...` deletes messages that the bot sent, in a private chat or a group. With several chats it needs `--home` or `--chat <name>`, see [Several chats](#several-chats). `send` prints the ids: `message` is the text, and `files` lists its files, each a message of its own. A deletion cannot be undone, and Telegram allows it for 48 hours after the send.

```sh
telegram-agent-ui delete 633 634
# {"deleted":[633,634],"missing":[]}
telegram-agent-ui delete 633 634
# {"deleted":[],"missing":[633,634]}
```

`delete` checks every id before it deletes the first message. One id of a message from somebody else (`forbidden`), of a question that is not closed (`open-question`) or of a permission hook (`shape`) keeps them all. After `close`, the message of a question can go, and `wait` still returns its answer. The check asks Telegram for an edit that Telegram always refuses, and the refusal tells the bot's messages from others. The messages and their buttons stay as they are. A message that a person sent through the bot's inline mode counts as the bot's. In a channel `delete` deletes nothing (`chat`). `--dry-run` runs the check and prints `{ dryRun: true, messages, missing }`, where `messages` lists the ids of the bot's messages. It does not check their age, so Telegram can still keep one that is older than 48 hours.

`missing` lists messages that are gone already or that the bot cannot see. When Telegram keeps a message, `delete` still deletes the others and prints `failed: [{ message, class, reason }]` beside `deleted` and `missing`. It then exits 1, or 4 when a request got no answer: run it again with the same ids. Programs call `chat.delete([633, 634], { dryRun? })`.

Every command prints one JSON object on stdout and exits 0, or prints `{ error, code?, message, ref? }` and exits 1 (refused), 2 (usage), 3 (no listener), 4 (uncertain), 5 (listener stopped), 6 (no config or a rejected token) or 7 (no view host). `send`, `edit`, `close` and `info --json` complete the set. `TELEGRAM_AGENT_UI_API_URL` points every command at another Bot API server, and `TELEGRAM_AGENT_UI_FAKE=<dir>` records every call in `<dir>/calls.jsonl` instead of sending it. `telegram-agent-ui/commands` holds the command table, and `telegram-agent-ui/telegram` holds `fetchCall`, `listen`, `fetchFile` and the topic functions for a program of its own. `listen({ chat, target, chats?, origin, allow, call, store, signal, onMessage?, onUpdate? })` takes the chat id whose updates its consumers see, further chats as `{ <name>: <chat id> }`, the users they may come from, and a name of the Bot API server behind `call`, such as its URL, which it stores with its cursor. A bot on grammY uses `telegram-agent-ui/grammy` instead: `grammyCall(bot.api)` as the transport and `bot.use(grammyHandler(chat))` in its own loop.

`telegram-agent-ui/store/memory` holds `memoryStore`, a store in memory with a lock per key. `telegram-agent-ui/store/file` holds `fileStore(dir)`, one JSON file per key in a directory of mode 0700, for Node and Bun on macOS and Linux, with a lock that several processes share. `telegram-agent-ui/testing` holds `fakeCall`, a transport that records calls and answers from a script, `faultyStore`, a store that fails one chosen call before or after it runs, and for tests under Bun `fakeBotApi`, a Bot API server on localhost for bot 222 and the token in its `token`. `memoryStorage` is a storage in memory for `createViewHandler`, and `launchKey` makes a key pair and signs launch data for that handler.

## Views

A view opens from a button in the chat for content a message cannot show: a Markdown document, a diff, a gallery of images and videos, or a page of your own HTML. It lives on a view host in your own Cloudflare account, which holds no bot token and calls nobody. `view deploy` deploys it with your `wrangler login`:

```sh
telegram-agent-ui view deploy
# {"origin":"https://telegram-agent-ui-222.<you>.workers.dev","worker":"telegram-agent-ui-222","kv":"9f2c...","theme":false,"rotated":false}
```

It deploys the Worker of the installed package as `telegram-agent-ui-<bot id>` with wrangler 4.164.0 through npx, creates its KV namespace once, and sets the bot id, the allowed users and the view labels of the config. The upload key and the media key are made once and kept in the config's `.env`; `--rotate-keys` replaces both, and every media URL signed before ends. `TELEGRAM_AGENT_UI_UPLOAD_KEY` and `TELEGRAM_AGENT_UI_MEDIA_KEY` in the environment win over `.env`: such keys are deployed as they are, rotated in the environment, and refused by `--rotate-keys`. `--route views.example.com/*` serves it on a whole host of your own domain, `--zone example.com` names the Cloudflare zone of that host when wrangler cannot infer it, `--account <id>` or `CLOUDFLARE_ACCOUNT_ID` picks one of several accounts, and `--theme <file>` takes a shadcn `cssVars` theme as JSON; `--no-theme` drops it. The origin, account, route and theme go into the config, and a later `view deploy` reuses them, so a sent button keeps its address.

`view deploy` passes the environment on to wrangler, so a changed `XDG_CONFIG_HOME` hides wrangler's own login.

`view put` publishes a view, one `--tab <label> <file>` per tab, and prints its id. A tab is a `.md`, `.diff`, `.patch` or `.html` file below the roots. Tabs outside the roots are refused like body files. The view includes local and `https:` PNG, JPEG, WebP, GIF and MP4 files a tab names. A failed `https:` download refuses the view. The error names the tab, address and reason. A tab that shows a phone screenshot before its first desktop screenshot is refused: desktop pictures come first. `view put` opens each tab in Chrome, Chromium or Edge before the upload, `CHROME_PATH` names another one, and an empty `CHROME_PATH` skips this. It prints `shots`, one PNG per page tab with the page at 1280 px, at 390 px and at 390 px in the dark theme: open them before you send the view. A tab whose picture shows one colour and under 0.2 % else is refused, such as a screenshot cut at the wrong place. A page that the theme of the view breaks is refused: the theme paints its body over its own ground, pushes a part over the edge of the phone, or makes its text unreadable. A page that brings its own look needs `--raw`. A page that cuts off a picture or video at its side at either width is refused, also when the cut part scrolls into view. A page that hides a part on a phone that it shows on a desktop, such as the sidebar of a live drawing, is refused unless a desktop picture at least 1000 px wide stands above that part. Without a browser the view goes up with `warning unseen`, and so does a `--script` page: `view put` runs no page script on your machine. `--tab <label> <file>...` with png, jpg, jpeg, webp, gif and mp4 files is a gallery tab: the view shows the images and plays each video inline, seeking through the host's `Range` answers. A tap on a desktop picture, or Enter on the focused one, opens it over the whole view, on a phone at twice its width in the tab and on a wide window a quarter larger: a PNG, JPEG, WebP, GIF or SVG at least 1,000 px wide that the tab shows smaller than that, in a page, a gallery or a Markdown tab. One finger or the mouse moves it, two fingers zoom it, and a tap, Back, Escape or the round button closes it. A picture in a link or a control keeps its own action, and a tap in the outer quarter of a page still changes the tab. `send --view <id>` and `ask --view <id>` give the message a button that opens the view. A question's body shows above the tab row: its first two lines, flowing around a chevron button at the top right. A tap on the chevron or on the text slides the rest in and pushes the page down; a second tap on the chevron or Escape slides it out. A body of two lines shows whole, without the button. An option whose label equals a tab label opens that tab once it is picked.

```sh
telegram-agent-ui view put --title 'Settings page' --tab Compact mocks/compact.html --tab Wide mocks/wide.html
# {"id":"Zr8kQ2vT0mN4xW6yB1cD3e","url":"https://telegram-agent-ui-222.<you>.workers.dev/?v=Zr8kQ2vT0mN4xW6yB1cD3e","expiresAt":1795583991071,"files":[...]}
telegram-agent-ui ask --view Zr8kQ2vT0mN4xW6yB1cD3e -o Compact -o Wide question.md
```

In a view that offers a choice, each tab says what it is. `--tab-json <entry>` takes a tab as JSON in the shape of the MCP tool's `tabs` entry, with a `role` of `option` or `comparison` and `recommended: true` on at most one option:

```sh
telegram-agent-ui view put \
  --tab-json '{"label":"Today","file":"mocks/today.html","role":"comparison"}' \
  --tab-json '{"label":"Compact","file":"mocks/compact.html","role":"option"}' \
  --tab-json '{"label":"Wide","file":"mocks/wide.html","role":"option","recommended":true}'
```

The view puts A, B, C before the options in order, colours the letter of the recommended one and opens there; a comparison shows its label alone. Every tab has a role or none has. A question answered in such a view has its options in the order of the view, and `--replace` keeps that order while the question is open. The view host must list the format `roles`: an older one needs `view deploy` first. A view without roles shows its labels as they are; `ask` warns about a pick in it, and `--strict` refuses it.

An option of `ask --view` whose label is a tab can be picked on the message and in the view: the view shows `Choose` with the option of the open tab and `with changes`, which takes a comment of up to 2000 characters. These buttons stand below the page. In a window at least as wide as high they stand at the right end of the tab row, if all tabs and both buttons fit there. The answer carries that comment as `comment`. The view host stores the pick and tells the listener over a WebSocket, so the listener applies it at once. On a view host deployed by an earlier version, and with Node 20, the listener asks every 3 s, and the pick can wait up to 60 s more in Cloudflare KV: run `view deploy` after the update. The message shows the pick either way. When the view host refuses the options, only the message takes the pick. Once a question is closed, by `close` or by its expiry, the view hides these buttons and takes no pick, until a tap on the message answers it again. Telegram's own control at the top closes a view.

`ask --answer-in view` leaves the option buttons out of the message, and each option needs a tab of its label. The view button turns green and reads `✓` and the option after a pick, but stays unchanged in a group of 2 or more `users` because the message shows the picks. Before the message goes out, the view host must list the format `answers`, show every bound tab and store the question with its options; otherwise `ask` sends nothing and exits 7. Such a question closes when its view expires.

A view lives 7 days, `--ttl <days>` up to 3650. `--replace <id>` publishes under an earlier view's id, so its sent buttons open the new view, and warns for each earlier tab label that is missing. A tab that an open question with `--answer-in view` binds stays: a replacement without it is refused, and so is one that expires before such a question. `--raw` shows each page tab as its file has it, without the theme's colours, font and body margin. `--script` runs each page tab as a normal web page with scripts. `--dry-run` prints the files and the roots. It downloads the `https:` images and videos. It lists them with their size in bytes. It uploads nothing. `view delete <id>` removes a view. `view context <id> --ref <ref> <file.md>` puts a Markdown question of up to 32,768 characters above the tabs of the view for a message that opens the view with that ref, except for an open question whose options are tabs of that view, and `view status <id>` prints its tab labels, its options with the recommended one, and its expiry, or `missing: true`.

A view opens only with launch data signed by Telegram for an allowed user within the last 24 hours. A view stays open until its own expiry. A view takes answers for 24 hours after opening. It asks the user to reopen it from the chat after that. The host refuses answers from open tabs once the publisher replaces the view (`--replace`) or edits the question (`edit`). Each tab asks the user to reopen it. An answer given to the text before an `edit` is dropped, and the question stays open. An answer given before a `--replace` counts, on Cloudflare KV also one given up to 60 s after it. When Telegram refuses an `edit`, the message keeps its old text and the view shows the new one. A typed comment for an option stays when the tab changes, sending fails, or the view expires. A `Try again` button appears on no network, a 20-second timeout, or a host error. This covers loads, images, videos, and answers. The view shows no button and says why when it is deleted or an image or video fails after one retry while the host responds. An image or video address lasts 24 hours after the view opens. Each page runs in a sandboxed frame of its own origin. It cannot read launch data or press answer buttons. The view holds copies of `https:` images and videos from Markdown tabs and HTML `src` or `poster` on `img`, `video` and `source`. It loads only stylesheets, fonts and exceptions from other sites. Exceptions are other formats like SVG, AVIF and WebM, files over 25 MiB, `srcset`, `<audio>`, and script or CSS addresses. Pages without `--script` run no code. `view put` refuses `<script>`, `on...` or `javascript:` in them and names `--script`. `--script` pages work as normal web pages. They run `<script>`, modules, `https:` and runtime scripts, `on...` handlers and `javascript:` addresses. `fetch`, `alert`, `confirm`, copying and fullscreen work. `localStorage` and `sessionStorage` work, starting empty each load. Reloads restore the page. Theme changes keep the page, typed text and scroll position. `--raw` pages ignore the theme. `--script` pages can send content to any host. They hold author code and show outside text as text. A pill, a tap in the outer quarter of a page, or a left or right key jumps to the next tab at once and wraps when a view has several tabs. A left or right key scrolls a focused wide block, such as a table or code, and jumps to the next tab once the block is at its end. A swipe moves through the tabs. A tap on a link, a control or a selection stays with the page. Links, `window.open` and GET forms open through Telegram. `mailto:` and `tel:` open the phone's app, or copy or show the address. `<a download>` links, even from scripts, open the system share sheet for `data:` or `blob:` files on iPhone and iPad, or save them on computers. A line below the page shows addresses that cannot open. Page scripts handle POST forms, or that line says they cannot be sent. Every page follows the shown page's vertical position as a share of its main scroll range. `telegram-agent-ui/view/handler` holds `createViewHandler`, the host as a function from a `Request` to a `Response` over a storage of `get`, `put`, `delete` and `list`, for any runtime with the Fetch API; `telegram-agent-ui/worker` is that function on Cloudflare KV.

### In a group

`chat` in the config takes the group id. `users` lists the people whose taps, replies and picks count. `createChat` takes the bot's username as `botUsername` for group view links.

Set the bot's main Mini App once in @BotFather: `/mybots`, the bot, `Bot Settings`, `Configure Mini App`, `Enable Mini App`, then the view host origin. Group view buttons do not open the view without it. `info` prints `miniApp` under `viewHost` in a group, and `view deploy` prints it at the top level: `true`, `false`, or `null` if Telegram does not answer. `next` says what remains, also after the view host moves to another origin.

```sh
telegram-agent-ui info
# {..., "viewHost":{"origin":"https://telegram-agent-ui-222.<you>.workers.dev","miniApp":false,"next":"Views open from the group once a person sets the Mini App in @BotFather: ..."}}
```

The view host must list the `start` and `picks` formats. `send` and `ask` refuse `--view` in a group and exit 7 with an older view host. A view host that does not list `own` marks nobody's own pick until `view deploy` updates it. The view host uses `users` from its last `view deploy`.

`ask --decider <user id>` names one of `users` whose choice answers the question. Each choice answers without a decider. Library `choice` and `yesNo` and MCP `ask_question` take `decider`. Text questions take none.

Group view buttons link to `https://t.me/<bot>?startapp=<start parameter>`, since Telegram opens `web_app` buttons in private chats only. The start parameter holds at most 61 characters: view id, picked tab key and question ref. Telegram asks each person to accept its Mini App terms before their first linked view opens.

A question with options shows a table below its body when `users` has 2 or more people. Each option has a row listing who picked it. `⭐` marks the option the view recommends. `💬` follows the name of anyone whose choice `pick` entered, as in `Dana, Eli 💬`, in the table and view lines. It clears once that person taps or picks. A choice with changes adds a row below its option with the person and the change, cut at 200 characters. The `Not yet` row lists who has not picked.

| Option | Picked by |
| --- | --- |
| **Compact** | **Eli** |
| **Eli wants changes:** “A little less space below” | |
| **Wide** ⭐ | |
| Not yet | Dana |

Each person's last choice stays in the table. Choices can change until `close`, and after it as [`close`](#cli) says: only by a person who had picked, and with a decider only by the decider. `--once` ends the question on the first answer. Votes on a decider's question answer nothing.

`ask` exits 3 for any question with options in a group of 2 or more `users`, with or without a decider, while an older `listen` runs. That version keeps one choice for everyone. Restart `listen` to fix it.

`close` puts the result text first, then the picked options with their people, then the folded question. `✓` marks the decider's option. It marks the option every picker chose when no decider is set. No option gets `✓` when picks differ, and the closed question then shows no option and is final. The result text names the outcome.

Names are plain text of at most 32 characters. Two people with the same Telegram name look the same in the message. Names come from `getChatMember` before the first choice, one request per person when the question is asked, with a 3 s deadline. Telegram guarantees that answer only to a group admin bot. `pick` takes the name the question already knows, else asks `getChatMember` with the same deadline, else shows the id. The `Not yet` row is omitted if any person lacks a name.

The question goes out without the table if the table does not fit the message or Telegram refuses it. `labels.waiting` replaces `Not yet`, and `labels.wantsChanges` replaces `{name} wants changes`. `createChat` sends the table with the question. Core `render` returns the body alone. `renderEdit` adds the table.

Views show one line per person above the buttons, like `Dana: Wide` or `Eli: Compact with changes, “Smaller icons”`. Picks lag up to 60 s while Cloudflare KV holds prior state.

```sh
telegram-agent-ui ask --decider 111 -o Compact -o Wide question.md
telegram-agent-ui wait k7q2m4xa
# {"status":"answered","answer":{"kind":"choice","index":1,"label":"Wide"},"by":{"id":111},"votes":[{"by":{"id":112},"answer":{"kind":"choice","index":0,"label":"Compact","comment":"More air"},"at":1794908513000}],"listener":{"alive":true}}
```

Outputs tell people apart by `id` alone. `by` is `{"id":111}` in `wait`, in `--on-answer` and `--on-message` items, and in `handled` of `--on-update`. `update` holds the name as Telegram sent it. `votes` lists the last choice of everyone except `by`, in `wait` (also while `pending` with a decider) and in `--on-answer` items. A non-decider's comment appears beside `by.id` in `votes` and in `handled` of `--on-update`, never in `answer`.

Each choice runs `--on-answer` without a decider. `by` names that person and `answer` holds the latest choice. Two choices within a few seconds can share one run: `answer` holds the later one and `votes` the earlier. Only the decider's choice runs `--on-answer` with a decider.

`createChat`, the CLI and MCP tools refuse any group message mentioning anyone outside `users` and the bot. Telegram turns every `@name` into a mention of the matching account. The refusal has code `shape`, exits 1 and stops before anything is sent or stored. The check covers `send`, `ask`, `edit` and `close` bodies in `markdown`, `html` and `blocks`, plus file captions. `--dry-run` reports it too. Core `render` and `renderEdit` check no mentions.

| In a group | Result |
| --- | --- |
| `@name` matching a username of `users` or the bot (any case) | sent |
| any other `@name`, including `@scope/package` | refused |
| `[Dana](tg://user?id=111)`, `<a href="tg://user?id=111">Dana</a>` or a `text_mention` block for `users` or the bot | sent |
| the same for another id | refused |
| `@name` in inline code, a plain fenced code block or `https` link text | sent, mentions nobody |
| `a@example.com`, or a name of 1, 2 or over 32 characters | sent, mentions nobody |

The error lists each unknown name and the allowed usernames. Usernames come from `getChatMember`, one request per person with a 3 s deadline, only when text contains an `@name` other than the bot's. `getMe` gives the bot's id, plus its username when `botUsername` is missing. The message is refused with code `server` if Telegram does not identify a person or the bot.

Spellings Telegram may read as mentions are refused. Writing `@name` in a plain fenced code block works when the fence starts the line and no earlier line disabled fenced blocks. The check trusts no later fenced code blocks in the message after `~~~`, a fence after a list marker such as `` 1. ```sh ``, or a fence after an HTML line in the same paragraph. Inline code such as `` `@scope/name` `` still works there. The check trusts no code for the rest of the message after a line starting with `<!--`. Other refused contexts are 4-space indented and quoted code blocks; inline code on a line starting with an HTML tag, in a paragraph after an HTML tag or comment that does not close on its line, or with an unpaired backtick up to that line in the paragraph; links with a title or parentheses in the address; image text; and bare URL paths. Captions are plain text, so code and links do not work there.

`hook notification` breaks each `@name` in a group with an invisible character, so it mentions nobody.

`hook permission-request` denies every request in a group and sends nothing: one person there could grant rights to another person's agent.

### Several chats

One bot can take messages from several chats, such as one group per project. `chat` in the config stays the home chat, and `chats` maps a name to the id of each further one. `chat add` writes the entry:

```sh
telegram-agent-ui chat add web -1001234567890
# {"chats":{"web":-1001234567890},"next":"Restart telegram-agent-ui listen"}
```

`chat add` asks Telegram whether the chat exists and the bot is an admin there, since Telegram sends group reactions only to a group admin bot. A name has 1 to 32 characters of a-z, 0-9 and `-`, with a letter first. A chat without the bot as admin is refused with `chat`, and a name or id the config already has with `conflict`. A running `listen` reads the new chat after a restart. To rename or remove a chat, edit `chats` in the config.

`chat photo` sets the photo of a named group from a png or jpg below the roots. Telegram shows it as a circle and writes a line about the change into the group:

```sh
telegram-agent-ui chat photo web logo.png
# {"chat":"web","photo":"/work/web/logo.png"}
```

`chat description` sets the text on the info page of a named group, such as the link to its live site. It has at most 255 characters. An empty text removes it:

```sh
telegram-agent-ui chat description web https://example.com
# {"chat":"web","description":"https://example.com"}
```

An `--on-message` item of a named chat carries its name as `chat`. An item of the home chat has no `chat`. An item that waited while its chat left the config carries the chat id as a number. An `--on-update` item holds the chat id in `update`. `users` decides who may write, in every chat. `fetch` reads the files of all configured chats.

```sh
# on stdin of --on-message:
# {"kind":"message","message":640,"by":{"id":111,"name":"Dana"},"text":"Ship it","files":[],"chat":"web"}
```

A project is a git repository with all its worktrees; a submodule is a project of its own. `chat add <name> <id> --here`, run inside the repository, makes the group the place for what an agent sends from there. For a name and id that are in `chats` already, it only binds the repository:

```sh
telegram-agent-ui chat add web -1001234567890 --here
# {"chats":{"web":-1001234567890},"project":"/work/web","next":"Restart telegram-agent-ui listen"}
```

The config keeps the binding under `projects`, which maps the path of the repository to a name in `chats`, such as `{ "/work/web": "web" }`. The path is the common git directory without a trailing `/.git`, so a repository that moved needs `--here` again. An entry whose name is gone from `chats` is ignored, and the repository sends to the home chat.

| Command | Chat |
| --- | --- |
| `send`, `ask`, `react`, `delete` | the group of the project of this directory, else the home chat |
| `edit`, `close`, `wait`, `pick` | the chat of the message or question, from any directory |
| `topic`, `secret ask`, the hooks | the home chat |

`--chat <name>` picks a chat of `chats` for the first row, and `--home` the home chat. The `chat` that `send` prints tells where the message went. `info` prints `project` and `sendsTo`, with the reason when the directory belongs to no project. An MCP client's first `file://` root counts as its directory; without one, messages go to the home chat unless the tool gets `chat`.

Two chats can hold the same message id. Once `chats` has an entry, `react`, `delete` and `--reply-to` therefore need `--home` or `--chat <name>` from any directory and are refused with `chat` otherwise. A `--ref` belongs to one chat: asking with it again in another is refused with `ref-conflict`. `--topic` works in the home chat only.

`ask` exits 3 and sends nothing while the running `listen` does not hear the group: restart it.

Telegram gives a group a new id when it becomes a supergroup. `listen` refuses its updates until `chats` holds the new id. `send` and `ask` then fail with a message that names the new id and the config key. When the group is gone or the bot was removed, the message names `--home`; without the entry in `chats`, the repository sends to the home chat again.

### In a program

`telegram-agent-ui/view` holds the publisher's side: `prepareView(input, { roots, fetch })` reads and checks a view. It downloads the view's `https:` images and videos with `fetch`. `fetch` is optional. `viewClient({ origin, uploadKey })` publishes the view. `createChat({ ..., viewOrigin, views: viewClient(...) })` stores each question's body for its view and refuses an option's `tab` that the view lacks. `listen({ ..., views })` applies the picks made in views. `telegram-agent-ui/files` holds `readPublishable(paths, { roots })`, which opens each file once, checks it on its handle and reads it from that handle.

## Secrets

An agent asks the user for a password, token or code through a one-time form in Telegram, so no value enters the chat or the agent's context. `secret ask` sends a message with a button that opens the form and starts a background holder process for the values. `secret wait` waits for the submission and prints the names of the filled fields, never a value. `secret run` passes the values to one command in its environment or on its stdin and replaces them with `***` in its output. `secret forget` drops the values or cancels the form. `secret ask` needs a deployed view host of this version (`telegram-agent-ui view deploy`, which a person runs), Bun or Node 22 or newer, and macOS or Linux with `XDG_RUNTIME_DIR`. It does not need `listen`. Only the CLI has these commands: there is no MCP tool for secrets. `secret ask` works only when `chat` is a private chat: in a group it refuses with code `shape` and exits 1 before sending anything, since Telegram opens this kind of button in private chats only.

```sh
telegram-agent-ui secret ask - <<'EOF'
{"title":"Registry login","reason":"Push the release image to registry.example.com.","asker":"Release agent","fields":[{"name":"password","label":"Registry password","secret":true},{"name":"code","label":"One-time code","numeric":true,"optional":true}],"minutes":30}
EOF
# {"status":"waiting","id":"k9P2mR7xQ4vL1nT8wB3cDf","sent":{"chat":111,"message":632,"date":1795583991,"files":[]},"expiresAt":1795670391000}
telegram-agent-ui secret wait k9P2mR7xQ4vL1nT8wB3cDf --seconds 50
# {"status":"received","fields":["password","code"],"expiresAt":1795585850000}
telegram-agent-ui secret run k9P2mR7xQ4vL1nT8wB3cDf --env OTP_CODE=code --stdin password -- my-registry login --password-stdin
```

`telegram-agent-ui secret ask [--topic <id>] [--reply-to <message id>] [--on-received <cmd>] <spec.json or ->` prints `{ status: "waiting", id, sent, expiresAt }`. `--on-received <cmd>` runs a shell command with `{ sent, fields }` as JSON on stdin once the values arrive, without `id` or values. The holder repeats it up to 5 times, 30 s apart, until it exits 0 within 30 s. The holder exits, ends a running `--on-received` command and stops retrying if the values expire or `secret forget` drops them first. `secret wait <id> [--seconds <n>]` waits 10 s by default, at most 50, and prints `{ status: "received", fields, expiresAt }` or `{ status: "waiting" }`. `secret run <id> [--env <NAME=field>]... [--stdin <field>] -- <command...>` needs at least one `--env` or `--stdin` binding. It starts the command directly without a shell and forwards `SIGINT`, `SIGTERM` and `SIGHUP`. It works as often as needed until the values expire, one command at a time: a second `secret run` gets `busy`. It exits with the command's code, 128 plus the signal number after a signal, 127 when the command does not exist, and 126 when it cannot start.

The spec is JSON from a file below the working directory or `publishRoots`, under the refusals of a body file, or from `-` for stdin: `{ title, reason, asker?, fields: [{ name, label, secret?, optional?, numeric? }], minutes? }`. `secret ask` refuses unknown keys. `title`, `asker` and each field's `label` have 1 to 60 characters, and `reason` has 1 to 160. `fields` holds 1 to 4 entries with unique names, each `name` matching `[a-z][a-z0-9_]{0,31}`. Each value a user enters has 1 to 4,000 characters. `secret: true` hides what the user types in a password input with a button to show it, and sets `autocomplete="current-password"`. `optional: true` lets the user leave the field empty. `numeric: true` sets `inputmode="numeric"` and `autocomplete="one-time-code"`, and strips spaces and hyphens when the input holds only digits, spaces and hyphens. `minutes` is an integer from 1 to 1,440.

A form works once and waits 24 h (`expiresAt` of `secret ask`). Once the user submits it, the holder edits the chat message to remove the button and keeps the values for `minutes`, 120 by default and at most 1,440 (`expiresAt` of `secret wait`). The holder then forgets the values and exits. `secret forget <id>` forgets the values at once and prints `{ status: "cancelled" }`. Before the values arrive, it cancels the form and edits the chat message. A restart or a crash of the holder process loses the values, and the agent asks again.

The form opens only with launch data signed by Telegram for an allowed user. The browser encrypts the values for the holder process that asked (ECDH P-256, HKDF-SHA-256 and AES-256-GCM). The unchanged Worker from `view deploy` passes on sealed bytes and cannot read them. The view host also serves the form page and encrypting script, so anyone who controls the Worker or its Cloudflare account can change that script and read what the user types without the form noticing. The holder keeps the values only in its memory: not in a file, a log, the chat, or a process argument. It runs under `ulimit -c 0` and writes no memory dump. `secret run` and its command follow the calling shell's core dump limit, so a crash can write a value to a dump when that shell allows dumps. Run `ulimit -c 0` before `secret run` to prevent that. The holder's Unix socket sits in a user-owned directory of mode 0700 (from `getconf DARWIN_USER_TEMP_DIR` on macOS, or `$XDG_RUNTIME_DIR` on Linux) with mode 0600. `secret run` replaces every received value in stdout and stderr with `***` in plain text, in its base64, base64url, hex, URL-encoded and JSON-escaped forms, and when quoted or escaped by a shell. Anyone who has the `id` on that machine as the same user can use the values through `secret run`. A command that gets a value can do anything with it. `secret run` does not mask values in other forms, such as compressed or encrypted output, HTML-escaped text, or values printed in pieces.

`secret ask`, `secret wait` and `secret forget` print failures as `{ error, code?, message }` on stdout like the other CLI commands. Exit code 1 (`refused`) carries `no-holder` (no socket directory, a socket path over 103 bytes, or Node older than 22), `unknown-secret` (expired, forgotten or never there), `expired` (the form timed out while `secret wait` waited), `cancelled` (the form was cancelled), `busy` (the holder did not answer on its socket), or `shape` (the spec is invalid JSON or breaks its schema). `secret ask` exits 7 (`no-view-host`) without a view host of this version, 4 (`uncertain`) when the holder ends early, and 6 (`no-config`) without a config or with a rejected bot token. Every secret command exits 2 (`usage`) on bad arguments or with `TELEGRAM_AGENT_UI_FAKE`. `secret run` prints its own refusals as `telegram-agent-ui: <message>` on stderr instead of JSON. It exits 1 when no secret of that id is held, another command already uses it (`busy`), the user has not submitted yet, the form did not bring a bound field, a value for `--env` holds a NUL character (use `--stdin` instead), or no socket directory exists, and 2 on bad arguments or `TELEGRAM_AGENT_UI_FAKE`.

## MCP

`telegram-agent-ui mcp` serves the tools `get_status`, `send_message`, `edit_message`, `ask_question`, `get_answer`, `close_question`, `delete_messages`, `publish_view` and `fetch_file` over stdio, one per command above. `send_message` and `ask_question` take a `topic`. `send_message` and `ask_question` take `labels`, one for each entry of `files`. `send_message`, `ask_question` and `delete_messages` take `chat` and `home`, see [Several chats](#several-chats). A tool takes its command's input and returns the command's JSON as text and as `structuredContent`, with `isError` on a failure. `ask_question` refuses without a live listener, and takes `answerIn: 'view'` for a pick inside the view, with each option a label or `{ label, tab }`, and `get_answer` waits 10 s by default, at most 50 s. A body file is an absolute path in `bodyFile`, below a root the client reports or a directory of `publishRoots`, and so is each attachment in `files` of `send_message` and `ask_question`. `publish_view` uploads files to the view host in your Cloudflare account, each tab's `file` an absolute path below those roots; the picture files of one label form a gallery tab, each with an optional `caption`.

`mcp init --client <claude|cursor|vscode|codex|opencode>` writes the entry `npx telegram-agent-ui@latest mcp` into the client's user config and installs nothing. A config that cannot take the entry with every other setting kept is refused with `client-config` and left as it was. A second run changes nothing.

```sh
telegram-agent-ui mcp init --client claude
# {"client":"claude","path":"/Users/you/.claude.json","entry":{"type":"stdio","command":"npx","args":["telegram-agent-ui@latest","mcp"]},"changed":true}
```

| Client | File |
| --- | --- |
| `claude` | `~/.claude.json`, or `.claude.json` in `$CLAUDE_CONFIG_DIR` |
| `cursor` | `~/.cursor/mcp.json` |
| `vscode` | `mcp-config.json` in `$COPILOT_HOME`, default `~/.copilot` |
| `codex` | `config.toml` in `$CODEX_HOME`, default `~/.codex` |
| `opencode` | `opencode/opencode.json` in `$XDG_CONFIG_HOME`, default `~/.config` |

## Harness

`hook permission-request --client <claude|codex>` is the `PermissionRequest` hook of Claude Code and Codex. It reads the tool call on stdin, asks on Telegram with `Allow` and `Deny`, and prints the decision with exit 0. The message names the tool and shows its whole input: a shell command, a file tool's paths and its whole change, each with its other fields as JSON, and any other tool's input as JSON. An input too long for a question gets a message without buttons. For Claude Code that message is `labels.tooLong`. The command prints `{}`, no decision, and Claude Code asks at its terminal. For Codex that message is `labels.tooLongDenied`. The command prints a denial that says the input was too long to approve on Telegram. The question takes answers for `--seconds`, 570 by default and at most. Then it closes and the command prints a denial, 30 s before the harness cancels the hook at 600 s. No listener, no config, stdin it cannot read, a refused send and every error also print a denial. Each run asks its own question and reads only that question's answer. Its ref starts with `hook-`: `edit`, `close`, `wait`, `ask --ref` and their tools refuse such a ref in any letter case, and `info` leaves the question out. A question whose stored body changed after the send is denied.

`hook notification --client claude` sends Claude Code's notification text when an agent waits for input, `agent_needs_input`, or for a permission, `permission_prompt`, and nothing for other types. Codex has no notification hook.

`hook init --client <claude|codex>` writes the hooks into the harness's user settings and keeps every other key and handler of the file. It refuses with `other-hook` while that file, or another layer the harness loads for the directory you run it in, holds another `PermissionRequest` handler, and so does an entry of this package in another layer, which it does not change: both harnesses let another handler's allow stand when this hook gives no decision. For Claude Code it reads `.claude/settings.json` and `.claude/settings.local.json` there and the local file at the repository root; for Codex `config.toml` in `$CODEX_HOME` and `hooks.json` and `config.toml` in each `.codex` from the repository root down to that directory. Its output lists them as `checked`. Run it again in each project you use with the hook. Each entry runs the absolute paths of the runtime and of the installed package's bin, so a release changes the hook only once you install it, and no npm or project npm config runs on the way. Run it from an install, `npm i -g telegram-agent-ui` or a project's own: from an npx cache it refuses with `npx-cache`. From then on the input of every tool call that asks for a permission goes to Telegram, and `hook init` says so before it writes. A second run changes nothing.

```sh
telegram-agent-ui hook init --client claude
# {"client":"claude","path":"/Users/you/.claude/settings.json","hooks":{"PermissionRequest":[...],"Notification":[...]},"changed":true}
```

| Client | File | Hooks |
| --- | --- | --- |
| `claude` | `~/.claude/settings.json`, or `settings.json` in `$CLAUDE_CONFIG_DIR` | `PermissionRequest` with `timeout: 600` and `onFailure: "block"` for every tool except `AskUserQuestion` and `ExitPlanMode`, and `Notification` for the two types above. Needs Claude Code 2.1.295 or later: `hook init` refuses an older one with `client-version` |
| `codex` | `hooks.json` in `$CODEX_HOME`, default `~/.codex` | `PermissionRequest` with `timeout: 600`. Codex runs a new hook once you trust it in `/hooks` |

The supported setup has this hook as the only `PermissionRequest` handler that can allow, in every settings file the harness reads. A hook that fails or times out then allows nothing: Claude Code denies the call through `onFailure: "block"`, and Codex goes on with its own approval flow. Claude Code applies its deny and ask rules after an allow from the hook.

The hook guards the approval against an agent that reaches Telegram only through this package's commands and MCP tools, or that the harness's sandbox confines. A process of the same user that can write the store or read the bot token can forge an approval.
