# Goliath

AI command center.

Live site: [https://machine10101-vibes.github.io/Goliath/](https://machine10101-vibes.github.io/Goliath/)

This is a static dashboard. GitHub Pages serves it from `main` through `.github/workflows/pages.yml`.

If that URL 404s, enable Pages once: [repository Pages settings](https://github.com/machine10101-vibes/Goliath/settings/pages) → Source **GitHub Actions** → Actions → **Deploy GitHub Pages** → Run workflow. Creating the Pages site needs Administration permission, so it cannot be turned on by the deploy token.

Workspaces use hash routes:

- [Overview](https://machine10101-vibes.github.io/Goliath/#overview)
- [Connectors](https://machine10101-vibes.github.io/Goliath/#connectors)
- [Devices](https://machine10101-vibes.github.io/Goliath/#devices)
- [Activity](https://machine10101-vibes.github.io/Goliath/#activity)

The command interface runs in the browser as a simulation. Live GitHub, MCP, local files, paired devices, and a local AI model are not available on this static host.
