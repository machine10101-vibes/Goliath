# Goliath

AI command center.

Live site: [https://machine10101-vibes.github.io/Goliath/](https://machine10101-vibes.github.io/Goliath/)

This is a static dashboard. GitHub Pages serves it from `main` through `.github/workflows/pages.yml`.

If that URL 404s, enable Pages once: [repository Pages settings](https://github.com/machine10101-vibes/Goliath/settings/pages) → Source **GitHub Actions** → Actions → **Deploy GitHub Pages** → Run workflow. Creating the Pages site needs Administration permission, so it cannot be turned on by the deploy token.

Workspaces use hash routes:

- [Overview](https://machine10101-vibes.github.io/Goliath/#overview)
- [Local models](https://machine10101-vibes.github.io/Goliath/#models)
- [Connectors](https://machine10101-vibes.github.io/Goliath/#connectors)
- [Devices](https://machine10101-vibes.github.io/Goliath/#devices)
- [Activity](https://machine10101-vibes.github.io/Goliath/#activity)
- [Build plan](https://machine10101-vibes.github.io/Goliath/#plan)
- [Build checklist](https://machine10101-vibes.github.io/Goliath/checklist.html)

## Browse GitHub repositories

Expand **GitHub repositories** on [Overview](https://machine10101-vibes.github.io/Goliath/#overview) or [Connectors](https://machine10101-vibes.github.io/Goliath/#connectors). The list starts with the most recently pushed public repositories. Open a repository to see its latest default-branch commits.

Under **Account and access**, change the public GitHub username or supply a fine-grained GitHub personal access token for private repositories. Grant read-only Contents access to the repositories you want to view. Goliath sends the token directly to GitHub's REST API and keeps it in memory for the current page. Choose **Return to public view** to disconnect it.

## Connect a local model

Open [Models](https://machine10101-vibes.github.io/Goliath/#models) in the same browser you use for Goliath. Choose a provider, enter the server address, and select **Find models**. Allow local network access if your browser prompts. Pick a downloaded chat model and choose **Use model**. Type a prompt and press **Run**, or tap **Voice** and say “Run” followed by your prompt.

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

On a phone, loopback connects to the phone itself. To use a computer on your local network, configure the model server for trusted LAN access and enter the computer’s private IPv4 address and server port. Browser support for local network requests varies.

## Connect an Android phone (PocketPal)

Use a phone such as a Red Magic 9 Pro as the model host. Goliath talks to PocketPal’s OpenAI-compatible local API on Wi-Fi. It does not control the phone’s screen or other apps.

1. Put the phone and the computer on the same private Wi-Fi.
2. In PocketPal, load **Qwen 3.5 4B** (or another downloaded chat model) and turn off **Auto Offload/Load**.
3. Open **Settings → Local API server**. Enable it on port **8080** (unless you changed the port).
4. Enable **Allow other devices on the network** and **Allow web apps**. Those switches can only be changed while the server is off.
5. Copy the IPv4 URL PocketPal shows, for example `http://192.168.1.42:8080/v1`.
6. In Goliath, open [Devices](https://machine10101-vibes.github.io/Goliath/#devices), paste the address, choose **Find phone models**, then **Use phone model**.

Allow Chrome’s local network prompt if it appears. Play Store PocketPal needs PocketPal Plus for the local API server; GitHub APK builds include it. Keep PocketPal in front while a prompt is running. Safari and Firefox often block an `https://` page from reaching HTTP on the phone; use Chrome, or serve Goliath over `http://` on the LAN.

[PocketPal local API docs](https://github.com/a-ghorbani/pocketpal-ai/blob/main/docs/local-api-server.md)

Prompts go directly from the browser to the selected server. Replies stream into the current thread. **Stop** keeps any partial text. Optional **Project instructions** are sent as a system message on every run. Use **New thread**, **Branch**, **Edit**, and **Regenerate** to keep history in this browser. Select **Disconnect** to return to simulation mode.

Local model replies are text responses. Tool calls, images, and file attachments are rejected. GitHub automation, MCP, local files, and device control require their own integrations.
