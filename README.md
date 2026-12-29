# Homeward

Homeward runs personal agents on your own computer. Message them from your Mac, iPhone, and iPad. It can run a model on your Mac, and it works with ChatGPT, [Ollama](https://ollama.com) and [Tailscale](https://tailscale.com). See [the website](https://homeward.dhariri.com/) for pictures.

> [!NOTE]
> Homeward is an early beta. APIs, storage formats, and setup may change without notice.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system design.

## Run on a Mac without setup

The Mac app includes the server. [Download it](https://github.com/davidhariri/homeward/releases), move it to Applications, open it, choose **On this Mac**, then download the model that Homeward recommends for your Mac or sign in with ChatGPT. You need a Mac with Apple silicon and macOS 26 or later. Homeward tells you when there is a new version. To check now, choose **Homeward → Check for Updates…**.

> [!WARNING]
> Your own agents can use your files and run commands as you. They can't read your saved passwords and keys, open other apps, or see each other's files. Agents of people you invite, and shared agents, can't use your files at all.

If your Mac has enough memory, Homeward recommends a model that runs on it. The model is private and free, and no other app is needed. If your Mac has too little memory, Homeward recommends ChatGPT. An Ollama model works too. To download or remove a model later, open **Settings → Providers**. Update Homeward on all your devices first, because older versions cannot open **Agent Settings** when one of these models is listed.

Your agents keep working after you quit Homeward, while the Mac is awake. To stop them, right-click Homeward in the Dock and choose **Quit and Stop Agents**.

Everything is in `~/.config/homeward/`. To run the same server without the app, open **Settings → Server** and copy the server keys, then choose **Quit and Stop Agents**. Start the server with those keys as [shown below](#run-locally). It works the same on a Linux computer if you copy the folder there.

If something goes wrong, choose **Help → Save Logs**. The file has no messages or keys.

## Run locally

Install [Bun](https://bun.com/docs/installation) 1.5.0. Run these commands from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
HOMEWARD_TOKEN=replace-with-a-private-token-of-at-least-32-characters \
OPENAI_API_KEY=replace-with-an-openai-api-key \
bun start
```

The server listens on `127.0.0.1:8787` by default. On Linux and macOS, it keeps `config.env`, `conversations.sqlite`, `notifications.sqlite`, and `pictures.sqlite` together in `~/.config/homeward/`. If `XDG_CONFIG_HOME` is an absolute path, Homeward uses `$XDG_CONFIG_HOME/homeward/` instead. Set `HOMEWARD_HOME` to override the entire directory. Docker uses `/data`.

On first start, Homeward creates `config.env` with default settings. Edit `HOMEWARD_HOST`, `HOMEWARD_PORT`, `HOMEWARD_MODEL`, or `HOMEWARD_MODELS` in this file and restart the server. Environment variables take priority. Supply `HOMEWARD_TOKEN`, `OPENAI_API_KEY`, and `HOMEWARD_PROVIDER_KEY` only through the process environment.

Homeward was called Clef before. If your agents are in `~/.config/clef/` or `~/.clef/`, Homeward keeps using that directory. To use the new location, move the old directory there while Homeward is stopped. Do not overwrite an existing directory. Settings that start with `CLEF_` still work.

To use Ollama instead of OpenAI, set `HOMEWARD_MODEL=ollama/<model>` in `config.env`. Replace `<model>` with an installed model from `ollama list` that supports tools. Restart Homeward. Omit `OPENAI_API_KEY`. Homeward connects to Ollama on port `11434` and does not fall back to OpenAI.

Homeward reads the model's active context limit from Ollama before preparing a reply. If the model is unloaded, Homeward loads it first. Ollama must report `context_length` in `/api/ps`; an unknown limit produces a retryable chat error instead of a guessed limit. A limit below 16,384 tokens also produces an error, because the instructions and tools for agents do not fit. Ollama starts with 4k on computers with less than 24 GB of graphics memory, so set **Context length** to 32k or more in its settings. Cloud models use their provider catalog limits.

To offer additional models, set `HOMEWARD_MODELS` to a comma-separated list in the same format as `HOMEWARD_MODEL`. For example, with `HOMEWARD_MODEL=ollama/llama3.2`, add `HOMEWARD_MODELS=ollama/gemma3` to offer a second installed model. Restart the server after changing the list. The default applies to new agents. Existing agents keep their selection. If you remove a model, select another one for each affected agent before sending more messages. For API billing, specify the OpenAI model ID without a prefix and supply `OPENAI_API_KEY` in the server environment. For a ChatGPT plan, use [Sign in with ChatGPT](#sign-in-with-chatgpt) instead.

Use `bun run dev` to restart the server when source files change.

To copy the server to a computer without this repository, run `bun run pack <folder>`. Copy that folder and start `bun <folder>/main.js`. The packed server runs on macOS and Linux.

## Run with Docker

```sh
docker build -t homeward .
docker run --rm \
  -p 127.0.0.1:8787:8787 \
  -v homeward-data:/data \
  -e HOMEWARD_TOKEN \
  -e OPENAI_API_KEY \
  homeward
```

For Ollama, replace `-e OPENAI_API_KEY` with `-e HOMEWARD_MODEL=ollama/llama3.2` and use your installed model name. The container must be able to reach Ollama at `host.docker.internal:11434`.

The image gives your agents `git`, `gh`, `curl`, Python with `pip`, `jq`, `rg`, `pdftotext`, `file`, `zip`, and `unzip`. Packages that they install with `pip` or `bun` go in the data volume, so they survive updates. To add system tools, build your own image from this one.

## Compare local models

These evals run the same agent tasks on any Ollama model. They cover saved notes, routines, totals from a CSV file, a script fix, a misnamed file, a missing file, and a web lookup. You need Docker, and a model that Ollama already has:

```sh
bun run eval gemma4:12b-it-qat --context 32768
```

Each task runs three times in a temporary container that can't see your files. The results appear next to earlier scores. Add `--record` to save them in `tests/apps/server/evals/scores.json`. `--context` tests a temporary copy of the model with that context length. Use `--tasks notes,web` or `--rounds 1` for a shorter run.

Loading a model can push out the one your agents use. To avoid that, start a second Ollama on another port and add `--ollama-port`. The web task needs Internet access and sends its searches to the search service.

To test a model with the engine in the Mac app, give the engine and a folder with the model files:

```sh
bun run eval gemma-4-12b --folder <model folder> \
  --engine "/Applications/Homeward.app/Contents/Helpers/Homeward Engine.app/Contents/MacOS/Homeward Engine"
```

The engine prints how much memory each reply used.

## Connect an iPhone, iPad, or Mac

Install the iPhone and iPad beta from [TestFlight](https://testflight.apple.com/join/zVyJ1vk5). To make your own version, build Homeward from `apps/apple/Homeward.xcodeproj` in Xcode. For a custom build, select the same signing team for all targets. Choose a unique bundle ID for Homeward. Append `.previews` to that ID for the Previews extension and `.share` for the Share extension. Homeward uses the Communication Notifications capability, which Xcode adds to your app ID when it manages signing. To send notifications from a custom build, [configure your own relay](#push-relay-on-railway). Run Homeward on iOS 18, iPadOS 18, or macOS 26 or later. In Xcode, choose **My Mac** as the destination to build the Mac app. Run `bun install` first, because the build includes the server. Use Xcode 27.1 or later for fold-aware layout on iPhone Duo.

Use a trusted HTTPS address that your device can reach. For example, with both devices on the same Tailscale network, run `tailscale serve --bg --https=8443 http://127.0.0.1:8787` on the server. Enter the resulting HTTPS address and the server's `HOMEWARD_TOKEN` in Homeward.

If the server runs in the Mac app, use this shorter way. Install [Tailscale](https://tailscale.com/download) on both devices and sign in to the same account. On the Mac, choose **File → Connect iPhone or iPad…**. On the iPhone or iPad, tap **Scan QR Code**. Your agents answer while the Mac is awake. To undo this, choose the same command and click **Stop Sharing**.

For a server without the app, generate a QR code offline with this JSON format. Tap **Scan QR Code**, check the address, then tap **Connect**. Anyone who can read the code has the token. Never use an online QR generator or share the code.

```json
{ "server": "https://homeward.example.com", "token": "replace-with-your-private-access-token" }
```

Homeward saves the server address and token in Keychain. With iCloud Keychain on, a new install can use the last working connection from another device on the same Apple Account. Open the updated app on the connected device first. Changing the connection on one device does not switch your other devices. Each device still needs network access to the server.

A new server starts with **Chief**. Each agent has one ongoing conversation and its own instructions. Choose an agent in the sidebar. On a narrow screen, tap Back to see the list. Tap **New Agent** and enter a name. Messages never change the name.

To keep an agent at the top of the sidebar, right-click it and choose **Pin**. On iPhone and iPad, swipe right or touch and hold. Pinned agents stay in place while the others move with new messages. On a Mac, drag them to change their order. The server saves the pins, so they are the same on all your devices.

When you first open an empty conversation, Homeward asks the model for a short greeting. This counts as a model call. You can send a message without waiting.

Messages appear as soon as you send them. You can send more while the agent works. After a round of tools, the agent reads all your updates in order before its next model call. If it finishes an answer without tools, it reads the updates for the next reply. If a send is not confirmed, tap the red alert beside the message to retry or discard it.

**Delivered** means your server saved the message. **Seen** means Homeward included it in a model request. It does not mean the model finished processing it.

Swipe right on a message to reply. Tap a quote to go back to the original. Press and hold a message to react or copy text. Swipe across the emoji for more. Tap a reaction to remove it, or hold it to change it. The agent sees your reaction and can act on it, so 👍 counts as a yes, also for a purchase or a change to routines or connections. Tap a photo to open it full screen. Pinch or double-tap to zoom. Swipe down to return to the message.

While working, an agent can send updates, links or a private form, or ask a question with choices. The typing dots stay below the latest update. You can answer while the agent works on other steps. Only the final reply triggers a push notification. When a routine replies, all your devices with notifications on get the alert.

Agents can show a picture or a moving GIF from the web when Internet access is on. The server downloads it once and keeps it with the chat. Tap it to open it full screen, share the original, or visit the site it came from. Touch and hold any picture, or right-click it on a Mac, to copy, save, or share it.

Products, places and articles can appear as a row of cards. Each card shows the picture that its page provides. Tap the picture to open it full screen, or the text to visit the page.

Links in an answer are underlined. To see them all, tap the row of site icons at the bottom of the message. On iPhone and iPad, a tapped link opens in a browser window inside Homeward. Touch and hold a link or a card to open it in your browser or share it. On a Mac, links open in your browser.

Some messages include choices or link cards. Tap a choice to send it. To answer in your own words, type instead. The menu turns off while you type and closes when a newer message arrives. Swipe across the cards to compare sources.

Your agents can message each other. The agent you are talking to decides whom to ask and writes its own message. A line such as “Messaged Scout” appears in your chat, and you can keep chatting while it waits. The other agent answers as itself, with its own memory, instructions, and tools. The answer comes back by itself, and your agent tells you what matters. Tap the line to open the other chat and read the whole exchange. Agents can go back and forth about ten times. Then they must check with you.

To point out an agent, type `@` anywhere in your message and select it. If two agents have the same name, the list also shows their numbers. In Chief’s chat, “Check with Research on this” still goes to Chief. Chief decides whether to message Research. Agents can share details from their chats with each other. If one of them uses OpenAI, those details go to OpenAI.

Your agent can hand longer work to background helpers, up to four at a time. Keep chatting while they work. If your agent is working when a result is ready, it reads the result between steps. Otherwise, it sends you a message. Ask your agent to check on, redirect, or stop a helper. Helpers use the same model, files, commands, and Internet access setting as your agent. They get only the messages your agent writes, not the chat. They can change files while you talk about something else. They can talk only to your agent. If a helper needs help, your agent answers it or asks you. Helpers cannot message you, change routines, or ask for secrets. They can use a saved secret if your agent gives them its variable. Each message to a helper can run for up to one hour. Helpers, messages between agents, and interactive replies can use extra model calls.

While helpers work, the chat title shows how many are working. Tap the stop button and choose **Stop All Work** to stop the reply, helpers, and queued messages in that chat. This does not pause routines or undo file changes.

Tap **+** to take a photo, select photos, or choose files. You can also paste copied pictures into the message. You can send up to four items, with or without a caption. The app resizes photos and removes location metadata. Use a model with vision for photos. The app sends text files and selectable text from PDFs, not the original PDF or its images. The combined text limit is 32 KiB.

On iPhone and iPad, you can also send a link, text, photos or files from another app. Tap **Share** there, choose **Homeward**, pick an agent and tap **Send**. Agents that you messaged recently can appear in the top row of the share sheet. iOS decides which ones to show. If Homeward is missing, swipe to the end of the row of apps and tap **More**. After an update, open Homeward once before you share.

Swipe left on an agent to **Rename** or **Delete** it. Wait for any reply to finish before deleting. Deletion removes the agent from Homeward on all devices and erases its chat, routines, instructions, and files from the server. This cannot be undone. The server erases its last internal notes on the agent the next time that it starts. Agents that you deleted with an older version keep their history and files on the server. Copies in your own backups also stay. If you delete the last agent, Homeward creates a new Chief with an empty history and blank instructions.

Open **Settings** with the gear on the agent list. On a phone, go back from a conversation to see the list. On a Mac, press Command-Comma.

Tap the agent’s name or avatar above the conversation to open **Agent Settings**. On a Mac, click the info button or press Command-I. Choose a model, adjust **Thinking** if the model supports it, or edit the instructions. Changes save right away. Click or tap the agent’s picture there to pick a shape and a color. The color is also used for your outgoing bubbles. Agent settings are saved on the server and apply across devices.

Thinking can take longer and use more tokens. Homeward shows the choices available for the selected model. It starts with **Off** where possible, or **Model Default** if the model requires reasoning. When switching models, choose a level for the new model or leave it at the starting value.

Changing models keeps the conversation. The next request sends the conversation context, including any attachments in it, and instructions to the selected provider. Wait until the agent finishes replying before changing models.

Nerd Mode syncs through iCloud on the same Apple Account. You can also use it without iCloud.

**Nerd Mode** in Settings (under **General** on a Mac) is off by default. Turn it on to inspect tool calls, results, and any thinking blocks the model shares. Compact activity rows group consecutive steps and count commands and tool calls. Tap a row to see every step with its input and result. Long text is folded, and each block has its own copy button. This also works for saved chats and does not turn on model thinking or Internet access.

Each model call records total input tokens, output tokens, and the percentage of input read from cache. Stats rows show output speed and turn duration when available, then the cache percentage. Tap a row for the token counts. The details of an activity group add up its calls and also list the stats of each one. A separate **Cache break** row means the model reused fewer tokens than on its previous measured call in that chat. A longer prompt can lower the percentage without breaking the cache. A rate of 0% means the provider reported no reused tokens. Matching history alone does not guarantee a cache hit.

Nerd Mode also shows when history is being compacted in the background, when a reply must wait for compaction, and when the summary is applied. Pi starts background compaction before the context fills and applies the summary between requests. Compaction can still reduce cache reuse. Ollama may queue the summary and reply if it cannot run both at once.

**tok/s** estimates how many output tokens the server receives per second during each model call. It excludes the wait for the first token and time spent running tools. Older replies and calls without reliable timing omit this number.

The final usage row also shows the time from the start of a turn on the server to the end of the reply, including any tool calls. Homeward omits this time if it has no completion timestamp.

On a hardware keyboard, press Return to send or Shift-Return for a new line. Command-Return also sends. On the iPad onscreen keyboard, tap **Send**.

In **Settings → Server**, check the connection status or choose **Change Server or Token**. Homeward checks new details before replacing the saved connection. **Disconnect** pauses this device only. The address and token stay in Keychain so you can **Reconnect** without entering them again.

### Invite other people

Family or friends can use the agents on your Mac with their own iPhone, iPad, or Mac.

1. On the Mac, choose **File → Connect iPhone or iPad…** once, so other devices can reach the server. Each person also needs access to your Tailscale network, for example through a [shared machine](https://tailscale.com/kb/1084/sharing).
2. In **Settings → People**, choose **Add Person** and enter a name.
3. Let them scan the code in Homeward, or send them the link. It works once, for seven days.

Each person gets their own private agents. Nobody else can open them, not even you. To share an agent, open its settings and turn on **Shared**. It moves to **Shared** in everyone’s list and becomes a group chat. The agent reads along and answers when someone mentions it or replies to it. It uses its own connections and secrets, so everyone in the chat can benefit from them. Only the person who made it can change it.

Everyone uses the providers that you connected. If you remove a person, their private agents are deleted and their shared agents become yours.

This needs the server in the Mac app. A server on Linux is for one person.

### Sign in with ChatGPT

Use an eligible ChatGPT plan instead of an OpenAI API key. Only the owner of the server can connect or disconnect the account. OpenAI doesn't let you share an account with other people, so use an API key or a model on the Mac if you invite someone.

1. On the server, generate a separate random 32-byte key once, for example with `openssl rand -hex 32`. Keep it in a secret manager, separate from your data and backups. Do not reuse your server token.
2. Start Homeward with that same key in `HOMEWARD_PROVIDER_KEY` on every restart. For Docker, pass `-e HOMEWARD_PROVIDER_KEY`. Omit `OPENAI_API_KEY`: if set, it manages OpenAI instead and disables app sign-in. You can keep Ollama as the default.
3. In **Settings → Providers**, choose **Sign In** next to ChatGPT and authorize Homeward in the browser. The server saves the connection encrypted in `providers.sqlite`. If your server does not have an encryption key, sign-in is unavailable.
4. In **Agent Settings**, select an OpenAI model. Signing in does not change any agent’s selection. Homeward offers the models listed for your plan that Pi supports. Existing agents with an unavailable model need a new selection.

Homeward checks for new models when you open **Agent Settings** if the list is at least five minutes old or the server has restarted. If OpenAI is unreachable, Homeward keeps the last list. You do not need to sign in again after a server update.

Disconnecting OpenAI removes the saved session for the whole server. It does not switch agents to another provider. If Homeward cannot confirm revocation, remove access in ChatGPT settings too.

### Use a Claude or Gemini API key

Anthropic and Google do not let Homeward use your Claude or Google AI plan. You can use an API key from either one. The server needs `HOMEWARD_PROVIDER_KEY`, as in [Sign in with ChatGPT](#sign-in-with-chatgpt). Homeward for Mac sets it for you.

1. In **Settings → Providers**, choose **Add Key** next to Claude or Gemini, then **Get a key**.
2. Paste the key and connect. The server checks the key with the provider and saves it encrypted in `provider-keys.sqlite`.
3. In **Agent Settings**, select one of the provider’s models. Connecting does not change any agent’s selection.

The provider bills the key for what your agents use. Claude Max, Ultra, and Team plans include [monthly API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) that you can claim. Without billing on a Gemini key, Google can use your chats to [improve its products](https://ai.google.dev/gemini-api/terms#unpaid-services).

Every device with access to this server can use, replace, or remove the keys. Removing a key does not switch agents to another provider. To revoke it, delete it on the provider’s website too. Update Homeward on all your devices before you connect a key, because older versions cannot open **Agent Settings** when Claude or Gemini models are listed.

### Optional image generation

With an OpenAI API key and an OpenAI chat model configured, add `gpt-image-2.6-flare` to `HOMEWARD_MODELS` and restart. Select that chat model, open **Agent Settings → Generate Image**, and confirm the charge. Only the image prompt goes to the image service. Save or share the result before closing it. It is not saved in chat. Cancelling may not prevent a charge. This feature is not part of Sign in with ChatGPT.

### Secrets

Set `HOMEWARD_PROVIDER_KEY` as described above. Each agent has its own secrets. In **Agent Settings → Secrets**, enter a collection name, secret name, and value. An agent can offer a private form when a task calls for a secret, or you can ask for one. Tap **Add** on the card under its message and enter the value in the private form, never in chat. This form cannot replace an existing value. The requesting agent can check whether you saved that entry through its form. Connected devices can list names, replace values, and delete entries, but cannot see values. Keep the originals in a password manager.

An agent can use its saved secrets in its commands and check scripts. The variable is the collection and the name in capitals: `GitHub` and `Token` become `$GITHUB_TOKEN`. A command gets only the secrets it names, and Homeward replaces their values with `[secret]` in its output. This prevents accidents, not misuse: a command can still save, change, or send a value it receives. Save only keys that you trust the agent with, and prefer keys with limited access. If two secrets have the same variable, neither is available until you delete one. You can save it again under another name.

### Apple data

An agent can read your location, calendar, reminders, and Health data. In **Agent Settings → Apple data**, turn on what this device shares with that agent. Health needs an iPhone or iPad. Homeward has to be open on the device when the agent asks, so routines usually can't use it. Answers stay in the chat and go to the agent's model provider.

### Connections

Ask an agent to connect a service, such as “Connect Linear”. It finds the address, connects, and uses the service at once. An agent can also suggest a service. Nothing connects until you tap the button on its card. If the service needs an account, sign in on the service’s own page. Your agents never see your password.

Each agent has its own connections. **Agent Settings → Connections** lists them. Two agents can use the same service with different accounts. You can add, rename, sign out of, or remove a connection there, or ask an agent to do it. An agent can also do it when you react to its offer, during a routine, or when another agent asks. Only you can sign in to a service.

Connections need Internet access. Signing in needs `HOMEWARD_PROVIDER_KEY`, as described above. For a service that uses a key, save the key in **Agent Settings → Secrets** first. Homeward works with remote MCP servers. It does not start MCP servers that run as local programs.

Agents are told to buy something only with your clear yes: you asked for that purchase, or you agreed by message or reaction after seeing the item and the total. Homeward does not block payments itself, so connect only services that you trust.

Agents shared their connections, secrets, Internet access, and home directory in older versions. When you update, each agent keeps a copy of what it could use. Open **Agent Settings** to remove what an agent does not need. Changes to one agent no longer change the others, so replace a changed key in each agent that uses it. Update Homeward on all your devices, because older versions cannot show or change these settings.

### Instructions

Tap the agent’s name, open **Instructions**, enter guidance, then tap **Save**. To remove it, delete the text and tap **Save**. Changes apply to this agent’s next model request, not one already in progress.

Homeward creates an empty `agents/<id>/AGENTS.md` for each agent. Renaming the agent does not move this file. Homeward saves the text there, under the server’s config directory (normally `~/.config/homeward/` or `/data` in Docker), not in iCloud. It reads the file again for each request, so edits on the server do not require a restart. Use up to 8,192 bytes of UTF-8 text. If an agent writes more, it gets only the start and is told to shorten the file. The selected model receives these instructions. Do not include secrets. The agent can also change this file itself.

You can also ask in your own words, such as “keep answers short from now on” or “forget that”. The agent edits this file itself and does not ask first. It also saves things worth remembering, such as your tastes, so open **Agent Settings → Instructions** to see or change what it keeps. Only you can change its color, model, or thinking level, in Agent Settings.

### Routines

Ask for what you want, such as “Give me a morning brief every day at 7:30.” The agent sets it up and turns it on. You can also ask it to list, change, pause, resume, test or delete routines. Tap **View** on the card under the reply to see the schedule and recent runs. In chat, each run shows a small label with the routine’s name.

You can also use **Agent Settings → Routines → New Routine**. Routines you add there start paused. Daily routines follow the clock in the saved time zone, even if you travel. Interval routines first run one interval after you enable them. Runs use the agent’s current model and tools and may incur charges. If the agent is busy, the run waits its turn. After downtime, only one missed run starts per routine.

You or the agent can add a check script that runs before each run. It can keep a routine quiet and hand data to the agent. Exit 0 to run the job, or 1 to skip it without using the model. The agent sees anything the script prints. For example, `test -s update.txt && cat update.txt` runs the job only when that file has content, and passes the content along. Other errors, a ten-second timeout, or more than 16 KiB of output count as a failed run. Scripts run without asking you first. A script has the same access as the local tools below. Never write a secret value in it. Name a saved secret’s variable instead.

### Local tools

Every agent can read, write, and edit files and run Bash commands. Its starting directory is `agents/<id>/workspace` under the Homeward config directory. Each agent has a separate workspace, and renaming it does not move the directory.

With the Mac app, each agent runs behind a wall. Your private agents can use your files and programs, but not your Keychain, `~/.ssh` and similar key folders, login items, other apps, or the files of another agent. Agents of other people, and shared agents, can use only their own folder and the tools installed on the Mac. On Linux there is no wall, and on a Mac without the app it is off unless you set `HOMEWARD_SEPARATE_AGENTS=1`. Agents can then reach every file that the server user can. Treat the Homeward client token like remote access to that user account.

Shell commands do not inherit the server environment, so Homeward does not pass its token or model provider keys to them. Homeward also gives each agent its own home directory and `PI_CODING_AGENT_DIR` under `agents/<id>`. If one agent signs in to a command-line tool, the others are not signed in. An installed Pi CLI therefore uses Homeward’s Pi and MCP configuration instead of the server user’s existing Pi configuration.

### Optional Internet access

Turn on **Agent Settings → Internet access** to let an agent search the web, read public HTTPS pages, and use its connections. It does not stop shell commands from using the network. This switch applies to that agent on all your devices. It is off by default. A new agent starts with it on if another agent has it on.

Homeward uses Pi Web Access to send searches to [Exa](https://exa.ai/docs/reference/exa-mcp). No search API key or account is needed, even with a local model. Searches without an account have a rate limit. To search with your own Exa account, sign in under **Settings → Providers → Web search**. One sign-in covers every agent and device on this server, and Exa counts the searches against that account. When Exa refuses a search, an agent can also offer the sign-in in your chat. If Exa is unavailable, Homeward does not send the query to another provider.

Your server downloads public HTTPS pages directly and extracts the article locally. It does not send page URLs to a separate reading service. Sites see your server's public IP address. Search terms and URLs can reveal details from the conversation, so keep Internet access off for sensitive work.

The reader handles HTML, plain text, Markdown, and JSON. It does not run page scripts or use browser cookies. Pages that require JavaScript or a login may not be readable.

## Reply notifications

**Only the device that sent the message or set up the routine gets the alert.** If you ask a question on your iPhone, your iPad stays quiet, even if both use the same server and Apple Account. You can still read the reply on either device. If you're already looking at that chat in Homeward, the app skips the banner.

A Mac works differently. Homeward cannot get push notifications there, so it shows its own alert for each new reply while the app is open.

The official app needs no Apple credentials on your server. iOS asks for permission after your first successful send on each device. You can decline and keep chatting. If you already allowed notifications, update your server and open the updated app once on each device. Homeward sets up previews without another prompt.

- **Check or change permission:** While connected, open Homeward's **Settings**. Next to **Reply notifications**, choose **Turn On** or **Open Settings**.
- **Control lock screen text:** In iOS, go to **Settings → Notifications → Homeward → Show Previews**. Choose **When Unlocked** to hide the text until you unlock the device.
- **Open the chat:** Tap the alert. Homeward needs a connection to your server to load the full chat, but not to display the preview.

Each alert shows the agent's picture from the agent list. Your server encrypts the agent name, its look, and a short excerpt for the sending device. The device decrypts them locally. Neither the push relay nor Apple's push servers get the readable text or preview key. See [how Homeward routes and encrypts notifications](ARCHITECTURE.md#push).

The app icon and the Mac Dock show how many agent messages you haven't read, and the agent list shows the count for each agent. Opening a chat clears its count on every device. A closed iPhone or iPad app updates its icon with the next alert or when you open it. To hide the count, turn off **Badges** for Homeward in the system's notification settings.

If alerts still show an old icon after an update, restart the device. iOS can keep the previous icon for notifications.

**Reply ready** means the alert arrived without a usable preview. If the reply finishes before the device registers, there is no alert for that reply. If Settings shows **Setup incomplete**, reopen Homeward while connected to retry.

## Push relay on Railway

Skip this section if you use the official app. For a custom build, use a separate relay for your Apple team, app bundle ID, and Apple Push Notification service (APNs) environment. Set its HTTPS address in `apps/apple/Homeward/PushRelay.swift` and `apps/server/src/notifications/index.ts` before building. Update the relay before the server when adding encrypted previews.

Create a separate Railway service with the repository root as its build context and `apps/push-relay/Dockerfile` as the Dockerfile. Enable HTTPS, and set the HTTP health check to `/health`. This checks the process, not delivery to Apple. Keep sleeping off. For redundancy, run at least two replicas. Set the restart policy to Always and allow 15 seconds for shutdown.

Set these variables on the relay only. Use the same values on all replicas.

- `APNS_ENVIRONMENT`: `sandbox` or `production`. Use a separate service for each.
- `APNS_TOPIC`: the app's bundle ID.
- `APNS_TEAM_ID` and `APNS_KEY_ID`: the 10-character Apple team and APNs key IDs.
- `APNS_PRIVATE_KEY`: the multiline contents of the APNs signing key (.p8), not an App Store Connect key.
- `RELAY_HANDLE_KEY`: generate with `openssl rand -hex 32`. Changing the handle key invalidates all handles.
- `RELAY_REGISTRATION_TOKEN` (optional): a separate 32-byte hex secret for private testing without App Attest.

The app requests a short-lived challenge from `GET /v1/challenge` and signs it with the device token. For a manual test, use the following steps instead. Keep the registration token private. Do not put it in a distributed app. Never send a Homeward server token or chat content to the relay.

1. Send `POST /v1/handles` with the registration token as a bearer token and JSON `{"deviceToken":"<APNs token in hex>"}`. Save the returned `handle` as a secret. Renew it before `expiresAt` (Unix seconds, 30 days after registration).
2. Send `POST /v1/notifications` with that handle as the bearer token and JSON `{"conversationId":"123"}`. This test sends **Reply ready** without a preview. For an encrypted alert, include the optional Base64 `preview` field described in [Push](ARCHITECTURE.md#push). Never send `previewKey` to the relay. A 204 means Apple accepted the request, not that a device received it.

Use `Content-Type: application/json`. Discard a rejected or expired handle (401 or 410). Respect `Retry-After` on 429 or 503. A lost connection can leave delivery uncertain.

## Agent conversations API

Every request requires `Authorization: Bearer <token>`. Check the server with `GET /v1/status`. It returns `{"status":"ok","version":1}`.

1. `GET /v1/conversations` lists summaries with `id`, `title`, `tint`, `shape`, `status`, `lastMessage`, `activity`, and `pinned` (the zero-based position among pinned agents, or `null`). Each ID identifies one agent and its conversation. Sort by descending activity for recent conversations. `PUT /v1/conversations/pinned` accepts `{"ids":["3","1"]}`, replaces the pinned agents in that order, and returns 204. It ignores IDs of deleted agents.
2. `GET /v1/conversations/:id/events` streams complete conversation snapshots.
3. `POST /v1/conversations/:id/messages` can include `X-Homeward-Installation` with the installation UUID from the notification subscription. Without it, the server sends no alert for this message. It accepts `{"text":"Hello","utcOffsetMinutes":-300,"timeZone":"America/New_York"}` and requires an `Idempotency-Key` header. The server adds the date and time above the text for the model only. The optional offset defaults to UTC. The optional zone is used for daily routines and never reaches the model. With a UUID key, the matching user row includes that key as `requestId` when the message enters the conversation.
4. `POST /v1/conversations/:id/stop` stops the active response and background helpers and cancels queued input.
5. `GET /v1/conversations/:id` returns the current snapshot. `status` describes the foreground reply. Snapshots include `helpers: { remaining, total }` while helpers work, even if `status` is `idle`. Add `?nerd=1` to this URL or the events URL to include `thinking`, `toolCall`, `toolResult`, `usage`, `compaction`, and `cacheBreak` rows in `messages` instead of streaming fragments. A `compaction` row has state `streaming` while work is active and `complete` when the summary is applied.
6. `POST /v1/conversations` accepts `{"title":"Research"}` with an `Idempotency-Key` header. It creates a named agent and returns its summary.
7. `PATCH /v1/conversations/:id` accepts `{"title":"Trip planning"}` and returns the updated summary. For both creation and rename, the name must fit on one line and use 1 to 80 UTF-16 code units.
8. `DELETE /v1/conversations/:id` returns the updated list, 404 for a missing chat, or 409 for a pending or active reply.
9. `GET /v1/permissions` returns `{"internet":false}` or `{"internet":true}`. Send `PATCH /v1/permissions` with exactly one Boolean field, `internet`, to change the setting. The response shows the new value.
10. `PUT /v1/notifications` accepts `{"installation":"<UUID>","handle":"<encrypted handle>"}`. The optional `previewKey` is a 32-byte key in Base64. Send it only to your Homeward server. Set `handle` to `null` to stop notifications for that installation.
11. `GET /v1/conversations/:id/custom-instructions` returns `{"text":""}` if no instructions exist. Send `PUT /v1/conversations/:id/custom-instructions` with only `{"text":"Use short paragraphs."}` to replace them or `{"text":""}` to clear them. The response contains the saved text.
12. `POST /v1/conversations/:id/greeting` accepts `{"utcOffsetMinutes":-300}`. It returns 204 for a submitted greeting or a chat that already has entries.
13. `GET /v1/conversations/:id/settings` returns `provider`, `model`, `thinkingLevel`, the available `models`, `tint` (a 24-bit RGB integer or `null` for the default), and `shape` (`home`, `cloud`, `suitcase`, or `mug`). Each model entry has a provider and model ID, plus `displayName` and `thinkingLevels` when available. `supportsTools: false` marks an incompatible model. Use `PATCH` to change the tint, the shape, the provider and model together, or the thinking level. Use an offered level or `"off"` to reset. For on/off Ollama models, Pi’s `"medium"` means on. A model switch resets the level unless the request specifies one. Model and thinking changes return 409 while busy.
14. For inline mentions, include `mentions` in the ordinary message. Each entry has `id` (string), `name` and `offset` (UTF-16 position of `@` in the original text). Select up to four distinct agents. A mention points out an agent and does not send it anything. In a snapshot, `toAgent` marks a message that the agent sent to another agent, and `fromAgent` is a message that it received. Both have `agent` with an `id` and `name`, and so does the answer. `waiting` lists the agents that have not answered yet.
15. `GET /v1/conversations/:id/routines` lists routines. Use `POST` with a UUID `Idempotency-Key`, `prompt`, `intervalMinutes` (15–10,080), and optional `name` and `script`. For a daily clock time, use `intervalMinutes: 1440`, `dailyTime` (`HH:mm`) and `timeZone` (IANA name). Use `PATCH` on `…/routines/:uuid` with `enabled`. Use `POST` on `…/routines/:uuid/test` to run it once now. For a daily draft without a zone, supply `timeZone` on first enable. Use `DELETE` to remove it.
16. `GET /v1/secrets` returns metadata. `POST` accepts `collection`, `name`, and `value`. Only for a private form, include `requestedBy` (the requesting agent ID) to share save status. Use `PUT /v1/secrets/:uuid` with only `value` to replace it. Use the new ID for further changes. Use `DELETE` to remove it.
17. When settings include `imageModel`, `POST /v1/conversations/:id/images` accepts a UUID `Idempotency-Key`, `prompt`, `model` equal to that ID, and `confirmCost: true`. The response is one JPEG.
18. When a link card in `rich.links` includes `picture`, get its bytes from `GET /v1/conversations/:id/messages/:entryId/pictures/:index`, with the zero-based link index. The object has the same fields as a message `picture`.
19. When a message includes `picture`, get its bytes from `GET /v1/conversations/:id/messages/:entryId/picture`. The `picture` object has the media `type`, `width`, `height`, and `source` address. This works when Internet access is off. For a site that the message links to, get its icon from `GET /v1/conversations/:id/messages/:entryId/icons/:host`. The response is PNG or ICO. This needs Internet access.
20. In a snapshot, a `setting` row shows a change that the agent made to a connection. `setting` is `connect`, `disconnect`, or `rename`, and `text` is the connection name.
21. `GET /v1/connections` lists connections without credentials. `POST` accepts `name` and `url`. To let an agent carry on after a tap on its card, include `agent` (its ID). Use `PATCH /v1/connections/:uuid` with `name` or `url`, and `DELETE` to remove it. To sign in, send `POST` to `…/:uuid/sign-in`, open `signInUrl` in a browser session that catches the `homeward` scheme, and send the result as `callback` with `PUT`. Use `DELETE` on the same path to sign out. `GET …/:uuid/icon` returns the site icon.
22. `GET /v1/local-models` returns `available`, the `memory` of the Mac in bytes, and `models`. Each model has `id`, `name`, `size` and `minimumMemory` in bytes, `fits`, `recommended`, and `state` (`available`, `installing`, `installed`, or `failed`). An `installing` model has `downloaded` bytes, and a `failed` one has a `message`. Use `PUT /v1/local-models/:id` to download a model and `DELETE` to cancel the download or remove the model. Only the server in the Mac app offers these models.
