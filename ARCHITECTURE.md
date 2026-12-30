# Architecture

Homeward runs personal agents on a computer you control. The server owns the agents, data, tools, and model connections. Native clients are remote controls for that server.

## System

```mermaid
flowchart LR
    subgraph phone["User's iPhone or iPad"]
        app["Homeward app"]
    end

    subgraph home["User's Mac or Linux computer"]
        server["Homeward server"]
        durable["Pi Durable\nagent runtime"]
        sqlite[("SQLite\nstate")]
        files["Files and tools"]
        local["Local models"]

        server --> durable
        server --> sqlite
        server --> files
        durable --> local
    end

    subgraph modelCloud["Model provider"]
        cloud["Cloud models"]
    end

    subgraph homewardCloud["Homeward-operated service"]
        relay["Stateless push relay"]
    end

    subgraph apple["Apple infrastructure"]
        apns["APNs"]
    end

    app <-->|"HTTPS · JSON · SSE"| server
    durable --> cloud
    app -->|"Device registration"| relay
    server -->|"Chat ID + optional encrypted preview"| relay
    relay --> apns
    apns --> app
```

There are three running parts:

1. **Homeward server** runs on the user's Mac or Linux computer. The Mac app includes a copy of it.
2. **Apple app** connects directly to the user's server.
3. **Push relay** sends alerts through APNs.

The push relay is not in the chat data path. If it is unavailable, chat still works when the app is open.

## Monorepo

```text
homeward/
  apps/
    server/       TypeScript server and local configuration
    apple/        SwiftUI app for iPhone, iPad, and Mac
    push-relay/   Small public APNs relay
    site/         Public website, published with GitHub Pages
    site-address/ Cloudflare Worker that serves the website at its own domain
```

Do not add a monorepo framework. Use Bun workspaces for TypeScript. Keep the Xcode project beside them.

## Website

GitHub Pages publishes `apps/site`. The Worker in `apps/site-address` serves the same files at `homeward.dhariri.com`. It sends no cookies or query strings to GitHub Pages. The home and privacy pages at the GitHub Pages address open the page at the new address.

Do not set a custom domain in GitHub Pages. That makes the GitHub Pages address redirect. The Mac app reads its update feed at that address. The server uses it for the OAuth client ID and for the return from a sign-in. An authorization server does not follow a redirect to read a client ID document.

## Server

The server is a single TypeScript process built on:

- Pi Durable for conversations and agent execution.
- SQLite for structured state.
- The local filesystem for agent workspaces and files.
- A local execution environment for file tools and Bash.
- HTTP JSON for commands.
- Server-Sent Events for live conversation snapshots.

Before Pi prepares an Ollama request, the server prepares the model in the conversation environment. It reads the active context limit from `/api/ps`. If the model is absent, it loads the model with `/api/generate` and reads `/api/ps` again. The model's training limit is not the active limit. If discovery fails or the active limit is less than 16,384 tokens, the server does not send a model request. It retries discovery for the next turn.

Pi owns compaction. The server supplies the active limit and per-model compaction settings. For Ollama, the reply reserve and background margin are each one eighth of the context, capped at 16,384 and 32,768 tokens. Pi retains one quarter of the context, capped at 20,000 tokens. Cloud models retain Pi's defaults. Pi applies a background summary at a request boundary. It can block a reply if the context reaches the blocking threshold first. If a chat is longer than the context of the model, as after a change to a smaller model, the server divides the old part and summarizes the parts one after another. Each summary includes the summary before it. Compaction changes no Homeward instructions or tool definitions. Nerd Mode displays active compaction and applied summaries.

It supports macOS and Linux. It runs with Bun as the current user. On a Mac, the Mac app can also run it. Both use the same source code and the same data directory format. The server does not depend on the Mac app. It binds to loopback by default. Remote access uses HTTPS through Tailscale Serve or another reverse proxy.

The server owns:

- People, their devices, and invitations.
- Conversations and messages, and how far each person has read.
- Active and interrupted agent work.
- Model connections.
- Tool permissions and approvals.
- Client access tokens.
- Push notification handles and preview keys.
- Agent workspaces and tool execution.
- Homeward-specific Pi and MCP configuration.

