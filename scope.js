const goliathScope = {
  updated: '2026-12-11',
  owner: 'CryptoEnforcer',
  launchUser: {
    name: 'CryptoEnforcer',
    role: 'Software engineer, local-first operator',
    setup: 'Desktop browser plus optional Ollama, LM Studio, or PocketPal on an Android phone on the same Wi-Fi. Phone companion control is later; the phone can already host a local chat model.'
  },
  matrix: [
    {
      product: 'Claude-style assistance',
      must: 'Labeled simulation, stop/retry, streamed or complete local-model replies, no silent tool writes.',
      later: 'Hosted Anthropic/xAI routes, file analysis, workspace memory, exportable artifacts.',
      notSupported: 'Unsupervised production deploys or sending on the operator’s behalf.'
    },
    {
      product: 'Cursor-style coding',
      must: 'Read-only GitHub repository and commit browsing for selected accounts.',
      later: 'Isolated clone, scoped patches, tests on ephemeral runners, draft PRs with approval.',
      notSupported: 'Mounting the operator’s whole machine or writing protected branches.'
    },
    {
      product: 'Grok-style live research',
      must: 'Honest empty state until sourced fetch exists. Local chat is not cited research.',
      later: 'Web search with URL citations, optional authorized X search, research briefs.',
      notSupported: 'Scraping logged-in sites or bypassing paywalls.'
    }
  ],
  jobs: [
    {
      id: 'research',
      title: 'Research with sources',
      script: 'Ask a current question. Receive a brief that separates facts, uncertainty, and next steps, with URLs that open and match the claim date.',
      now: 'Local model replies have no citations. Simulation does not fetch the web.',
      phase: '06'
    },
    {
      id: 'repo',
      title: 'Change an owned repo',
      script: 'Open Goliath, inspect the owned repository, apply a scoped patch, run tests in isolation, and open a draft PR after approval.',
      now: 'Public (or token-gated) commit browsing only. No writes.',
      phase: '05'
    },
    {
      id: 'artifact',
      title: 'Produce a shareable artifact',
      script: 'Turn a finished run into versioned Markdown or HTML, preview it isolated from the session, and download it.',
      now: 'Activity, project instructions, and chat threads stay in this browser. No export yet.',
      phase: '03'
    }
  ],
  demos: [
    'Run a visibly labeled simulated command and find it in Activity after reload.',
    'Browse public GitHub repositories and recent default-branch commits.',
    'If a local model server is running, send one prompt, stop a pending request, and disconnect back to simulation.',
    'On the same Wi-Fi, pair PocketPal on an Android phone and run one prompt through the loaded model (for example Qwen 3.5 4B).'
  ],
  boundaries: [
    { class: 'Read-only', items: 'GitHub browse, model discovery, simulation, Plan, checklist, Activity history.' },
    { class: 'Reversible', items: 'Stop run, disconnect model or phone, return to public GitHub, clear listening.' },
    { class: 'Needs confirmation', items: 'Any future app write, send, public post, deploy, delete, or paid API call. Not implemented yet.' },
    { class: 'Forbidden in first demo', items: 'Production deploys, external writes, deletes, public posts, unsupervised device input.' }
  ],
  stack: [
    { layer: 'Web UI', choice: 'This Goliath static dashboard (HTML/JS).', owner: 'Frontend', fallback: 'Same files over a local HTTP server.' },
    { layer: 'Identity', choice: 'Single-operator browser session until accounts ship.', owner: 'Platform', fallback: 'No multi-user; do not treat this origin as a tenant boundary.' },
    { layer: 'Typed backend', choice: 'Deferred until durable multi-device runs (Phase 02).', owner: 'Platform', fallback: 'Browser-only; no shared job queue.' },
    { layer: 'Relational DB', choice: 'Deferred. Core records start in localStorage.', owner: 'Platform', fallback: 'Session memory if storage is blocked.' },
    { layer: 'Object storage', choice: 'Deferred. No uploads in the first slice.', owner: 'Platform', fallback: 'Reject files until a scanner and tenant prefix exist.' },
    { layer: 'Job runner', choice: 'In-page AbortController plus simulation timer.', owner: 'Frontend', fallback: 'Stop button and page hide cancel the run.' },
    { layer: 'Isolated worker', choice: 'Later, for coding jobs only.', owner: 'Coding', fallback: 'No repo writes.' },
    { layer: 'Models', choice: 'Ollama, OpenAI-compatible local servers, and PocketPal on Android over LAN.', owner: 'Models', fallback: 'Labeled simulation.' }
  ],
  targets: [
    { name: 'Demo scripts', value: '≥90% of the three first-demo scripts on the reference desktop browser.' },
    { name: 'Permission leaks', value: 'Zero. Tokens stay in page memory, never in Activity text, URLs, or exports.' },
    { name: 'First token', value: 'Simulation p95 ≤ 3 s. Local-model latency is hardware-bound and not a launch gate.' },
    { name: 'Cost cap', value: '$0 per run until a hosted provider is approved. Then freeze a numeric cap before beta.' }
  ],
  data: [
    { path: 'Command text / model prompt', leaves: 'Local model server on loopback or private LAN only.', retain: 'Last reply in localStorage. Do not send to GitHub Pages logs.' },
    { path: 'GitHub token', leaves: 'api.github.com from the browser.', retain: 'Memory for this page session. Cleared on Return to public view or reload.' },
    { path: 'Voice audio', leaves: 'The browser’s speech service (often a vendor cloud).', retain: 'Transcript only if it becomes a command. Show the privacy notice.' },
    { path: 'Activity / run events', leaves: 'This origin’s localStorage.', retain: 'Last 40 events plus chat threads and project instructions. Operator can clear site data.' },
    { path: 'Model weights / files', leaves: 'Never through Goliath.', retain: 'Not retained. No uploads in Core.' }
  ],
  delivery: {
    environments: 'Local files or a static server for development. GitHub Pages on main for the public demo. No production app actions.',
    protection: 'Open a PR for product changes. Pages deploy is the tested static snapshot of main.',
    rollback: 'Revert the merge on main and re-run Deploy GitHub Pages.',
    pilot: 'Owner only. Named broader pilot happens in Phase 10.',
    incident: 'Stop: disconnect model, return GitHub to public view, close the tab. Tokens are session-scoped.'
  }
};
