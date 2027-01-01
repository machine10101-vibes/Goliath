# Goliath

AI command center.

Live site: [https://machine10101-vibes.github.io/Goliath/](https://machine10101-vibes.github.io/Goliath/)

## Accounts and sync

Sign in with email and password to open Goliath. New users choose **Create account**. When the server returns a session, the dashboard opens immediately. Account creation and the first sign-in on each device require a connection. There is no guest mode.

After one successful online sign-in with device storage enabled, use the same email and password offline. The installed apps use their local interface. On the website, allow the first online visit to finish caching the application. Green means Goliath can reach the account service, pink means offline, and amber means limited connectivity. Tap the light on a phone for its label.

Offline sign-in verifies a device-bound password proof and opens local projects, saved settings and local models. It cannot obtain a server session. Sign out and back in online to sync after an offline sign-in. Password changes and remote revocations cannot take effect on an offline device until it reconnects. Use **Account → Forget offline login** before leaving a shared device. This removes offline sign-in and the encrypted connection cache. Local projects and preferences remain in browser storage.

Goliath syncs saved prompts, agent definitions and selection, voice and spoken reply preferences, and the preferred cloud model. Keep secrets out of prompts and agent instructions. Grant tools separately on each device. Imported or changed agents start with tools and automatic execution disabled. Chats, projects, other provider keys, local models, MCP connections and approvals stay on the device, separated by account. Signing out returns to the sign-in screen and leaves the device cache in browser storage. Use a private browser profile on shared devices.

If connections are missing after sign-in, open **Account → Import previous device data** on the original browser or app. Copy the Claude key or GitHub accounts there. Existing keys stay unchanged and GitHub permissions require separate approval. You can also copy missing prompts and agents. The original device data stays in place.

Sign in first on the device that has your Claude and GitHub connections. Signed-in credentials migrate to an encrypted vault automatically. The cloud copy takes priority over old device copies. Changes including removals upload automatically. Other devices load the latest vault at password sign-in. Use **Account → Sync now** on an already open device to fetch changes. Revoke compromised tokens with their provider.

The client derives an AES-256-GCM key using PBKDF2-SHA-256 (600,000 iterations, account UUID with a versioned prefix as salt). Each update uses a fresh random 96-bit nonce and authenticates the account context. Only ciphertext and its nonce go into the owner-restricted connections table. Normal settings are separate and do not have this extra encryption. Supabase Auth still receives the login password over HTTPS. Use a strong unique password. Changing or resetting it can lock the existing vault. A failed unlock leaves the cloud copy intact.

Reloads use an encrypted session copy and a wrapped key in tab storage, with a non-exportable wrapping key in IndexedDB. Sign-out removes the tab copy. Only use a trusted device and origin. Code running on that origin can access an unlocked session. Pre-account credentials remain in their original local storage. Keep the tab open until Account confirms upload. If a newer revision blocks an edit, sign in again and reapply it.

Scroll below the command center to **Workspace**. Expand projects to open threads, insert a saved prompt into your draft or review recent activity. Search includes thread messages and drafts. Press Escape to clear the search and restore the groups you had open. Use **New project** or **New prompt** to create one from Workspace.

Open the model picker and select **☆ Favorite** to save the active model for this account on this device. Filter by provider or Favorites, or use **Commands** to search by model ID. Exact IDs appear first. Select **Show more** to browse longer lists.

Changes upload automatically while the app is open. **Account → Sync now** checks immediately. If another device has changes, save any drafts before loading the cloud copy. Concurrent edits require choosing one copy. While offline, pending changes stay on the device until sync resumes.

### Deployment checks

The Goliath Command project uses Supabase email and password authentication and the owner-only tables in `supabase/migrations`. Only the project URL and publishable key belong in `index.html`. For immediate email and password signup, enable email signups and disable **Confirm email** in Supabase Auth. Keep anonymous sign-ins off. Email ownership is unverified in this configuration. Never use email alone as proof of identity. For local regression tests, run `node scripts/account-smoke.cjs` with Playwright and Chromium available. The tests intercept all network requests.

## Android app

The phone app runs the command center and a local llama.cpp server. It does not read models stored inside PocketPal. In model setup, choose **Download Qwen 3.5 4B** or a GGUF already saved on the phone. The command display and the status line show download progress, then stay on Loading with the elapsed time while that file is pulled into memory. The engine listens on `127.0.0.1:8080`. Tap **Find models on this device** when the display says the model is ready.

Voice asks for the microphone the first time you tap it, and later taps listen without asking again. The installed app checks `main` and replaces its interface when that commit changes, so page and script updates do not need a new install. Android 1.4.9 and later automatically download newer APKs over Wi-Fi or mobile data, excluding roaming. Starting with Android 1.4.11, checks begin after sign-in or session restoration opens the dashboard. They repeat every 30 minutes while open and periodically in the background while the signed-in session is active. Signing out cancels the APK download and scheduled checks. Older Android versions may prompt before sign-in until upgraded. The app checks the package, version and signing certificate before offering installation. Starting with 1.4.12, Android asks you to confirm the verified update directly. If prompted, tap **Allow installs** and grant permission for Goliath once. If you cancel installation, tap **Install** on the dashboard to retry using the downloaded file. On Android 1.4.5 through 1.4.8, the refreshed dashboard requests the latest APK once through the existing Android downloader. Use Retry download if Android does not start it. Older installations may require one manual upgrade.

**Settings → Apps** has the Android download (`goliath.apk` from the `android` release) and the Windows download.

## Windows app

**Settings → Apps → Download .exe** gets `Goliath-Setup.exe` from the `windows` release. Run it; it installs for your Windows account without asking for admin rights and adds a Start menu shortcut. The app is not code-signed, so the first time Windows may say it protected your PC: choose **More info**, then **Run anyway**.

It updates the way the Android app does:

- **Interface:** the window shows the published site, saving each file as it loads. Changes merged to `main` appear the next time the app opens or you press F5. Without a connection it shows the saved copy, or the copy built into the installer.
- **The app itself:** it checks the `windows` release when it starts and every 4 hours, downloads a newer version in the background, then offers **Restart now**. Choose **Later** and it installs when you close Goliath.

Inside the app the page can reach Ollama, LM Studio, phones on your network and the cloud providers without any CORS setup. F5 reloads, F11 is full screen, F12 opens developer tools.

The Windows workflow (`.github/workflows/windows.yml`) builds the installer on every change under `desktop/` and publishes it from `main`. The version is `major.minor` from `desktop/package.json` plus the run number, so each build on `main` is newer than the last. To build it yourself on Windows: `cd desktop && npm ci && npm run dist`, which writes `desktop/dist/Goliath-Setup.exe`. `npm start` runs it without installing.

The APK is arm64 (a phone such as the Red Magic 9 Pro). After this change is on `main`, the Android workflow publishes the release. To build it yourself:

```sh
export ANDROID_HOME=/opt/android-sdk
export ANDROID_NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"
cd android && ./gradlew assembleRelease
```

The release APK is `android/app/build/outputs/apk/release/app-release.apk`.

This is a static dashboard. GitHub Pages serves it from `main` through `.github/workflows/pages.yml`.

If that URL 404s, enable Pages once: [repository Pages settings](https://github.com/machine10101-vibes/Goliath/settings/pages) → Source **GitHub Actions** → Actions → **Deploy GitHub Pages** → Run workflow. Creating the Pages site needs Administration permission, so it cannot be turned on by the deploy token.

## Using the command center

Start with **Select model** in the command box. Choose **Find models on this device** for a running local server or **Add cloud key** for a hosted model. Search by model, provider or location, then select a result. The cloud icon identifies a hosted model in the command box. Use the agent and GitHub pickers in the same row to choose who should do the work and which repository to use.

- **Commands** (Ctrl+K or ⌘K) searches actions, saved prompts, available models, agents and connected repositories. Use the arrow keys and Enter to select a result. A prompt starter fills in the box for review before sending.
- **Saved prompts** opens from the bookmark in the command box. Save a draft or write a reusable prompt, then insert it ahead of your draft for review. Insertion never sends a request. The browser stores up to 100 saved prompts across chats. Keep credentials out of them.
- **Temporary chat** keeps the conversation in memory until you clear or reload it. Choose **Save as project** to move the conversation into local storage. Open **Projects** to find a conversation by name or message, rename a project, change instructions, or return to temporary chat. Drafts stay in memory with each thread until you reload.
- Projects keep the latest 40 messages per thread. This device can hold up to 20 projects with up to 20 threads each. When browser storage runs out, a warning appears. Copy anything important before leaving if you see it.
- **Activity** shows the model, connection, engine and recent events for this session. The orb responds to the microphone, model and voice. It shrinks above the conversation after the first message. Reduced motion keeps the visualization still.
- Use the microphone to dictate a prompt, the waveform to start hands-free conversation, and the speaker to toggle read-aloud.
- Type in the command box. **Enter** sends and **Shift+Enter** adds a line. Press **/** to jump to the box and **Esc** to stop a reply or cancel an edit.
- Replies render Markdown: headings, lists, tables, links and code blocks with a **Copy** button. Each reply shows its token count, speed and time when the server reports them.
- **New**, **Branch** and **Delete** manage threads. **Edit** on one of your prompts loads it back into the box. Sending the edit replaces later turns. **Cancel edit** or **Esc** restores your draft.
- **Regenerate** uses the selected model. Use the arrows to compare up to five replies to the latest prompt. The visible reply becomes context for your next message. Earlier alternatives remain available under **Other replies**. Repeating a run that used tools can repeat actions, so Goliath asks for a second tap.
- **Retry** reruns an interrupted prompt. Unanswered and interrupted requests stay out of follow-ups. While replies stream in projects, Goliath periodically saves partial text and tries to save again when the page is hidden. Restoring a project never reruns a tool or sends a request automatically.
- A request times out after three minutes without model progress. A broken stream or output limit leaves an interrupted reply. Older turns are left out of the request when a thread outgrows the model's context.
- Goliath's voice is chosen under **Settings → Voice**. Steady and Bright are its two personas, and the **Voice engine** decides who speaks them: **This device** (free and offline; Goliath picks the most natural voice your system has, such as Edge's Natural voices or Apple's Premium ones), **ElevenLabs** (the most human-sounding; paste your own ElevenLabs key), **OpenAI** or **Google Gemini** (they use the key you saved under Cloud models; OpenAI retires its voice model on 6 January 2027), or a **Local voice server** such as Kokoro (`docker run -p 8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu`, or any OpenAI-compatible speech server). Cloud and local voices fetch the next sentence while one plays, so there is no gap between them. If an engine fails, the device voice takes over for a minute and Settings says why.
- Goliath's hearing is chosen under **Settings → Voice → Listening engine**. **This device** uses the browser's or phone's built-in recognition. **OpenAI** (`gpt-transcribe`), **ElevenLabs Scribe**, **Google Gemini** or a **Local Whisper server** (`docker run -p 8000:8000 ghcr.io/speaches-ai/speaches:latest-cpu`, or any OpenAI-compatible transcription server) record your voice instead, notice when you stop talking, and send that clip for transcription. They are far more accurate with accents, noise and technical words, and they also work in browsers with no built-in recognition, such as Firefox. While you dictate, tap **Stop listening** to send what you said straight away.
- Voice understands “Run …”, “Stop”, “New thread”, “Open models”, “Open projects”, “Open commands” and “Open agents”. Anything else is dictated into the command box.

[Build checklist](https://machine10101-vibes.github.io/Goliath/checklist.html)

## Connect a cloud model

Goliath loads your saved model list immediately and checks connected providers for updates on startup and every 15 minutes while visible. If a provider is unavailable, the saved list stays usable. Choose **Refresh** in **Cloud models** for an immediate check. Both **Select model** and **Commands** accept names like `Opus 5.6` and `claude-opus-5-6`. Availability depends on the connected API key and the provider’s chat catalog.

Open **Settings → Cloud models**, choose a provider, paste its API key and choose **Add key**. Goliath checks the key by listing that provider’s models. Choose **Select model** and pick the model you want. Anthropic, OpenAI, Google Gemini and OpenRouter are supported.

- Keys are sent directly to their provider. Signed-in Claude keys sync encrypted. **Remove** updates the vault for the next sign-in. Other keys stay local. Anyone who can open this browser profile can read it, so do not add keys on a shared device.
- Prompts go straight from the browser to the provider and are billed to your account there. Replies stream into the same threads as local models.
- Goliath remembers the cloud model you last used and reconnects to it on the next visit. Replacing a key keeps your model selected if the provider still offers it. Removing the active provider disconnects that model.
- Claude requests on Opus 5.5, Opus 5, Sonnet 5.5, Fable 5.1 and Fable 5.2 allow Anthropic's server-side fallback, so a declined request is retried on another Claude model.

## Connect a local model

Open [model setup](https://machine10101-vibes.github.io/Goliath/#models) in the same browser you use for Goliath, then choose **Find models on this device**. Chrome will ask for **loopback / local network** access — allow it. If Find flashes and lists nothing, open site settings for github.io and set Loopback network to Allow, then tap Find again. Goliath probes this machine only:

- On a phone: PocketPal at `http://127.0.0.1:8080`
- On a computer: Ollama at `http://127.0.0.1:11434`, LM Studio at `http://127.0.0.1:1234`, then PocketPal if it is running here

Allow local network access if the browser prompts. If one model is found, Goliath selects it. If several are found, select one in the model list. Type a prompt and press **Run**, or tap **Voice** and say “Run” followed by your prompt. Open **Settings → Connections → Another server** only for a non-default port or token.

### Ollama

The default address is `http://127.0.0.1:11434`. Download a chat model and configure Ollama to allow Goliath’s web origin. If Ollama is already running, quit it before starting it again with these settings.

On macOS or Linux:

```sh
OLLAMA_ORIGINS=https://machine10101-vibes.github.io OLLAMA_NO_CLOUD=1 ollama serve
```

In Windows PowerShell:

```powershell
$env:OLLAMA_ORIGINS = 'https://machine10101-vibes.github.io'
$env:OLLAMA_NO_CLOUD = '1'
ollama serve
```

### LM Studio and other OpenAI-compatible servers

Start the local server with CORS enabled and make a chat model available. In LM Studio, use the Developer tab or run `lms server start --cors`. The default address is `http://127.0.0.1:1234/v1`. Enter the API token if the server requires one. Goliath keeps the token in the current page only.

## Connect an Android phone (PocketPal)

Open Goliath **on the same phone** as PocketPal (for example a Red Magic 9 Pro with Qwen 3.5 4B). Find uses `127.0.0.1:8080`. You do not type the Wi-Fi IP.

The Play Store app hides that port behind PocketPal Plus. Goliath cannot read PocketPal’s private model files or run llama.cpp itself. Install the [PocketPal release APK](https://github.com/a-ghorbani/pocketpal-ai/releases) over the Play Store app. It is the same package and signing key, so the downloaded model stays, and the local API server is included.

1. Load the chat model and turn off **Auto Offload/Load**.
2. Enable **Settings → Local API server** (port **8080**) and **Allow web apps**.
3. In Goliath, open model setup and choose **Find models on this device**. Allow Chrome’s local network prompt if it appears.

**Allow other devices on the network** is only needed if Goliath is open on a different device than PocketPal. Then use **A model on another phone** and the IPv4 URL PocketPal shows.

Keep PocketPal in front while a prompt is running. Safari and Firefox often block an `https://` page from reaching HTTP on the phone; use Chrome.

[PocketPal local API docs](https://github.com/a-ghorbani/pocketpal-ai/blob/main/docs/local-api-server.md)

Prompts go directly from the browser to the selected server. Replies stream into the current thread. **Stop** keeps any partial text. Optional **Project instructions** are sent as a system message on every run. Saved project threads live in this browser. Select **Disconnect** in model setup to drop the connection.

Replies from local and cloud models are text. Images and file attachments are not sent.

## Use tools from MCP servers

Open **Settings → MCP servers**, enter the server's address (and a token if it needs one) and choose **Add server**. Goliath connects over Streamable HTTP and shows how many tools the server offers. From then on, chat offers those tools to the active model, runs each tool call against the server, and sends the result back so the model can finish its answer. Each reply lists the tools that ran, or that you declined, above the answer.

- Cloud models (Anthropic, OpenAI, Gemini, OpenRouter), Ollama and LM Studio can use tools. The phone engine and PocketPal run small models without tools, so they are never offered any.
- If a local model does not support tools, Goliath asks again without them and notes it under the reply.
- Review the full input under the reply. **Allow** runs that call once. **Allow this tool for this run** also permits later calls to the same MCP tool until the current command ends, including calls with different inputs. **Deny** tells the model you declined. GitHub writes keep their separate approval process.
- **Run tools without asking** in Settings → MCP servers is a persistent preference across commands. A reply can make up to sixteen rounds of tool calls.
- The server must allow this page's origin (CORS) and expose the `Mcp-Session-Id` header.

## Run agents

An agent is a saved profile that takes your command as a goal and works through it in steps. Open **Settings → Agents** and choose Planner, Code reviewer or Troubleshooter to preload a profile, or enter your own. Each starter begins with no external tools. Review the following fields before saving.

- **Name** and **Instructions**: what the agent is for and what a good result looks like.
- **Model**: follow the model chosen in the command box or pin a cloud model. A missing key for a pinned model pauses the request and keeps your draft.
- **Tools**: every MCP server, only the servers you tick, or none.
- **Most steps per run** (1–30, default 12) and **Run this agent's tools without asking**.

Pick the agent from the robot icon beside the model, then type a goal. The agent first shows a plan as a checklist at the top of its reply, calls its tools, updates the plan as steps finish, and ends with a short report. The status line and activity log show the current step. When the step budget runs out, the agent must stop calling tools and write its report. Choose **No agent** to go back to plain chat. The phone engine and PocketPal cannot call tools, so there the agent answers in one reply.

## Change, merge and publish your repositories

Goliath can work on your GitHub repositories from chat: read the code, commit a change on its own branch, open a pull request, merge it, and check that the deploy finished.

1. Open **Settings → Connections → GitHub** and choose **Create a token on GitHub**. The link fills in the permissions Goliath needs: Contents, Pull requests, Actions and Workflows set to Read and write, and Pages set to Read. Under **Repository access** choose **All repositories** (or only the ones Goliath may change), then **Generate token**.
2. Paste the token into Goliath and choose **Connect**. Goliath lists the repositories the token can change. To add another GitHub account, paste a token from that account and choose **Add account**; each account can be removed on its own.
3. Pick the repository from the GitHub picker in the command box. It lists every connected account's repositories, grouped by account, and has **Refresh repositories** and **Add or manage accounts…**. You can also type or say “use the monster-gate repo”, or ask the model to switch.
4. Ask in chat, for example “Fix the typo in the README and open a pull request”, then “Merge and publish it”. Goliath works in the chosen repository unless you name another.

How it works:

- Models that can use tools (cloud models, Ollama, LM Studio) get ten GitHub tools: list repositories, select the repository to work in, list or find files, read a file, commit, open a pull request, look at pull requests, merge, check workflow and deploy status, and start a workflow by hand.
- Each request to GitHub uses the token of the account that can change that repository. Agents get the GitHub tools with **All tools**, or with **GitHub** ticked under **Only the ones ticked below**.
- Reading runs at once. Every change (a commit, a pull request, a merge or a workflow run) is checked first, then shown under the reply with its diff and **Allow** / **Deny**. Nothing is written until you choose **Allow**. A denied change does not run, and the model is told. **Ask before each change** in Settings can turn the question off.
- Changes go on a new branch named `goliath/…` and through a pull request. Goliath merges only when you ask it to merge or publish. Merging into the default branch publishes the repository wherever it deploys from (for this repository: GitHub Pages and, on the next sync, the Android app). After a merge Goliath follows the workflows and reports **Published** or **Publish failed** in the activity log.
- Edits to existing files are exact find-and-replace changes, so a large file is never retyped. An edit that does not match the file is sent back to the model to fix before you are asked.
- A model that cannot use tools (the model inside the Android app, or PocketPal) ends its reply with a proposed change instead. The card under the reply offers **Open pull request** or **Commit to main**, then **Merge and publish**.
- Signed-in tokens sync encrypted. **Remove** disconnects the account. A classic token also works with the `repo` and `workflow` scopes.
- Turning on GitHub Pages for a repository that has never had it needs the Administration permission, which this token deliberately does not ask for. Turn it on once under the repository's **Settings → Pages**.


## Testing the dashboard

Run the repository checks from the root with `for test in scripts/check-*.mjs; do node "$test" || exit 1; done`.

For the optional browser suite, make the Playwright package and Chromium available and run `node scripts/browser-smoke.cjs`. Set `CHROMIUM_PATH` to use an existing executable. The tests use simulated services, a fresh browser profile and four desktop and mobile viewport sizes. They cover model discovery, cancellation, agent permissions, temporary chat, saving, switching projects and threads, and restoring a conversation after reload.
