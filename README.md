# Clef

Clef is a self-hosted personal agent. The server runs on a Mac or Linux computer that the user controls. Clients connect through an authenticated JSON and Server-Sent Events API.

> [!WARNING]
> Clef is under active development and is not ready for use. APIs, storage formats, and setup may change without notice.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system design.

## Run locally

Install [Bun](https://bun.com/docs/installation) 1.5.0. Run these commands from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
CLEF_TOKEN=replace-with-a-private-token-of-at-least-32-characters \
OPENAI_API_KEY=replace-with-an-openai-api-key \
bun start
```

The server listens on `127.0.0.1:8787` by default. On Linux and macOS, it keeps `config.env` and `conversations.sqlite` together in `~/.config/clef/`. If `XDG_CONFIG_HOME` is an absolute path, Clef uses `$XDG_CONFIG_HOME/clef/` instead. Set `CLEF_HOME` to override the entire directory. Docker uses `/data`.

On first start, Clef creates `config.env` with default settings. Edit `CLEF_HOST`, `CLEF_PORT`, or `CLEF_MODEL` in this file and restart the server. Environment variables take priority. Supply `CLEF_TOKEN` and `OPENAI_API_KEY` only through the process environment.

If you used the previous default directory, stop Clef and set `CLEF_HOME="$HOME/.clef"` to keep your history. To use the new location, move the old directory there while Clef is stopped. Do not overwrite an existing directory.

To use Ollama instead of OpenAI, set `CLEF_MODEL=ollama/<model>` in `config.env`. Replace `<model>` with an installed model name from `ollama list`. Restart Clef. Omit `OPENAI_API_KEY`. Clef connects to Ollama on port `11434` and does not fall back to OpenAI.

Use `bun run dev` to restart the server when source files change.

## Run with Docker

```sh
docker build -t clef .
docker run --rm \
  -p 127.0.0.1:8787:8787 \
  -v clef-data:/data \
  -e CLEF_TOKEN \
  -e OPENAI_API_KEY \
  clef
```

For Ollama, replace `-e OPENAI_API_KEY` with `-e CLEF_MODEL=ollama/llama3.2` and use your installed model name. The container must be able to reach Ollama at `host.docker.internal:11434`.

## Connect an iPhone or iPad

Open `apps/apple/Clef.xcodeproj` in Xcode. Select a signing team and a unique bundle ID. Run Clef on iOS 18 or iPadOS 18 or later. Use Xcode 27.1 or later for fold-aware layout on iPhone Duo.

Use a trusted HTTPS address that your device can reach. For example, with both devices on the same Tailscale network, run `tailscale serve --bg --https=8443 http://127.0.0.1:8787` on the server. Enter the resulting HTTPS address and the server's `CLEF_TOKEN` in Clef.

Alternatively, generate a QR code offline with this JSON format. Tap **Scan QR Code**, check the address, then tap **Connect**. Anyone who can read the code has the token. Never use an online QR generator or share the code.

```json
{ "server": "https://clef.example.com", "token": "replace-with-your-private-access-token" }
```

Clef saves the server address and token in Keychain. With iCloud Keychain on, a new install can use the last working connection from another device on the same Apple Account. Open the updated app on the connected device first. Changing the connection on one device does not switch your other devices. Each device still needs network access to the server.

Select a chat in the sidebar. On a narrow screen, tap Back to see the list. Tap the compose button to start a new chat or the pencil beside a chat to rename it. Clef uses the first line of your first message as a short title unless you choose a name. Each chat has its own history with the same agent.

Open **Settings** in the conversation to choose a tint color for outgoing messages, the send button, and controls. Changes to tint color and Nerd Mode sync through iCloud on the same Apple Account. Sync can take time. You can still change preferences without iCloud. When you upgrade, Clef keeps your existing settings on each device until you change them or iCloud delivers an update.

**Settings → Advanced → Nerd Mode** is off by default. Turn it on to inspect tool calls, results, and any thinking blocks the model shares. Tap a tool row to switch between **Call** and **Result** in one sheet. **Copy** copies the selected tab. This also works for saved chats and does not turn on model thinking or Internet access.

Each model call shows total input tokens, output tokens, and the percentage of input read from cache. A yellow **Cache break** means the model reused fewer tokens than on its previous measured call in that chat. A longer prompt can lower the percentage without breaking the cache.

On a hardware keyboard, press Return to send or Shift-Return for a new line. Command-Return also sends. On the iPad onscreen keyboard, tap **Send**.

In **Settings → Server**, check the connection status or choose **Change Server or Token**. Clef checks new details before replacing the saved connection. **Disconnect** pauses this device only. The address and token stay in Keychain so you can **Reconnect** without entering them again.

### Custom instructions

Open **Settings → Custom instructions**, enter guidance for Clef, then tap **Save**. To remove it, tap **Clear** and then **Save**. Changes apply to the next model request in every existing and new chat on this server. They do not change a request already in progress.

Clef saves the text in `AGENTS.md` in the server’s config directory (normally `~/.config/clef/` or `/data` in Docker), not in iCloud. It reads the file again for each request, so edits on the server do not require a restart. Use up to 8,192 bytes of UTF-8 text. The selected model receives these instructions. Do not include secrets. The agent cannot edit them or use them to grant itself permissions.

### Optional Internet access

Turn on **Settings → Internet access** to let Clef search the web and read public HTTPS pages. This switch applies to every chat and device on this server. It does not sync through iCloud. It is off by default. When you upgrade, it stays on only if both **Web search** and **Read web pages** were on.

Clef sends search queries to [Mwmbl](https://mwmbl.org/) and page URLs to [Jina Reader](https://jina.ai/reader/). These services can return incomplete or cached results and can limit requests. Keep Internet access off for sensitive work. The model chooses queries and URLs, which can reveal information from the conversation.

## Reply notifications

After your first successful send, iOS asks whether you want notifications. You can decline and keep chatting. Open **Settings → Reply notifications** to check the status on this device. Choose **Open Notification Settings** to change it. If Settings opens at the top level, choose **Notifications → Clef**.

The official TestFlight app registers directly with the relay using Apple App Attest. Your server needs no Apple key or registration secret. Open the updated app once to enable encrypted previews. If you already allowed notifications, you don't need to grant permission again. Your phone shares a device-specific preview key with your own server over HTTPS. Your server encrypts the chat title and a short excerpt of the completed reply. Neither the relay nor Apple's push servers receive the text or key.

Choose **Settings → Notifications → Clef → Show Previews** in iOS to control when text is visible. If a preview is unavailable, the alert says **Reply ready**. Tap it to return to the chat. A reply that finishes before registration completes won't generate an alert.

## Push relay on Railway

The relay is optional. If you sign your own app, use a separate relay for your Apple team, bundle ID and APNs environment. Set its HTTPS address in both the app and server before building.

Create a separate Railway service with the repository root as its build context and `apps/push-relay/Dockerfile` as the Dockerfile. Enable HTTPS, and set the HTTP health check to `/health`. This checks the process, not delivery to Apple. Keep sleeping off. For redundancy, run at least two replicas. Set the restart policy to Always and allow 15 seconds for shutdown.

Set these variables on the relay only. Use the same values on all replicas.

- `APNS_ENVIRONMENT`: `sandbox` or `production`. Use a separate service for each.
- `APNS_TOPIC`: the app's bundle ID.
- `APNS_TEAM_ID` and `APNS_KEY_ID`: the 10-character Apple team and APNs key IDs.
- `APNS_PRIVATE_KEY`: the multiline contents of the APNs signing key (.p8), not an App Store Connect key.
- `RELAY_HANDLE_KEY`: generate with `openssl rand -hex 32`. Changing the handle key invalidates all handles.
- `RELAY_REGISTRATION_TOKEN` (optional): a separate 32-byte hex secret for private testing without App Attest.

The app requests a short-lived challenge from `GET /v1/challenge` and signs it with the device token. For a manual test, use the following steps instead. Keep the registration token private. Do not put it in a distributed app. Never send a Clef server token or chat content to the relay.

1. Send `POST /v1/handles` with the registration token as a bearer token and JSON `{"deviceToken":"<APNs token in hex>"}`. Save the returned `handle` as a secret. Renew it before `expiresAt` (Unix seconds, 30 days after registration).
2. Send `POST /v1/notifications` with that handle as the bearer token and JSON `{"conversationId":"123"}`. This test sends **Reply ready** without a preview. A 204 means Apple accepted the request, not that a device received it.

Use `Content-Type: application/json`. Discard a rejected or expired handle (401 or 410). Respect `Retry-After` on 429 or 503. A lost connection can leave delivery uncertain.

## Chat API

Every request requires `Authorization: Bearer <token>`.

1. `GET /v1/conversations` lists summaries with `id`, `title`, `status`, `lastMessage`, and `activity`. The original chat stays first for older clients. Sort by descending activity for recent chats.
2. `GET /v1/conversations/:id/events` streams complete conversation snapshots.
3. `POST /v1/conversations/:id/messages` can include `X-Clef-Installation` with a device installation UUID. It accepts `{"text":"Hello","utcOffsetMinutes":-300}` and requires an `Idempotency-Key` header. The server adds the date and time above the text for the model only. The optional offset defaults to UTC.
4. `POST /v1/conversations/:id/stop` stops the active response.
5. `GET /v1/conversations/:id` returns the current snapshot. Add `?nerd=1` to this URL or the events URL to include `thinking`, `toolCall`, `toolResult`, `usage`, and `cacheBreak` rows in `messages` instead of streaming fragments.
6. `POST /v1/conversations` accepts `{}` with an `Idempotency-Key` header and returns a chat summary.
7. `PATCH /v1/conversations/:id` accepts `{"title":"Trip planning"}` and returns the updated summary. Titles must fit on one line and use 1 to 80 UTF-16 code units.
8. `GET /v1/permissions` returns `{"internet":false}` or `{"internet":true}`. Send `PATCH /v1/permissions` with exactly one Boolean field, `internet`, to change the setting. The response shows the new value.
9. `PUT /v1/notifications` accepts `{"installation":"<UUID>","handle":"<encrypted handle>"}`. The optional `previewKey` is a 32-byte key in Base64. Send it only to your Clef server. Set `handle` to `null` to stop notifications for that installation.
10. `GET /v1/custom-instructions` returns `{"text":""}` if no instructions exist. Send `PUT /v1/custom-instructions` with only `{"text":"Use short paragraphs."}` to replace them or `{"text":""}` to clear them. The response contains the saved text.
