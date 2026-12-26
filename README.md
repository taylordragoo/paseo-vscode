# VS Code for Paseo

Run VS Code in a [Paseo](https://paseo.sh) tab, on your workspace folder. Extensions, the terminal and the debugger work as usual.

Built on [code-server](https://github.com/coder/code-server), with extensions from [Open VSX](https://open-vsx.org). Not affiliated with Microsoft or Coder.

![VS Code in a Paseo tab](docs/store/cover.webp)

## Features

- Open VS Code from the Command Center or from Paseo's tabs.
- Open files from Paseo's file explorer in VS Code.
- A theme and font matching Paseo.
- Dev containers support.
- Multi-root workspaces through a `.code-workspace` file.

![The same VS Code window in Paseo's Light, Dark, Midnight and Claude themes](docs/store/themes.webp)

## Requirements

- Paseo 0.21.5 or later, on desktop or web.
- A Windows x64, Linux x64/arm64 or macOS x64/arm64 daemon host. For a daemon on another machine, see [Remote access](docs/remote-access.md).
- Windows needs `tar.exe` on PATH (included in modern Windows). Local workspaces run natively without WSL.
- Docker for dev containers. On Windows, use Docker Desktop in Linux container mode with an x64 image that includes `tar` and `gzip`.

## Install

From this checkout, run the following in PowerShell or a POSIX shell.

```sh
paseo plugin add .
```

Paseo loads the TypeScript plugin directly. Run `paseo plugin reload paseo-vscode` after editing it.
On first launch, the plugin asks before downloading code-server (about 220 MB) and verifies the archive against its pinned SHA-256 checksum.

## Extensions

Install extensions from VS Code, or list them in **Settings → Plugins → VS Code** to have them installed automatically. A few Microsoft-only extensions, like Pylance, are not on Open VSX.

## Dev containers

If the workspace has a `devcontainer.json`, the plugin asks once whether to open it in the container or locally. Use VS Code's remote indicator (bottom left) or the command palette to switch or rebuild later.

On Windows the first container also needs the Linux x64 code-server archive (about 220 MB). The plugin asks before downloading it and caches it for other containers.

## Remote access

VS Code is served on `http://127.0.0.1` of the daemon host, so out of the box it only opens when the Paseo app runs on that machine. To use it with a remote daemon, put a TLS reverse proxy in front of it and set **Settings → Plugins → VS Code → Remote access**: listen address, fixed port and public URL. See [docs/remote-access.md](docs/remote-access.md) for the settings, an nginx example, dev containers and security notes.

## Data

Everything is stored in `~/.paseo/plugin-data/paseo-vscode`. Delete this folder to reset.

## Development

Run `npm ci`, `npm run typecheck` and `npm test` with Node.js 24. To include the Windows integration test, set `$env:PASEO_TEST_WINDOWS_ARCHIVE` in PowerShell to the path of [the pinned Windows archive](https://github.com/coder/code-server/releases/download/v4.150.0/code-server-4.150.0-windows-amd64.tar.gz) before running `npm test`. The test installs into a temporary folder and starts a real server.

## License

[MIT](LICENSE)