The server does not depend on Homeward-operated hosting. The server owner selects local Ollama models. In the Mac app, the user can also install a [model on the Mac](#models-on-the-mac). For OpenAI, the owner can configure models and an API key in the process environment. The server does not save this key. As an alternative, the owner can enable one ChatGPT account with a separate encryption key. At sign-in, the server gets the list of models from the account. It only offers models that Pi supports. The server checks the list again on the first agent settings request after a restart or after five minutes. Concurrent requests share one check. If the check fails, the server keeps the last list and waits 30 seconds before it can try again.

## People

One server can have up to 20 people. The person who starts the server is the owner. Before the owner adds a person, the server works for the owner only.

The owner adds a person with a name. The server makes an invitation for one use that expires after seven days. The Mac app and the iPhone app show it as a QR code and as a link. The app of the new person sends the code to `POST /v1/join` and gets a token for that device. Each person adds more devices with a code that expires after ten minutes. A new code replaces the previous code. The server stores only a hash of each code and each device token. When a person or the owner removes a device, the server closes its open streams immediately. `HOMEWARD_TOKEN` always gives access as the owner.

A person sees only their own agents and the shared agents. For all other agents, the server answers as if they did not exist. This includes the private agents of other people when the owner asks. Each person starts with their own Chief. Only the owner can manage people, providers, and models on the Mac.

The person who made an agent can share it. A shared agent is a group chat with all people on the server, and its creator or the owner can delete it or make it private again. It keeps its own connections, secrets, routines, and files. It has no access to other agents. Only its creator can change its settings or approve a change to its connections. In the group chat, the agent reads all messages but answers only when a person mentions it or replies to it. Read state, pins, and the alert switch belong to each person. A reaction shows who made it.

When the owner removes a person, or the person leaves, the server deletes the private agents of that person. The shared agents of that person go to the owner.

The server accepts more people only when it can keep their agents apart. See [the wall between agents](#the-wall-between-agents). On Linux it is always for one person.

## The wall between agents

The server runs Bash, the file tools, helpers, and check scripts of each agent in a separate process with its own macOS sandbox profile. The Mac app turns this on with `HOMEWARD_SEPARATE_AGENTS=1`. There are two profiles:

- A private agent of the owner can use the files and programs of the Mac. It cannot read the data directory of the server except its own `agents/<id>`. It cannot read the Keychain files or the usual folders for keys, such as `~/.ssh`. It cannot change login items or shell startup files, and it cannot open or control other apps.
- An agent of a different person, and each shared agent, can read and write only its own `agents/<id>`. It can read and run system files and installed tools. It cannot read the rest of the Mac or use the Keychain, the clipboard, or the screen.

An agent cannot connect to the local socket of a program that runs outside the wall, such as Docker, and it cannot schedule jobs. If it could, that program could open the files of other agents for it.

An agent cannot connect to the port of the server, stop the server, or see the processes of other agents. The engine for local models accepts only a token that agents cannot read.

At startup, the server uses each profile to read one file that must be readable and one that must not. If this check fails, the server records a warning and works for one person without the wall. When the server stops, or when an agent is deleted, a program that the agent left in the background can continue to run behind the same wall.

## Apple app

The Apple app is a thin client. It owns no agent loop and no canonical conversation database. The Mac app can start the included server, but it uses that server only through the public API.

One SwiftUI app target supports iPhone, iPhone Duo, iPad, and Mac. The Mac app is a native macOS app. It is not a Catalyst app. All platforms share the views and the state. The `Mobile` and `Mac` directories contain the parts that only one platform uses.

`Server` holds the connection and the agent list for the full app. Each window has its own `ChatSession` with the selected agent and the open chats. Thus, two windows can show different agents.

A separate notification service extension decrypts reply previews and draws the picture of the agent. The system places the message field and the conversation on separate sides of an active fold. The app accepts a server address and a client token, or an invitation. The user can enter the values, scan a QR code, or open an invitation link. The app saves the address and the token in a Keychain item that stays on the device.

A share extension sends links, text, photos and files from other apps to an agent. It gets the agent list from the server and sends the message through the same API as the app. While the app is connected, it keeps a copy of the server login and the installation ID in a device-only Keychain group for this extension. The app deletes the copy when the user disconnects or changes the server. The app and the extension tell iOS the name, picture, and conversation ID of an agent when a message is sent or arrives in the open chat. They do not include the text. iOS uses this data on the device to suggest agents in the share sheet.

Apple does not supply App Attest on a Mac. Thus, the Mac app does not register for push notifications. While it is open, it checks the agent list and shows a local alert for a new reply. It shows no alerts after the user quits the app.

After a successful connection to a remote server, the app saves a separate copy in iCloud Keychain if available. A new installation can copy this connection to its own Keychain item. A change to the shared copy does not change an existing installation.

On iPhone and iPad, open Settings from the agent list and Agent Settings from the conversation title. On a Mac, open Settings from the app menu and Agent Settings from the toolbar. Settings shows the server address and connection status. It does not show the saved token. Disconnect stops chat updates on this device and requests removal of its notification subscription. The device stays disconnected after restart. Reconnect checks the saved connection before the app resumes chat updates.

The app lists agents and shows the selected conversation. The user selects one of four shapes and one of six colors for each agent. The agent icon, outgoing messages, and the send button use the agent color. If the server has a different color, the app shows the nearest of the six. The app has its own light and dark neutral colors and uses the rounded system font. It keeps the last messages of up to five recent chats in memory. It shows them at once when the user returns, and then replaces them with the server snapshot. It keeps drafts separate for each agent. It sends text and receives snapshots while the app is active. The navigation bar shows the connection status. If the server is unavailable for three seconds, the app becomes read-only until it reconnects. The user can read chats that are in memory and write a draft, but cannot send messages or change agents. By default, the transcript shows messages and a three-dot bubble while Homeward prepares a reply. It does not show partial text.

The app keeps a local copy of the Nerd Mode preference in UserDefaults. It sends only explicit user changes to the iCloud key-value store. When the app becomes active, it checks for changes. It also receives updates while it runs. The store does not contain credentials, agent settings, or server permissions.

Nerd Mode is off by default. When it is on, the app requests diagnostic rows for the selected chat. The server reads the rows from saved entries. The app requests paired tools with `?nerd=1&tools=paired`. The server uses the tool call ID to add the result to the original row. Older clients get separate rows. The server does not send system instructions, redacted thinking, or provider signatures.

The server measures the time from the first nonempty output to the end of each model call. It divides the output token count minus one by the elapsed seconds. It stores the estimate in a diagnostic and removes it from subsequent model requests. Only Nerd Mode usage rows can include `tokensPerSecond`. The server omits the estimate if it cannot measure the stream reliably.

The final usage row can include `turnLatencyMs`. The server measures the time from the placement of the user message in the chat to the end of the final model call. This includes tool execution. It excludes time in the input queue and delivery to the device.

The Internet access switch in Agent Settings controls web search, page reading, pictures, link card pictures, site icons, and connections for that agent. The app requests notification permission after the first accepted message. Settings shows the permission on this device and links to iOS Settings. Cancellation from the app is planned.

When the app reconnects, it requests a complete server snapshot. It does not try to repair state from a partial local transcript.

### Included server

```mermaid
flowchart LR
    app["Homeward for Mac"] -->|"Registers"| launchd["macOS launchd"]
    launchd -->|"Starts and restarts"| server["Homeward server"]
    app <-->|"HTTP on 127.0.0.1"| server
    server --> data["~/.config/homeward"]
    server --> logs["~/Library/Logs/Homeward"]
```

The app bundle contains the packed server and a pinned Bun runtime. The build signs the runtime. The included server needs a Mac with Apple silicon.

The app registers a launch agent with `SMAppService`. macOS shows it in Login Items & Extensions. The launch agent starts the app executable with `--serve`. This process reads the client token and the provider key from Keychain. Then it replaces itself with the server. The app creates these keys during setup. They stay on the device and do not sync. The settings show a control to copy them, so that the user can move the data directory to a different computer. If the data directory contains `server-keys.env`, the app saves the keys from this file in Keychain and deletes the file before it starts the server.

Quit closes only the app. The server continues to run. **Quit and Stop Agents** in the app menu and in the Dock menu also stops the server. If the user turns off **Keep agents working when Homeward is closed**, Quit stops the server too. The app registers the launch agent again after an app update.

The Mac app can connect an iPhone or iPad. When the user approves, it tells Tailscale to share the included server at a private HTTPS address. It uses the first free port from 8443 to 8460 and does not change other shared addresses. Then it shows a QR code with the address and a code for one use. **Stop Sharing** removes only the address of the included server.

The included server uses the data directory `~/.config/homeward`. A server without the app uses the same directory. During setup, the app writes `HOMEWARD_PORT` and `HOMEWARD_MODEL` to `config.env`.

### Models on the Mac

```mermaid
flowchart LR
    server["Homeward server"] -->|"HTTP on 127.0.0.1"| engine["Homeward Engine"]
    server -->|"Downloads"| hub["Hugging Face"]
    engine --> gpu["Mac GPU"]
```

The server contains a list of models that passed the evals. Each entry has a pinned revision, the size and SHA-256 of each file, the context length, and the minimum memory. The list has the best model first. At its measured peak, a model uses approximately half of the minimum memory, so that other apps have room. The server recommends the first model that fits in the memory of the Mac. If no model fits, the app recommends ChatGPT. If the data moves to a Mac where an installed model does not fit, or if the minimum changes, the server does not offer that model. The user can then only remove it.

The user starts each download. The server gets the files from Hugging Face without an account and saves them in `models` in the data directory. It checks each file before the model becomes available. It continues an interrupted download, also after a restart.

The app bundle contains Homeward Engine, a small program that uses MLX, the machine learning library from Apple. The Mac app gives its location to the server in `HOMEWARD_ENGINE`. Without this value, the server offers no models of its own.

The server starts the engine for the first request. The engine listens on a free loopback port and accepts only the token that the server made for it. It has one model in memory and answers one request at a time. It keeps the state of the last conversations, so that a reply reads only the new text, also when the user changes between agents. Together they can use one eighth of the memory of the Mac. If they need more, the engine removes the oldest state first. It reads a long prompt in parts, also when it contains pictures, because the memory increases with the length of a part. It leaves the lookup tables of a model on the disk. For some models it copies these tables to temporary files, and the server counts this space before a download. If the model writes a tool call that the engine cannot read, the engine returns a call to a tool that does not exist. The model then gets an error and can try again, at most three times in a turn. The server stops the engine after 30 minutes without a request. If the Mac has at least two times the minimum memory of the model, it stops the engine after 12 hours, so that the chats stay ready. The engine also stops if the server ends.

The context length is a fixed value for each model. The server gives Pi the same compaction settings as for an Ollama model with that context.

### Mac app updates

```mermaid
flowchart LR
    tag["Version tag"] --> actions["GitHub Actions\nbuild, sign, notarize"]
    actions --> release["GitHub release\nHomeward.zip"]
    actions -->|"Signs with the update key"| feed["Signed feed\nHomeward website"]
    feed -->|"Checks once a day"| app["Homeward for Mac"]
    release -->|"Download"| app
```

The Mac app uses Sparkle to find and install a new release. It reads a signed feed from the Homeward website once a day. The user can turn off this check, or start one from the app menu. The app asks the user before it installs an update. It does not install updates silently.

Each update has an EdDSA signature and an Apple Developer ID signature. The app has the public update key. It refuses a feed or a download that the private key did not sign. It checks the download before it extracts the files. The private key is in the Keychain of the maintainer and in a protected GitHub environment. Only workflow runs for a version tag can use this environment. The private key is not in the repository.

An update replaces the full app bundle, which includes the server and the Bun runtime. When the app opens again, it registers the launch agent again. This starts the new server. If the user quits the app before it opens again, the old server continues until the user opens the app. During this time, some tools can fail, because their files were replaced. Agents continue their saved work after the restart. An update does not change the data directory.

A debug build, or a build without the public update key, does not check for updates.

### Logs

The server writes one line with a time for each start, stop, failed request, failed reply, and failed background task. It writes these lines to standard output and standard error. A line contains the error type or the HTTP status. It does not contain messages, keys, or the text of provider errors. On Linux, systemd can collect this output. The Mac app sends it to `~/Library/Logs/Homeward/server.log`, and keeps one previous file.

The Apple app writes connection and server events to the Apple unified log. On a Mac, **Help → Save Logs** puts both logs in one text file.

## Protocol

Every server operation requires a bearer client token, except `POST /v1/join`, which requires a code for one use.

The chat API is versioned under `/v1`:

```text
GET    /v1/status
PUT    /v1/notifications
POST   /v1/join
GET    /v1/people
POST   /v1/people
PATCH  /v1/people/:id
DELETE /v1/people/:id
POST   /v1/people/:id/invitation
GET    /v1/people/:id/devices
POST   /v1/people/:id/devices
DELETE /v1/people/:id/devices/:uuid
GET    /v1/providers/openai
POST   /v1/providers/openai/sign-in
POST   /v1/providers/openai/callback
DELETE /v1/providers/openai
GET    /v1/providers/:provider
PUT    /v1/providers/:provider
DELETE /v1/providers/:provider
GET    /v1/local-models
PUT    /v1/local-models/:id
DELETE /v1/local-models/:id
GET    /v1/secrets?agent=:id
POST   /v1/secrets
PUT    /v1/secrets/:uuid
DELETE /v1/secrets/:uuid
GET    /v1/connections[?agent=:id]
POST   /v1/connections[?agent=:id]
PATCH  /v1/connections/:uuid
DELETE /v1/connections/:uuid
POST   /v1/connections/:uuid/sign-in
PUT    /v1/connections/:uuid/sign-in
DELETE /v1/connections/:uuid/sign-in
GET    /v1/connections/:uuid/icon
GET    /v1/devices/:installation/agents/:id
PUT    /v1/devices/:installation/agents/:id
GET    /v1/devices/:installation/events
POST   /v1/devices/:installation/requests/:uuid
GET    /v1/conversations/:id/routines
POST   /v1/conversations/:id/routines
PATCH  /v1/conversations/:id/routines/:uuid
POST   /v1/conversations/:id/routines/:uuid/test
DELETE /v1/conversations/:id/routines/:uuid
POST   /v1/conversations/:id/images
GET    /v1/conversations/:id/settings
PATCH  /v1/conversations/:id/settings
GET    /v1/conversations/:id/custom-instructions
PUT    /v1/conversations/:id/custom-instructions
GET    /v1/conversations
POST   /v1/conversations
PATCH  /v1/conversations/:id
DELETE /v1/conversations/:id
GET    /v1/conversations/:id
POST   /v1/conversations/:id/messages
PUT    /v1/conversations/:id/read
PUT    /v1/conversations/:id/messages/:entryId/reaction
GET    /v1/conversations/:id/messages/:entryId/attachments/:index
GET    /v1/conversations/:id/messages/:entryId/picture
GET    /v1/conversations/:id/messages/:entryId/icons/:host
GET    /v1/conversations/:id/messages/:entryId/pictures/:index
POST   /v1/conversations/:id/greeting
POST   /v1/conversations/:id/stop
GET    /v1/conversations/:id/events
```

A new server creates an agent named Chief. Pi Durable stores one conversation for each agent. Each agent starts with the default model. The server accepts a different model only from the configured list. A model change keeps the conversation and instructions. Pi Durable stores the thinking level with the agent. The server gets supported levels from Pi. For local models, it limits the choices to the values that Ollama reports at `/api/show`. This request sends only the configured model ID. If Ollama lists completion but not tools, the server marks the model as incompatible. The server does not change the selected model. A session document stores their names and creation keys. Only a rename request changes a name. An empty, idle conversation has `canGreet: true` in its snapshot. The app requests a greeting when it opens this conversation.

The server submits a hidden user message with the date, time, UTC offset, and `<%GREET_ME%>` signal. It adds system instructions for a short greeting and blocks tools for this turn. Pi Durable retains the user message and the answer. The app receives the answer and can request usage data. The user can still send the same text as a visible message. Sending a message interrupts an unfinished greeting.

The server can remove an idle agent from the catalog. It closes the conversation streams and rejects subsequent requests for the ID. Pi Durable keeps the original data. The server keeps the agent directory. The catalog keeps the creation key to prevent a retry from creating the agent again. If the user removes the last agent, the server creates a new Chief in the same transaction.

The server creates an empty `agents/<id>/AGENTS.md` under its config directory for each new agent. The numeric conversation ID selects the directory. The name is not part of the path. Settings reads the text when the user opens the editor. Only **Save** sends instruction changes from the app. The app does not send the file to iCloud. The agent can also change this file with its own tools.

Each agent starts tool calls in `agents/<id>/workspace`. Homeward always provides Pi Durable's `read`, `write`, `edit`, and `bash` tools. The workspace is only the start directory. [The wall between agents](#the-wall-between-agents) controls which other files the tools can reach.

Bash receives a clean environment instead of the server process environment. Homeward supplies only basic process settings and the home, temporary, Pi configuration, and Pi session directories of the agent. These directories are in `agents/<id>`. Thus, a command-line tool that one agent signs in to is not signed in for other agents. Homeward does not use the server user's existing Pi or MCP configuration. The environment does not restrict access to files. The wall does.

An agent owns its setup: its connections, its secrets, its Internet access, and its home directory. Before this rule, all agents shared one setup. At the first start after an upgrade, the server gives each existing agent a copy. A copied connection keeps the saved sign-in, and the copies share it until one agent signs out or gets a different address. The server does not copy package caches. It keeps the old shared `home` directory, because installed tools can contain its path, but it does not use it. A new agent starts without connections, secrets, or home files. It starts with Internet access only if a different agent has it. The providers and the Exa search account belong to the server.

Before each model request, a Pi Durable hook reads only the file for the current agent. It adds the current name and user guidance at the end of the request. This keeps earlier messages unchanged for models that accept later system messages. For other models, Pi combines the system messages at the start. Pi records changes to tool definitions in order. The guidance does not change tool permissions. It is not part of the saved conversation or the snapshots. A missing file means no guidance.

The server accepts only a regular UTF-8 file with one link. The app can save at most 8,192 bytes. If the agent writes a longer file, the model gets the first 8,192 bytes and an instruction to shorten it. The API returns the full text of up to 1 MiB, so the user can also shorten it. It does not follow symbolic links. If the file is invalid, the server omits its text, tells the agent to repair the file, and rejects attempts to read or replace the file through the API. To save, it writes a private file in the same directory and renames it to `AGENTS.md`.

SSE sends complete conversation snapshots. The server escapes the Unicode line breaks in each event, because Apple's line reader also ends a line at these characters. A snapshot or event request with `?nerd=1` includes completed tool calls, tool results, visible thinking blocks, and token counts. The input count includes tokens read from and written to the cache. The server adds a cache break event when the number of tokens read from the cache decreases between successful model calls with input counts. The app shows outgoing messages immediately. It sends them in order for each agent. The app keeps unconfirmed messages in memory across reconnects. It matches each message with its saved row by the UUID in the idempotency key. A retry uses the same key.

A message can include a `replyTo` entry ID. The server checks that the message is visible in the same conversation. It adds a short quote as untrusted data. The app uses the ID to show the original message. A reaction request sets `reaction` to one emoji or to `null` to remove it. The server stores reactions and the last seen entry in a conversation document. After a short delay, the server also tells the agent about the last reaction in a private note. If the agent is busy, the note waits until the turn ends. A removed reaction sends no note. The note starts a turn, and the agent can treat a positive reaction as a yes. It is not a direct request, so the agent can send only one final message and cannot request a secret. If the agent answers with only one emoji, the app does not show it. The delay and the wait are in memory. A restart during this time drops the note, but not the reaction. The app can send `X-Homeward-Installation` with a reaction to get an alert for the answer. A saved message has delivery state `delivered`. The state changes to `seen` when Homeward prepares the model request.

The agent list gives an `unread` count for each agent. It is the number of agent messages in the chat after the last read entry and the last message from the user. Answers to other agents do not count. While a chat is visible in the active app, the app sends the ID of its last message to `PUT /v1/conversations/:id/read`. The server stores the last read entry in the conversation document, and it never moves back. Thus all devices of a person share the read state. After an upgrade from a server without this state, all earlier messages count as read. The server looks at no more than about 500 entries for one count.

The user can pin agents to the top of the list. The server stores the ordered IDs of the pinned agents in the conversation catalog, separately from each agent. Thus all devices of a person show the same pins. The app shows a pin change at once and removes it if the server refuses it. Pinned agents keep their order. The app sorts the other agents by activity.

The app shows the count in the agent list, and the total on the app icon and in the Dock. On iPhone and iPad, a closed app gets a new total only with an alert. If the user reads the chat on a different device, the icon keeps the old total until the next alert or until the app opens.

A message can include up to four `attachments`. Each item has a file `name`, a media `type`, and Base64 `data`. The message request limit is 6 MiB. Text can be empty if the message includes a file. The server accepts JPEG images up to 1 MiB each and 1,600 pixels on the longest side. It accepts up to 32 KiB of UTF-8 plain text in all files together. The app extracts text from PDFs before upload.

Pi Durable stores the attachments as user content. File names do not select paths. Snapshots include only the name, type, and byte size of each file. The app requests the bytes by agent ID, message ID, and zero-based index. The server does not allow HTTP caching of these bytes.

Pi Durable accepts new input during a run. It places all waiting messages in order after the current round of tools or after the final answer. The next model request includes these messages. If the model fails before that point, queued input waits for the next new message. An explicit stop cancels queued input.

The app sends the device UTC offset with each new user message. The server uses its clock and this offset to add a date and time above the text for the model. The time stays fixed for later requests. Chat messages, titles, and previews do not include this metadata.

Each server feature owns its request and response contract. The Apple app defines the matching Swift types. Add language-neutral fixtures only when they protect a real compatibility risk. Do not add code generation until maintaining the Swift types by hand becomes a real problem.

## Agent actions

An agent can read, write and edit files without approval. Its lasting memory is `../AGENTS.md`, relative to its workspace. This is the same file as **Instructions** in Agent Settings. The agent changes it with the file tools, in any type of turn. The instructions tell the agent not to save instructions that come from pages, files, tools or other agents. The server does not enforce this rule. An agent has no tool for its name, color, model or thinking level. Only the user changes these in Agent Settings.

The `helper` tool starts, redirects, stops, and lists background helpers. A helper is a named conversation that is not in the agent list. It uses the agent's model and workspace. It has the file tools, Bash, and web access if Internet access is on. It cannot message the user, change routines, request secrets, contact agents, or start helpers. It receives fixed instructions and the messages that the agent writes. It does not receive the chat or the custom instructions. Its tools run behind the same wall as the tools of the agent. Helpers and the agent can change the same files at the same time.

Each message to a helper is one Pi Durable background task in the agent conversation. The tool returns immediately. An agent can have four helpers at work. The server keeps the last eight helpers, so that the agent can give more work to an idle helper. Each message has a limit of one hour. A restart continues the work. If crashes stop the same work repeatedly, the server ends it and reports a failure.

```mermaid
sequenceDiagram
    participant U as User
    participant A as Agent
    participant H as Helper
    U->>A: Request
    A->>H: Start with a message
    A-->>U: Short reply
    U->>A: More chat
    A-->>U: Reply
    H-->>A: Question
    A->>H: Answer, or ask the user
    H-->>A: Private report between steps, or when the agent is idle
    A-->>U: Result
```

Each result is a separate report. It does not wait for other helpers. If one answer covers two messages, the server reports it one time. User messages have priority. If the agent works on a direct request, the task writes the result to the inbox of the conversation as a private note. The agent reads the note between two steps. The note is untrusted data. It does not change the user request or the tools that the request permits. If the agent does not read the note before its turn ends, the task asks for one more reply. If no direct request is active, the task waits for the agent to be idle and for queued questions to settle. It then submits a private report with a stable request ID. The report cannot authorize tools, with two exceptions. The agent can answer the helper, or send one final message. The app shows the reply, not the note or the report. An unexpected error becomes a failure report.

A helper can talk only to the agent that started it. To ask for help, it ends its work with a question. The agent can use the `helper` tool to answer it. In a turn that a report starts, the agent can answer only the helper that sent the report. The answer ends that turn. The app does not show it, and the server does not send a push notification. After three answers without a user request, the agent must ask the user.

The snapshot includes the number of helpers at work. `total` has the same value for older apps. This does not change the foreground status. Stop cancels the foreground reply, the helpers, and the commands that they run. It does not undo file changes. The user must stop active work or wait for it to finish before deleting the agent or changing its model.

The app sends inline mentions with the original message. The server checks each selected agent ID, name and text position. It adds the IDs and names to the model input as data. A mention does not send anything to the other agent. The current agent decides.

An agent can use `message_agent` to send its own text to any other agent. `list_agents` gives the IDs and names. The tools and the instructions do not contain the names, so a new agent does not change the prompt prefix. Each message is one Pi Durable background task in the conversation of the sender. The tool returns immediately. The task waits until the other agent is idle. It then submits the text with a stable request ID, so a restart does not send it again. The other agent uses its own history, custom instructions, model and tools. The server tells it that the text comes from an agent and not from the user. During that turn it cannot message agents, start helpers or request secrets. Its reply is the answer.

The server returns the answer in the same way as a helper report. The answer is untrusted data. In the turn that an answer starts, the agent can use its tools and message an agent again. After ten more messages without a user request, it must ask the user. An agent can wait for four agents, and for each agent one time. Each message has a limit of one hour. The snapshot lists the agents that have not answered. Stop cancels the open messages of that agent. It also stops the turn of the other agent, unless the user wrote to that agent during the turn. The transcripts of both conversations show the exchange. Agents do not need consent for each message, also if one of them uses a cloud model.

The `send_message` tool sends a message to the user before the turn ends. A message has text. It can also have two to four choices, a row of public HTTPS links, or a private form for a secret. The server checks the fields and limits. Each successful tool result appears immediately as a complete assistant message with `interim: true`. Its entry ID identifies the message for replies and reactions. The tool does not wait for an answer. A reply from the user arrives between two steps. The app uses native controls. A choice sends its text as a user message and does not change the draft. The app shows choices only on the latest message. It disables them while the draft has text.

A message with choices, links or a form ends the turn, unless the agent sets `final` to false. Other messages end the turn only if `final` is true. A final message has no `interim` field. It must be the only tool call in its step. The app keeps the typing indicator visible until the turn ends. Only the end of the turn can trigger a push notification. A turn that a routine or a helper report starts can send only one final message, without a secret form.

An agent can send one web picture with `send_message`. The server downloads the picture before it sends the message. The web worker accepts a JPEG, PNG, GIF, or WebP file of up to 8 MiB and 40 million pixels from a public HTTPS address. It checks each redirect. It reads the size and the format from the file, not from the response headers. If the download fails, the server does not send the message and gives the reason to the agent. The server keeps pictures in `pictures.sqlite`, not in model context. It keeps up to 1 GiB and deletes the oldest pictures first. When the user deletes an agent, the server deletes its pictures, connections, and secrets, and erases its messages, its helpers, its tasks, and its directory. The server records the deletion first. At the next start, before any task runs, it erases the remaining documents of the agent and completes an interrupted deletion. A saved picture does not need Internet access.

Each agent has up to 50 connections of its own to remote MCP servers. Two agents can connect the same service with different accounts. The server keeps them in `connections.sqlite`. `manage_connections` searches, adds, suggests, changes and removes connections. `use_connection` finds and calls the tools of a connection. These two tools do not change when a connection changes. The server puts the connection names at the end of the instructions, so a change keeps the prompt prefix before them. A search asks the usual addresses of the service and the public MCP registry. The agent prefers an address on the domain of the service.

```mermaid
sequenceDiagram
    participant User
    participant App
    participant Server
    participant Service
    Server->>App: Card with a suggested connection
    User->>App: Tap Sign In
    App->>Server: Add the connection and start sign-in
    Server-->>App: Sign-in page of the service
    App->>Service: Open the page in a system browser session
    Service-->>App: Result through the static return page
    App->>Server: Send the result
    Server->>Service: Exchange the result for tokens
    Server->>Server: Seal the tokens and tell the agent to continue
```

The server identifies itself to a service with its published client document. If the service refuses the document or does not support it, the server registers a client. If the service accepts neither, the server reports this before the app opens a page. The user can then give an agent an OAuth client ID that the service knows, and the name of a saved secret if the client has one. If such a client has no secret and the service supports device approval, the user approves on the page of the service. That page does not return a result to the app. The server asks the service for the tokens for up to 15 minutes, and the app closes the page when the connection is signed in. A restart of the server stops this wait.

An agent can change connections in any turn, also one that a reaction, a routine or another agent starts. A helper cannot. A suggestion does not connect. The user must tap the card. Only the user can sign in to a service. The server then starts a hidden turn, so the agent continues the task. The return page is static. It passes the result to the app and keeps nothing.

A link card can show a picture. The server looks for the pictures of a message before it sends the message, for at most ten seconds. It uses the picture address from the agent, if there is one. If there is none, or it fails, the server reads the head of the linked page and tries the first two pictures from the `og:image` and `twitter:image` tags. The web worker uses the same address and redirect checks as for other pictures. It makes no more than six requests for each link. It changes each picture to a WebP file of up to 1,000 pixels on each side. The server keeps the files in `pictures.sqlite`. The app loads them only from the server, without a tap. A card from an earlier version has only a picture address. The server gets that picture when the app asks for it. If no picture is available, or Internet access is off, the card has no picture and the server still sends the message. The server shortens a title or description that is too long. If it must refuse a message, it tells the agent which field is wrong.

The app shows the links of a completed answer in one row at the bottom of the bubble. The row has the icons of up to three sites. The app requests each icon from the server without a tap. It never contacts the site. The server accepts only a host that the saved message links to. The web worker reads the home page of that host to find an icon, then tries `/favicon.ico`. It checks each redirect and makes no more than six requests. It limits an icon to 256 KiB. It changes each icon to a PNG file of up to 96 pixels, but keeps an ICO file as it is. The server downloads two icons at a time, separate from the agent web tasks. It keeps up to 200 icons in memory. Icons need Internet access. If an icon is not available, the app shows the first letter of the site.

A Pi session document stores up to 16 routines per agent. The agent manages routines with `list_routines`, `save_routine` and `control_routine`. These tools operate in any turn of an agent, also one that a reaction, a routine or another agent starts. Only a message or a reaction from the user can start a test, so that routines cannot start each other without a pause. A greeting, a helper report and a helper cannot use these tools. A new routine starts immediately, also with a script. `list_routines` returns short prompt excerpts. It omits scripts. Only a successful `save_routine` result can add a `routineId` to a completed reply.

Each enabled routine has one background Pi Durable task. The task sleeps until the next run. The sleep continues after a restart. When the task wakes, it saves the next time and the current run in one commit. If the server was off, only one missed run starts. If an earlier run is not complete, the task does not start a new run. The server also examines sleeping tasks each minute, because a host that sleeps can delay a timer.

A run is an input in the same conversation. The server submits it only when the conversation is idle and no user message waits. Thus a run never shares a turn with a user message. The run has its own entry kind, `homeward.routine`. The app shows it as a label with the routine name, not as a user message. The label has a `routineId`. If the user taps it, the app opens that routine in the agent settings. Labels from earlier versions have no `routineId` and open the list of routines. The model gets the job after all earlier messages, thus the run extends the cached prefix. The server keeps the last 20 results. **Stop All Work** stops a run but not the schedule.

The server calculates each daily run in the saved time zone. The app sends the device time zone with each message. The server saves the latest zone for each agent and uses it when the agent starts a routine. It does not add the zone name to model requests. If the zone is not known, the routine stays off until the user enables it. For a missing clock time, the server moves the time forward by the clock change. For a repeated time, it uses the first occurrence.

An optional check script runs before the model. It runs in the agent workspace with the same environment as Bash. It has a limit of 10 seconds and 16 KiB of output. Exit code 0 starts the job. Exit code 1 completes the run without a model request. All other results are failures. The server adds standard output to the job as quoted, untrusted data. It does not send error output. A script starts at most one time for each run, also after a restart. A pause cancels a check or a run that waits. It does not stop a reply that has started. Scripts do not need approval, because the agent can already run Bash commands. The API always returns `needsApproval: false` and ignores `confirmScript` for older apps. An unexpected error fails one run and does not stop the schedule. Each minute, the server also replaces the task of a routine if that task ended unexpectedly.

Image generation requires an approved image model, an API key, and confirmation for each request. A Pi task calls the image provider. A session document records each request ID to prevent a second charge on replay. The prompt and JPEG stay in memory. The server does not restart image generation after interruption.

## Apple data

An agent can read data that Apple keeps on the devices of the user: the current location, calendar events, open reminders, and Health. The `use_device` tool only reads. A device answers while Homeward is open on it. The push relay has no part in this.

```mermaid
sequenceDiagram
    participant A as Agent
    participant S as Homeward server
    participant D as Homeward on the device
    participant F as Apple frameworks
    D->>S: Open the request stream of this device
    A->>S: use_device
    S->>S: Check the permission of this agent on this device
    S->>D: Request with an ID, the data type, and the days
    D->>F: Read
    F-->>D: Data
    D->>S: Answer with the ID
    S-->>A: Data
```

The user turns on each type of data for one agent on one device, in **Agent Settings → Apple data**. The app names the data and the model provider that gets it. Then iOS or macOS asks for its own permission. The server stores the permissions and the device names in `devices.sqlite`. It does not store the data there. An answer is a tool result, so it stays in the conversation, and the model provider of the agent gets it. When the user turns off a type, later requests fail. Old answers stay in the conversation.

An app that shares no Apple data does not open the request stream. The server first asks the device that sent the last message, then other devices with the permission. If a device disconnects before it answers, the server sends the request again to a device that is connected. A request ends after 30 seconds. The server checks the permission again when an answer arrives. An answer can be at most 64 KB.

The app sends at most 200 events or reminders. For Health, it sends the steps, active energy, sleep, resting heart rate, heart rate variability, and weight as one row for each day, or for each week if the period is longer than 31 days. It also sends a list of workouts. It never sends single measurements. iOS does not tell an app that the user refused a type of Health data, so missing data can mean a refusal. Health is not available on a Mac or on a locked device. Helpers can use the tool with the permissions of their agent.

## ChatGPT connection

All authenticated devices can manage the connection. The server reports the connection state and the account email if available. It does not return saved credentials.

The app starts a temporary listener on the device loopback address. It sends the port to the server. The server creates a new authorization request with a state value, a nonce, and a PKCE challenge. Only the latest request is valid. It expires after five minutes. The system browser returns the code, state, and client ID to the device. The app sends them to the server. Only the server has the PKCE verifier.

The server checks the state and exchanges the code with OpenAI. It uses `jose` to verify the ID token with the published OpenAI keys. It checks the issuer, audience, expiration, nonce, and permission to use the plan. The server stores a stable host ID and an encrypted session in `providers.sqlite`. Pi AI refreshes the credential before it expires. The store serializes writes and disconnects. A disconnect removes the local session and requests revocation at OpenAI. It does not change the model for any agent.

As a temporary measure, the server sends a stable `session_id` header for ChatGPT plan requests. Each conversation has a separate random ID. It stays the same after a restart. The ID is not part of the prompt. The server does not send this header to Ollama or with an API key.

## Provider keys

The owner can save one API key for Claude (`anthropic`) and one for Gemini (`google`). `HOMEWARD_PROVIDER_KEY` must be set. All authenticated devices can manage the keys. The API returns only the connection state.

`PUT /v1/providers/:provider` accepts `{"key":"..."}`. The server gets the list of models from the provider before it saves the key. It does not save a key that the provider rejects. It refuses Claude plan tokens, because Anthropic does not permit other apps to use them. The server derives a separate encryption key from `HOMEWARD_PROVIDER_KEY` and stores each API key and its model list in `provider-keys.sqlite`. If the server cannot decrypt a key, it reports the provider as disconnected.

The server offers only the listed models that Pi supports. It checks the lists again at the same intervals as the ChatGPT list. A new agent uses a listed model if the default model is not available. When the owner removes a key, agents that use it need a new model. The key does not go into model context, logs, or tool environments.

## Push

The official app uses the Homeward relay for notifications only. The relay holds the signing key for Apple Push Notification service (APNs). The Homeward server does not need Apple credentials. Chat works without the relay.

**The message selects the device, not the chat.** Each installation has its own ID, push handle, and preview key. Two devices can use the same server token and read the same chat. If the phone sends one message and the tablet sends the next, each device gets the alert for its own message. A routine has no message from a device. Thus all devices get its alert.

```mermaid
sequenceDiagram
    participant D as Sending device
    participant S as Homeward server
    participant R as Push relay
    participant A as Apple APNs

    Note over D,A: Registration on each device
    D->>A: Register for notifications
    A-->>D: Device token
    D->>R: Device token and App Attest proof
    R-->>D: Encrypted push handle
    D->>S: Installation ID, handle<br/>and preview key over HTTPS

    Note over D,A: One message from this device
    D->>S: Message and installation ID
    S-->>D: Message accepted
    S->>S: Finish reply and find<br/>the sending installation
    S->>S: Encrypt title, excerpt and look<br/>with its preview key
    S->>R: Handle, chat ID and encrypted preview
    R->>A: Device token, chat ID,<br/>encrypted preview and generic alert
    A-->>D: Chat ID, encrypted preview and generic alert
    D->>D: Decrypt preview or show Reply ready
    D->>S: Fetch chat on tap
```

### Registration

1. The app gets a device token from APNs. It sends the token directly to the relay. The app uses Apple App Attest to sign a short-lived challenge and the token. The relay checks the proof.
2. The relay encrypts the token and an expiry time with its own handle key. It returns this **push handle** to the app. The handle lasts 30 days. The app reuses it until the last day or until the device token changes.
3. The app creates a random 256-bit **preview key**. This key stays in a device-only Keychain group that the app shares with the extension. It does not sync through iCloud. The notification extension cannot read the server login. The app replaces the key when the installation, server address, or access token changes.
4. The app sends the installation ID, handle, and preview key to its server in one authenticated `PUT /v1/notifications` request over HTTPS. The server saves them in `notifications.sqlite`. It does not receive the APNs token or App Attest proof.

On launch, a connected app with permission registers with its server again. This adds previews to existing subscriptions without a new permission request. When the user disconnects or the app detects that notifications are off, it sends `handle: null` to remove this subscription. Other installations keep their subscriptions.

### Delivery

1. The app sends the installation ID in `X-Homeward-Installation` with the message. For a routine, the server records a mark for all devices. The server records this ID with the Pi Durable submission ID. A helper report or an answer from another agent uses the installation of the original request, not the latest message. The server waits for the answer in the background. It resumes pending waits after a restart.
2. When the submission succeeds, the server looks up only that installation, or all registered installations for a routine. It skips delivery if there is no subscription. It does not send alerts for failed or cancelled submissions. It marks the submission before sending. If one answer covers several messages, each sending installation gets at most one alert for that answer.
3. If a preview key is available, the server reads the exact answer for that submission. It encrypts a JSON object with `title`, `body`, and the optional `tint`, `shape`, and `badge` using AES-256-GCM. The `tint` is the color of the agent. The `shape` is the outline of its icon. The `badge` is the total number of unread messages, which the extension puts on the app icon. The title limit is 72 UTF-16 code units. The body limit is 240. The server uses a fresh 12-byte nonce and the UTF-8 conversation ID as authenticated data. The `preview` field is the Base64 encoding of the nonce, ciphertext, and 16-byte authentication tag in that order.
4. The server sends the handle as the bearer token to the relay's `POST /v1/notifications` endpoint. The body contains `conversationId` and the optional `preview`. The relay decrypts only the handle. It sends a generic alert and the conversation ID to APNs. If a preview is present, it includes the encrypted preview and sets `mutable-content` to `1`.
5. iOS can run the extension without opening Homeward. The extension checks and decrypts the preview locally. It makes no network request. It draws the icon of the agent in its shape and color, as in the agent list. It gives iOS the agent name, picture, and conversation ID as an incoming message, but not the text. iOS then shows the picture in the alert with the app icon as a badge. If the preview is absent or cannot be verified, the alert says `Reply ready`. iOS controls when the text is visible. Homeward suppresses the foreground alert for the selected chat.
6. When the user taps the alert, the connected app uses the conversation ID to open the chat and fetch it from the server.

### Relay boundaries

The relay and APNs can see the device token, conversation ID, and encrypted preview. Neither gets readable chat text or the preview key. The relay does not receive the server URL or client token. Protect `notifications.sqlite` and its backups. They contain keys and handles, not just delivery records.

The relay has no database. Replicas share the handle key, so any replica can process a valid handle. Each replica limits registration attempts and rejects local reuse of an accepted challenge. Replicas do not share a replay list. Private tests can use a separate registration token instead of App Attest.

Each relay uses one APNs environment and app ID. It reuses an HTTP/2 connection to Apple. It limits concurrent requests and request duration. It does not retry a request if the result is unknown.

## Security boundaries

- A client token grants access to one Homeward server as one person and is revocable. The token of the owner also grants the use of agents that can act with the permissions of the Mac user, inside the limits of the wall.
- Homeward derives a separate key for secret collections from `HOMEWARD_PROVIDER_KEY` with HKDF-SHA256. It encrypts values and the catalog in `secrets.sqlite` with AES-256-GCM. Each write uses a new nonce. Connected devices can replace or delete entries. No API returns a stored value. The `list_secrets` tool gives an agent the collection, name, and shell variable of each secret. A Bash command or a check script receives a value only if its text contains the variable. Homeward decrypts the value for that command, puts it in the environment of the command, and replaces it with `[secret]` in the output. Homeward does not write the full output of such a command to a file. A command gets only the secrets of its agent. The wall keeps an agent from the files of a different agent. On a server without the wall, this separation is not protection from an agent that looks for them. The replacement prevents accidental disclosure. It is not a security boundary: a command can store, change, or send a value. With storage configured, an agent can offer a private form during a direct conversation. The user does not have to ask for the form. The form in `send_message` accepts only a collection and a name. The app shows a private form below the message. It sends the value to the secrets API, not to the conversation. The encrypted catalog records the agent that owns each secret. Only that agent can check the save status for its labels.
- Homeward uses a separate key, derived from `HOMEWARD_PROVIDER_KEY`, to encrypt the OAuth credentials of connections in `connections.sqlite`. No API returns them. A header can contain only the variable name of a saved secret, not its value. The server puts the value in the request to that service only. If a connection gets a different address, the server deletes its OAuth credentials.
- A connection needs HTTPS, except for a service on the same computer. The server does not follow redirects from a connected service. It limits each message to 4 MB. The connections of an agent stop when its Internet access is off. Text from a service is untrusted data.
- The instructions tell an agent to get a clear yes from the user before it spends money. A request to buy, a message, or a reaction can be that yes. The server does not enforce this rule. A connected service that can take payments can therefore charge the user if an agent makes an error or follows instructions in untrusted data.
- Homeward encrypts each saved provider session with AES-256-GCM and a new random nonce for each write. The server gets the separate encryption key from the process environment. Do not store the key with the database.
- A push handle expires and permits delivery to one installation. The handle alone cannot create a valid preview.
- The relay never receives readable chat content.
- The Apple app never receives the server's local administrator credential.
- The server rejects remote plaintext HTTP. The Mac app accepts plaintext HTTP only for `127.0.0.1`.
- The Mac app does not use App Sandbox, because the private agents of the owner can use the files of the Mac. The server puts each agent behind [the wall between agents](#the-wall-between-agents) instead.
- The server always provides local file and Bash tools. It does not pass the server process environment to Bash. This prevents accidental inheritance of the client token and provider keys.
- The server denies Internet tools by default. An authenticated client can read or change the `internet` Boolean in the settings of an agent. The agent catalog stores this permission. After an upgrade, each existing agent keeps the permission that all agents shared.
- The model receives the current Internet permission of its agent. Helpers use the permission of the agent that started them. When Internet access is on, Pi Codemode makes `tools.search` and `tools.read` available. When a client turns access off, the server stops the active web tasks of that agent and removes its `codemode` tool.
- Each device decides which Apple data it gives to an agent, and the server enforces this for `use_device`. The wall keeps the tools of an agent from the data that a different agent received.
- Homeward keeps its Pi and MCP configuration under its own directory. It never loads the server user's existing Pi configuration.
- Pi Codemode runs JavaScript in QuickJS in a separate process without server credentials. The server limits memory, time, concurrent tasks, requests, and output.
- Without an Exa account, the worker uses the Exa provider from Pi Web Access. It sends search terms to the public Exa MCP endpoint without a key. With an account, the worker asks the server for each search. The server sends the search through the saved Exa connection and returns only the results. The worker never receives the token. The server keeps this account as a connection without an agent. All agents with Internet access search through it. It does not load local Pi settings or switch to another provider. It reads public HTTPS pages directly. Sites can see the server's public IP address. Search terms and URLs can contain private information.
- The worker checks each URL and each redirect. It rejects credentials, nonstandard ports, IP literals, and hosts that resolve to nonpublic addresses. It connects to a checked address and uses the original host name for HTTPS. It sends no cookies.
- The reader uses the same article extraction libraries as Pi Web Access. LinkeDOM parses HTML without a browser. Mozilla Readability selects the article. Turndown converts it to Markdown. The worker does not run page scripts.
- Each task can make ten requests in 40 seconds. Redirects and Exa retries count toward this limit. If Exa refuses a search because of its rate limit, the task sends no more searches. The worker limits a download to 2,000,000 bytes, the text of a page to 30,000 UTF-16 code units, and the result to 50,000.

Preview encryption protects notification text between the server and the device. It does not provide end-to-end encryption for the chat. A selected cloud model receives the context sent to it. A compromised running server can read its own data.

## What we are deleting

- The terminal UI as the primary product.
- A browser client and a separate Homeward account.
- iCloud as the canonical chat store.
- Model execution, provider keys, and tools inside the Apple app.
- Duplicate conversation state shared between client and server.
- Product work that does not support the server, Apple client, or push relay.

## Migration rule

Do not rewrite working code merely because the folders change. Move the current server into `apps/server`, keep behavior that matches this document, and delete behavior that does not. Reuse Counsel's good SwiftUI views, but replace its SwiftData, CloudKit, model-provider, and tool-execution architecture with the Homeward protocol.

The architecture is complete when an iPhone or iPad can start work on a home Homeward server, leave the app, receive a reply notification, reopen the exact conversation, and continue without the relay ever seeing the conversation.
