# Architecture

Clef is a personal agent that runs on a computer you control. The server owns the agent, data, tools, and model connections. Native clients are remote controls for that server.

## System

```mermaid
flowchart LR
    subgraph phone["User's iPhone or iPad"]
        app["Clef app"]
    end

    subgraph home["User's Mac or Linux computer"]
        server["Clef server"]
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

    subgraph clefCloud["Clef-operated service"]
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

1. **Clef server** runs on the user's Mac or Linux computer.
2. **Apple app** connects directly to the user's server.
3. **Push relay** sends alerts through APNs.

The push relay is not in the chat data path. If it is unavailable, chat still works when the app is open.

## Monorepo

```text
clef/
  apps/
    server/       TypeScript server, installer, and local administration
    apple/        SwiftUI iOS app; macOS can follow
    push-relay/   Small public APNs relay
```

Do not add a monorepo framework. Use Bun workspaces for TypeScript. Keep the Xcode project beside them.

## Server

The server is a single TypeScript process built on:

- Pi Durable for conversations and agent execution.
- SQLite for structured state.
- The local filesystem for user-approved files.
- HTTP JSON for commands.
- Server-Sent Events for live conversation snapshots.

It supports macOS and Linux. It runs with Bun, either directly as the current user or in a Docker container. It binds to loopback by default. Remote access uses HTTPS through Tailscale Serve or another reverse proxy.

The server owns:

- Conversations and messages.
- Active and interrupted agent work.
- Model connections and encrypted provider credentials.
- Tool permissions and approvals.
- Client access tokens.
- Push notification handles and preview keys.
- User-approved files and workspace data.

The server does not depend on Clef-operated hosting. It loads only the selected provider: OpenAI or Ollama on the host computer. For OpenAI, the server reads the API key from its process environment and does not save it. Encrypted provider credential storage is planned.

## Apple app

The Apple app is a thin client. It owns no agent loop and no canonical conversation database.

One SwiftUI target supports iPhone, iPhone Duo, and iPad. The system places the message field and the conversation on separate sides of an active fold. The app accepts a server address and a client token. The user can enter the values or scan a QR code. The app saves both values in a Keychain item that stays on the device.

After a successful connection, the app saves a separate copy in iCloud Keychain if available. A new installation can copy this connection to its own Keychain item. A change to the shared copy does not change an existing installation.

Settings shows the server address and connection status. It masks the saved token. Disconnect stops chat updates on this device and requests removal of its notification subscription. The device stays disconnected after restart. Reconnect checks the saved connection before the app resumes chat updates.

The app shows a chat list and the selected conversation. It keeps drafts separate for each chat. It sends text and receives snapshots while the app is active. The navigation bar shows the connection status. By default, the transcript shows messages and a three-dot bubble while Clef prepares a reply. It does not show partial text.

The app keeps local preferences in UserDefaults. Tint color and Nerd Mode have separate keys in the iCloud key-value store. The app uploads only user changes. It saves the last tint color when the user stops adjusting it or the app enters the background. It checks for changes when the app becomes active and listens for updates while it runs. iCloud resolves conflicts for each key. When iCloud reports an account change, the app cancels any pending tint change. It loads the new account's values or uses the defaults. The store does not contain credentials or server permissions.

Nerd Mode is off by default. When it is on, the app requests diagnostic rows for the selected chat. The server reads the rows from saved entries. The app requests paired tools with `?nerd=1&tools=paired`. The server uses the tool call ID to add the result to the original row. Older clients get separate rows. The server does not send system instructions, redacted thinking, or provider signatures.

The Internet access switch in Settings controls web search and page reading for all chats on the server. The app requests notification permission after the first accepted message. Settings shows the permission on this device and links to iOS Settings. Cancellation from the app is planned.

When the app reconnects, it requests a complete server snapshot. It does not try to repair state from a partial local transcript.

## Protocol

Every server operation requires a bearer client token.

The basic text chat API is versioned under `/v1`:

```text
GET    /v1/status
PUT    /v1/notifications
GET    /v1/custom-instructions
PUT    /v1/custom-instructions
GET    /v1/permissions
PATCH  /v1/permissions
GET    /v1/conversations
POST   /v1/conversations
PATCH  /v1/conversations/:id
GET    /v1/conversations/:id
POST   /v1/conversations/:id/messages
POST   /v1/conversations/:id/stop
GET    /v1/conversations/:id/events
```

Pi Durable stores each chat as an independent conversation. The conversations use the same model and instructions. A session document stores chat names and creation keys. The server keeps the original conversation when it upgrades an existing database.

The server keeps custom instructions in `AGENTS.md` in its config directory. Settings reads the text when the user opens the editor. Only **Save** sends the text to the server. The app does not send it to iCloud. The agent has no tool to change it.

Before each model request, a Pi Durable hook reads this file. It adds a system section with user guidance for this request only. The guidance does not change tool permissions. It is not part of the saved conversation or the snapshots. A missing file means no guidance.

The server accepts only a regular file with one link and at most 8,192 bytes of UTF-8 text. It does not follow symbolic links. If the file is invalid, the server omits the guidance and rejects attempts to read or replace the file through the API. To save, it writes a private file in the same directory and renames it to `AGENTS.md`.

SSE sends complete conversation snapshots. A snapshot or event request with `?nerd=1` includes completed tool calls, tool results, visible thinking blocks, and token counts. The input count includes tokens read from and written to the cache. The server adds a cache break event when the number of tokens read from the cache decreases between successful model calls with input counts. A reconnect replaces the client's local view. Message requests include an idempotency key.

The app sends the device UTC offset with each new user message. The server uses its clock and this offset to add a date and time above the text for the model. The time stays fixed for later requests. Chat messages, titles, and previews do not include this metadata.

Each server feature owns its request and response contract. The Apple app defines the matching Swift types. Add language-neutral fixtures only when they protect a real compatibility risk. Do not add code generation until maintaining the Swift types by hand becomes a real problem.

## Push

APNs requires a public provider with the app's private push key. That is the only required Clef-operated service.

The relay runs as a separate Bun service. It uses one APNs environment and one app ID. It reuses an HTTP/2 connection to Apple. It limits the number of requests and the time for each request. It does not retry a request if the result is unknown.

Apple App Attest identifies the app. The app signs a short-lived relay challenge and its device token. The relay checks the signature and limits registration attempts. Each replica rejects local reuse of an accepted challenge. The replicas do not share a replay list. A private test can use a separate registration token instead.

A push handle permits only notification delivery. Each replica can read the same handles. The relay does not require a database.

Registration:

1. The Apple app gets its APNs device token.
2. The app sends the token to the push relay. It repeats this step before the handle expires or when the device token changes.
3. The relay returns an encrypted, expiring push handle.
4. The app saves that handle on its Clef server. The server maps an installation ID to the handle in `notifications.sqlite`. The device token and App Attest data do not go to the Clef server.
5. The app makes a random 256-bit preview key. It keeps this key in a device-only Keychain group that it shares with its notification extension. The extension cannot read the server login. The app replaces the key if the connection or installation changes.
6. The app sends the key to its Clef server with the handle over HTTPS. The server stores the key with the handle. The app repeats registration on launch. An existing user does not get a second permission request.

Delivery:

1. The server records the installation ID with the submission ID. It waits for Pi Durable to complete the reply. It resumes pending waits after a restart. A failed or cancelled submission does not send an alert.
2. If the device has a preview key, the server reads the exact answer for the submission. It encrypts the title and a short excerpt with AES-256-GCM. It uses a new random 12-byte nonce and the conversation ID as authenticated data.
3. The server sends the handle, conversation ID, and optional encrypted preview to the relay. The preview uses Base64 for the nonce, ciphertext, and authentication tag in that order.
4. The relay decrypts only the handle. It sends the ID and a generic alert through APNs. If a preview is present, it includes the encrypted preview and sets `mutable-content`.
5. The iOS notification service extension decrypts the preview on the device. iOS controls preview visibility. If the preview is absent or decryption fails, the alert says `Reply ready`.
6. When the user taps the alert, the app opens the conversation and fetches it from the server.

The relay is stateless. It stores no device registry, account, prompt, response, server URL, or Clef client token. Only the server and device have the preview key.

The relay source is open. The official Apple app uses the official relay because APNs credentials are tied to its bundle ID. A custom-signed app can use another relay.

## Security boundaries

- The client token grants access to one Clef server and is revocable.
- Clef does not persist provider credentials until encrypted storage exists.
- A push handle expires and permits delivery to one installation. The handle alone cannot create a valid preview.
- The relay never receives readable chat content.
- The Apple app never receives the server's local administrator credential.
- The server rejects remote plaintext HTTP.
- The server denies tool access by default. An authenticated client can read or change the `internet` Boolean at `/v1/permissions`. A session document stores this permission. An upgrade keeps Internet access on only if both previous permissions were on.
- The model receives the current permission. When Internet access is on, Pi Codemode makes `tools.search` and `tools.read` available. When a client turns access off, the server stops active web tasks and removes the `codemode` tool.
- Pi Codemode runs JavaScript in QuickJS in a separate process without server credentials. The server limits memory, time, concurrent tasks, requests, and output.
- The process sends searches to Mwmbl and public HTTPS page addresses to Jina Reader. It does not connect directly to addresses from the model. Search terms and addresses can contain private information.
- The worker returns only public HTTPS search results. It can repeat a search once with fewer words. The retry counts toward the limit of three requests per task. A failed page read produces an error, even if the reader reports the failure in an HTTP 200 response.

This is not end-to-end encryption. A selected cloud model receives the context sent to it. A compromised running server can read its own data.

## What we are deleting

- The terminal UI as the primary product.
- Browser and account-login paths.
- iCloud as the canonical chat store.
- Model execution, provider keys, and tools inside the Apple app.
- Duplicate conversation state shared between client and server.
- Product work that does not support the server, Apple client, or push relay.

A small local command remains for install, start, stop, status, recovery, and client-token creation.

## Migration rule

Do not rewrite working code merely because the folders change. Move the current server into `apps/server`, keep behavior that matches this document, and delete behavior that does not. Reuse Counsel's good SwiftUI views, but replace its SwiftData, CloudKit, model-provider, and tool-execution architecture with the Clef protocol.

The architecture is complete when an iPhone or iPad can start work on a home Clef server, leave the app, receive a reply notification, reopen the exact conversation, and continue without the relay ever seeing the conversation.
