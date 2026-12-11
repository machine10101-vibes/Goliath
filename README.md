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

Prompts go directly from the browser to the selected server. Replies stream into the current thread. **Stop** keeps any partial text. Optional **Project instructions** are sent as a system message on every run. Use **New thread**, **Branch**, **Edit**, and **Regenerate** to keep history in this browser. Select **Disconnect** to return to simulation mode.

Local model replies are text responses. Tool calls, images, and file attachments are rejected. GitHub automation, MCP, local files, and device control require their own integrations.
