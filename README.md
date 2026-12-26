# hqd-toolkits

`hqd-toolkits` is a Node.js command-line toolkit for developer workflows. It provides:

- `knowledge` to install, inspect, diagnose, or safely remove a project’s Codex + MCP Memory + Obsidian knowledge workflow.
- `stripe` to list and run Stripe-related shell scripts supplied by the package or the user.
- `vcam` to stream a video to a Linux virtual camera using v4l2loopback.

## Requirements

- Node.js 22 or newer, with npm and `npx`.
- Bash 4 or newer; `hqd-toolkits stripe` uses this when listing available scripts.
- Linux or macOS.
- For the AI workflow, install the Codex CLI and AgentKit (`ak`) by following the [Codex CLI documentation](https://developers.openai.com/codex/cli/) and [AgentKit installation documentation](https://docs.agentkit.best/en/stable/getting-started/installation).
- For `knowledge install`, no Obsidian app or vault setup is required. The installer creates a filesystem vault by default; `--vault` can point to an existing vault.
- For Stripe workflows, install and authenticate the Stripe CLI and install `jq`; refer to the [Stripe CLI documentation](https://docs.stripe.com/stripe-cli).
- For `vcam`, Linux needs FFmpeg, `setsid`, `sudo`, `modprobe`, `modinfo`, and the v4l2loopback kernel module.
- For `simulator`, Linux (Ubuntu is what docker-android supports) with a CPU that supports virtualization, `sudo`, and `apt-get`; `simulator install` sets up Docker and KVM after asking.

## Install

Install the published package globally:

```bash
npm install -g hqd-toolkits
hqd-toolkits --help
```

### What installation changes

`npm install -g hqd-toolkits` installs the package under npm's global prefix and exposes the `hqd-toolkits` command in `<prefix>/bin/`. When npm allows lifecycle scripts, the package's `postinstall` hook also copies the bundled extensions into `~/.hqd/` by default, or into the directory set by `HQD_HOME`:

- `commands/knowledge.sh`, `commands/simulator.sh`, `commands/stripe.sh`, and `commands/vcam.sh` to `~/.hqd/commands/` (or `$HQD_HOME/commands/`).
- The knowledge manager, simulator helpers, and Stripe scripts to their matching paths under `~/.hqd/scripts/` (or `$HQD_HOME/scripts/`).

This extension directory is separate from the npm package location. If npm is configured to ignore or block install scripts, the package and command are installed but the extension copies are not created or upgraded.

The hook records hashes and ownership in `~/.hqd/state/extensions/receipt.json` (or `$HQD_HOME/state/extensions/receipt.json`). On a later package install, it upgrades unchanged copies it owns and recognized copies from a known earlier release. It preserves modified, custom, and unknown same-name files and warns that they continue to take precedence over the bundled copy. The npm package's own files live under npm's install directory; removing the npm package does not remove the extension copies.

Installing the npm package does not install a project's knowledge workflow or create notes. Run `hqd-toolkits knowledge install` from the target project to do that. It adds managed content to `AGENTS.md` and `.codex/config.toml`, creates the `knowledge-sync` files under `.agents/skills/`, adds the Claude Code integration described in [Claude Code hooks](#claude-code-hooks), and records its project state under `.hqd-knowledge/`. It creates the configured Memory JSONL file only if it does not already exist, and creates `Projects/<project-slug>/Knowledge/` under the configured vault. Existing Memory file contents are left as-is.

The default data root is `${XDG_DATA_HOME}/hqd-toolkits` when `XDG_DATA_HOME` is an absolute path; when unset or relative, the installer uses `$HOME/.local/share/hqd-toolkits`. The default Memory file is `agent-memory/<project-slug>/memory.jsonl`, and the default filesystem vault is `agent-knowledge`. Pass `--memory PATH` or `--vault PATH` independently to choose either location. Absolute resolved paths are saved in a private per-user receipt and reused by status, doctor, recovery, and uninstall. Changing `XDG_DATA_HOME` or passing different paths later does not relocate an existing installation. No legacy Memory or vault content is migrated; copy it manually after making a backup if you want to move it. Data in the local XDG directory is not automatically backed up or synchronized, so configure your own backup/sync or select a synchronized vault with `--vault`.

The project integration refuses to overwrite an existing `.hqd-knowledge` state directory, generated skill files, or ambiguous managed blocks. Existing text outside the managed blocks in `AGENTS.md` and `.codex/config.toml` is retained. Uninstall removes only unchanged installer-owned files and blocks; Memory and Obsidian runtime data are preserved by default. Empty installer-created runtime data can be purged only with `--purge-empty-data` and matching `--memory` and `--vault` paths. Modified files, edited blocks, and non-empty directories are preserved.

## Commands

### Knowledge workflow

From the project where you want the workflow installed, run:

```bash
hqd-toolkits knowledge install \
  --project-slug my-project \
  --vault "$HOME/Documents/Obsidian/DevKnowledge"
```

The slug defaults to the project directory name. Both `--vault` and `--memory` are optional and independent. For example, this uses the default Memory location and an existing Obsidian vault:

```bash
hqd-toolkits knowledge install --vault "$HOME/Documents/Obsidian/DevKnowledge"
```

Without either override, Memory uses `${XDG_DATA_HOME:-$HOME/.local/share}/hqd-toolkits/agent-memory/<project-slug>/memory.jsonl` and the vault uses `${XDG_DATA_HOME:-$HOME/.local/share}/hqd-toolkits/agent-knowledge`. A relative `XDG_DATA_HOME` is ignored in favor of `$HOME/.local/share`.

Check the installation and its dependencies with:

```bash
hqd-toolkits knowledge status
hqd-toolkits knowledge doctor
```

Remove the project integration with:

```bash
hqd-toolkits knowledge uninstall
```

The manager rejects symlinks in managed paths, takes a per-project mutation lock, and keeps a private recovery journal under `$HQD_HOME/state/knowledge/`. A failed install rolls back changes it can still identify exactly. If a path changed during rollback, it is preserved and the manager reports `recovery_required`; rerun the same install command to recover a complete rollback. A lock is never removed automatically as stale: check its recorded PID before manual cleanup.

Uninstall validates the complete manifest against a private per-user ownership receipt before changing files. It removes only exact, unchanged generated files and complete, unchanged managed blocks. Legacy schema-v1 state is parsed without evaluating shell text, but cleanup is disabled if the install has no trusted receipt; review those files manually. Memory and Obsidian runtime data are preserved by default. To purge installer-created empty runtime data, pass `--purge-empty-data` with the canonical selectors recorded at install:

```bash
hqd-toolkits knowledge uninstall \
  --purge-empty-data \
  --memory "${XDG_DATA_HOME:-$HOME/.local/share}/hqd-toolkits/agent-memory/my-project/memory.jsonl" \
  --vault "${XDG_DATA_HOME:-$HOME/.local/share}/hqd-toolkits/agent-knowledge"
```

The selectors must match the trusted receipt. Modified files, edited blocks, and non-empty directories are preserved. Purging never recursively deletes notes or a non-empty vault. If `XDG_DATA_HOME` is unset, use `$HOME/.local/share` in the example paths.

The installer adds this workflow to the project AGENTS.md rule, which applies to Codex and every skill or agent in that project. Before answering, implementing, or delegating research, search MCP Memory and read any exact linked vault note; include relevant observations and note paths in agent tasks. After agents return, preserve reusable findings in Memory; for substantial decisions or findings, write or update the detailed vault note first and add a concise Memory observation pointing to it. Ordinary note reads, writes, and searches use filesystem operations, so they work without Obsidian, a GUI, an API key, or a REST plugin. Filesystem `search_files` matches paths and filenames; use `rg` or equivalent content search for full-text search. Obsidian CLI is optional for app-native commands, while REST is optional for plugin-specific operations such as Dataview DQL or active-file control. Keep concurrent note writes on separate files or serialize writes to the same note, and route Memory edits through the configured Memory MCP service.

#### Claude Code hooks

`knowledge install` also sets up Claude Code in the project:

- `.claude/hooks/hqd-knowledge-gate.cjs`, a generated hook script.
- Hook entries in `.claude/settings.local.json` for `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, and `Stop`, plus `enabledMcpjsonServers` entries that approve the two MCP servers below.
- `hqd_knowledge_memory` and `hqd_knowledge_obsidian` servers in `.mcp.json`, pointing to the same Memory file and vault as the Codex configuration.

The hook makes each Claude Code prompt start with a Memory lookup. Until a Memory `search_nodes` or `open_nodes` call runs in that turn, it denies `Bash`, `PowerShell`, `Read`, `Grep`, `Glob`, `Edit`, `MultiEdit`, `Write`, `NotebookEdit`, and `Agent`. At the end of a turn that edited files or made at least five read or search calls without writing to Memory or the vault, it asks Claude once to record the result, or to say that nothing durable came out of the turn. Turn state lives in `~/.claude/state/hqd-knowledge/`. The hook lets Claude continue if that state is missing or the hook fails, and `HQD_KNOWLEDGE_GATE=off` turns it off.

`.claude/settings.local.json` is personal Claude Code configuration and should not be committed. `.mcp.json` contains this machine's absolute Memory and vault paths, so review it before committing. The installer merges into existing JSON files: it refuses to install if a file is not a JSON object or already contains one of the managed entries, and existing entries are kept. Uninstall removes only the exact managed keys and array items, preserves any that were edited, and deletes a file only if the installer created it and nothing else remains.

`status` reports whether the Claude Code hooks are installed. `doctor` fails if the hook script was changed or a managed entry is missing or edited, and warns if the `claude` command is not on `PATH`. Projects installed before Claude Code support report `Claude Code hooks: not installed`. To add the hooks, run `hqd-toolkits knowledge uninstall` and then `hqd-toolkits knowledge install`; Memory and vault data are preserved by default.

#### Agent integration status

`status` also lists the coding agents it finds on this machine, by their command on `PATH` or their home directory, and shows for each one whether it gets the project knowledge rules and the Memory and vault MCP servers:

| Agent | Found by | Knowledge | Memory |
| --- | --- | --- | --- |
| Claude Code | `claude`, `~/.claude` | gate hook and `.claude/settings.local.json` hooks | `.mcp.json` servers |
| Codex | `codex`, `$CODEX_HOME` or `~/.codex` | `AGENTS.md` block | `.codex/config.toml` block |
| OpenCode | `opencode`, `~/.config/opencode` | `AGENTS.md` block | not configured by install |
| Gemini CLI | `gemini`, `~/.gemini` | not configured (reads `GEMINI.md`) | not configured by install |

A managed entry that was removed or edited shows as `installed with problems`. Codex reads a project's `.codex/config.toml` only for trusted projects, so `status` warns when neither the project nor its nearest listed parent has `trust_level = "trusted"` in the Codex `config.toml`. Agents that are not found are listed as `not found`.

Run `hqd-toolkits knowledge --help` for all options, including `--project-dir`, the default paths, and independent `--memory`/`--vault` overrides.

### Stripe scripts

List available scripts or run one by name:

```bash
hqd-toolkits stripe
hqd-toolkits stripe example --dry-run
```

Scripts in `~/.hqd/scripts/stripe/` take precedence over bundled scripts with the same name. Arguments after the script name are forwarded to that script. The bundled `check_multi_customers` script follows Stripe subscription pages and reports `inactive` only after every page completed successfully without an active or trialing subscription. It validates Stripe JSON with `jq`; provider, parsing, and pagination errors return nonzero without an inactive result. The bundled `example` script is a placeholder, not a Stripe integration.

### Virtual camera

On Linux, check dependencies and load the module before starting the camera:

```bash
hqd-toolkits vcam --install
hqd-toolkits vcam --status
hqd-toolkits vcam --load-module
hqd-toolkits vcam start 1.mp4
hqd-toolkits vcam set another.mp4
hqd-toolkits vcam set --color green
hqd-toolkits vcam set --color '#ff0000'
hqd-toolkits vcam now
hqd-toolkits vcam list
hqd-toolkits vcam stop
```

`--install` supports Linux systems with `apt-get` and uses `sudo` to update package indexes and install `ffmpeg`, `util-linux`, `kmod`, `v4l2loopback-dkms`, and `linux-headers-$(uname -r)`. It creates the video directory after installation succeeds. On other systems, install those dependencies manually. Module compilation requires matching kernel headers; Secure Boot may require signing the module before it can be loaded.

Loading the module uses `sudo` to remove and reload `v4l2loopback`, creating `VCam` at `/dev/video0`; it can interrupt existing users of that module and requires the device number to be available. Video files default to `$HQD_HOME/VCam` (normally `~/.hqd/VCam`), configurable with `VCAM_DIR`; runtime files default to `/tmp/vcam`, configurable with `VCAM_RUN_DIR`. Videos in the previous `~/Documents/VCame` location are not moved; move them manually or set `VCAM_DIR` to the existing directory. The stream uses 1280×720 at 30 fps. `start` defaults to `1.mp4`; `set` switches an already running stream.

`vcam --status` also prints the configured video directory.

Use `start --color <color>` or `set --color <color>` to stream a solid color instead of a video. Colors can be FFmpeg color names (list them with `ffmpeg -colors`) or RGB values such as `'#ff0000'`; quote values beginning with `#` in the shell. `now` reports the active color or video, and `set <file>` switches back to video.

### Android simulator

`simulator` runs Android emulators in Docker with the [budtmo/docker-android](https://github.com/budtmo/docker-android) image `budtmo/docker-android:emulator_14.0` (Android 14). It is Android only and needs Linux with KVM.

```bash
hqd-toolkits simulator install
hqd-toolkits simulator device_list
hqd-toolkits simulator start
hqd-toolkits simulator start --device "Pixel C" --persist
hqd-toolkits simulator start --instance 2
hqd-toolkits simulator status
hqd-toolkits simulator install_app --device "Pixel C"
hqd-toolkits simulator logs -f
hqd-toolkits simulator stop --pause
hqd-toolkits simulator restart
hqd-toolkits simulator refresh
hqd-toolkits simulator remove --device "Pixel C"
hqd-toolkits simulator doctor
hqd-toolkits simulator uninstall
```

`install` asks before each change; `-y` answers yes to every prompt, and an empty answer means no. It loads the KVM module (`kvm_intel` or `kvm_amd`) and writes `/etc/modules-load.d/hqd-simulator-kvm.conf` when the CPU supports virtualization but `/dev/kvm` is missing, installs `cpu-checker` (`kvm-ok`) when it is missing, installs `docker.io` with `apt-get` only when no `docker` command exists, offers to add you to the `docker` group, pulls the image (`--playstore` also pulls `emulator_playstore_14.0`), and creates the apps directory. Membership in the `docker` group is equivalent to root access and applies after you log in again; until then, or if you decline, the command uses `sudo docker`. If the image lacks `adb` or `aapt2` and the host has neither, `install` offers the `adb` and `aapt` apt packages. A CPU without virtualization support cannot be fixed by software: enable VT-x/AMD-V in the BIOS, or nested virtualization in a VM or WSL2.

Each device runs in its own container, `hqd-sim-<device>`, so several devices can run at once. Ports come from the device's position in `device_list`: noVNC on `6080 + i` and adb on `5600 + i` (Samsung Galaxy S10, the default, uses `http://127.0.0.1:6080` and `adb connect 127.0.0.1:5600`; Pixel C uses 6091 and 5611). Override them with `--port` and `--adb-port`.

To run more than one emulator of the same device, add `--instance N` (1–9, default 1). Instance N runs in `hqd-sim-<device>-N` with its own `--persist` volume, and its default ports move up by `100 × (N − 1)`: `start --instance 2` runs a second Samsung Galaxy S10 on noVNC 6180 and adb 5700. `stop`, `restart`, `refresh`, `remove`, `logs`, and `install_app` accept `--instance` together with `--device`, and menus and `status` show instances as `Samsung Galaxy S10 #2`. Each emulator needs about 2–4 GB of RAM. Both ports bind to `127.0.0.1`. If a port is taken, `start` names the process or device that holds it and stops; it never picks another port. When `start` creates a container, and on every `refresh`, the image is pulled first, so a changed `emulator_14.0` tag is downloaded again; without network access the local image is used. `start` on an existing device resumes, restarts, or (when the requested settings differ) recreates its container without pulling.

`--lan` publishes noVNC on all interfaces and requires a VNC password, which noVNC then asks for. Prefer `HQD_SIM_VNC_PASSWORD=<password>` over `--password`, because command-line arguments are visible in `ps`. The password reaches Docker through the environment, not its argument list. adb is never published to the network.

`stop`, `restart`, `refresh`, `remove`, `logs`, and `install_app` act on the device named by `--device`. Without it they use the only device, show a numbered menu of every device and its state when run in a terminal, or fail and ask for `--device` when run from a script. `stop` stops the container; `stop --pause` pauses it and keeps its memory, and the next `start` resumes it. Without `--persist`, device data is lost when the container restarts, including after `restart`. `refresh` asks first (`-y` skips the question), then pulls the image, removes the container and its `--persist` volume, and recreates the device with the same ports, LAN, Play Store, persist, and password settings, so apps must be installed again. `remove` asks first (`-y` skips the question), then deletes the device's container and, if it has one, its `--persist` volume; images, the receipt, and other devices are kept. `logs` shows the container log (`-n` lines, `-f` to follow); `logs --emulator` shows `/home/androidusr/logs/device.stdout.log` of a running device.

`install_app` installs the `.apk` files at the top level of `$HQD_HOME/Simulator/apps` (normally `~/.hqd/Simulator/apps`, configurable with `SIMULATOR_APPS_DIR`) on a running, fully booted device. It reads each package name with `aapt2` and skips packages that are already installed, whatever their version, so it does not update apps. `.apks`, `.xapk`, and other files are reported and skipped. It prints `INSTALLED`, `SKIP`, `FAIL`, or `WARN` per file and a summary, continues after a failure, and exits non-zero if any file failed. It uses `adb` and `aapt2` from the image when present and falls back to host tools.

`status` lists Docker, the images, and every device with its `device_status`, URLs, and settings, marks devices running an older image than the local one, and exits non-zero when no device is running. `doctor` checks the OS, virtualization, `/dev/kvm`, `kvm-ok`, Docker access, free disk space, port conflicts, LAN passwords, the install receipt, and the tools `install_app` needs; each problem includes a fix, and it exits non-zero on any `FAIL`.

`install` records what it added in `$HQD_HOME/state/simulator/receipt`. `uninstall` asks before each step and removes only what it manages: containers labelled by the simulator, `hqd-sim-*` volumes (asked separately), images it pulled, the `docker` group membership it added, the packages it installed, and the KVM autoload file. It removes `docker.io` only when `install` installed it, you confirm or pass `--remove-docker`, and no other container or image remains; a Docker installation that existed before is never removed. Loaded KVM modules are left in place until reboot. The apps directory is removed only when empty, so your APK files are kept. The receipt is deleted only after everything recorded in it has been removed.

### User commands

Add custom commands as `~/.hqd/commands/<name>.sh`. Each command script defines a `run` function; an optional `DESCRIPTION` is shown by `hqd-toolkits --help`. A user command with the same name takes precedence over a bundled command.

For example:

```bash
mkdir -p ~/.hqd/commands
cat > ~/.hqd/commands/hello.sh <<'EOF'
DESCRIPTION="Print a greeting"
run() {
  echo "Hello $*"
}
EOF
chmod +x ~/.hqd/commands/hello.sh
hqd-toolkits hello world
```

The package also keeps its built-in commands and scripts and can use them directly. The install hook records ownership in a private receipt under `~/.hqd/state/extensions/`. It atomically upgrades unchanged package-managed copies and known copies from the prior package release. Modified or unknown same-name files are preserved and reported; they continue to shadow the bundled script until you choose to update or remove them. Files copied into `~/.hqd` remain there if you later uninstall the npm package.

## Development

### Run the checkout in an isolated sandbox

Copies in `$HQD_HOME/commands` and `$HQD_HOME/scripts` (default `~/.hqd`) take precedence over the checkout's bundled files. To exercise your source changes, point `HQD_HOME` at an empty directory and keep test data out of your real locations:

```bash
cd hqd-toolkits
export SANDBOX=/tmp/hqd-dev
mkdir -p "$SANDBOX"/{home,xdg,project}
export HQD_HOME="$SANDBOX/home/.hqd"   # no user copies, so the checkout's files run
export XDG_DATA_HOME="$SANDBOX/xdg"    # default Memory and vault go here
alias hqd-dev="node $PWD/bin/hqd-toolkits.js"

hqd-dev --help                         # "User extensions:" should show the sandbox path
git -C "$SANDBOX/project" init -q
hqd-dev knowledge install   --project-dir "$SANDBOX/project"
hqd-dev knowledge status    --project-dir "$SANDBOX/project"
hqd-dev knowledge doctor    --project-dir "$SANDBOX/project"
hqd-dev knowledge uninstall --project-dir "$SANDBOX/project"
```

Do not run `npm install` or `npm link` in this shell: `postinstall` would copy the scripts into `$HQD_HOME`, and those copies would then shadow later source edits. To also keep agent detection in `knowledge status` away from your real `~/.codex` and agent home directories, add `export HOME="$SANDBOX/home"`; the Agents section then reflects the sandbox rather than your machine.

To test the packaged install, including `postinstall`, install the tarball into a temporary prefix so the global install stays untouched:

```bash
npm pack
npm install -g --prefix "$SANDBOX/npm" ./hqd-toolkits-*.tgz
"$SANDBOX/npm/bin/hqd-toolkits" --help
```

Clean up by closing the shell, or with `rm -rf "$SANDBOX"` followed by `unset HQD_HOME XDG_DATA_HOME SANDBOX` and `unalias hqd-dev`.

### Tests

```bash
node --test test/knowledge-manager.test.js   # one suite
npm test                                     # all unit tests and the package smoke check
npm pack --dry-run                           # list the files that would be published
```

The package smoke check is also run automatically before packaging.

### Releasing

See [docs/releasing.md](docs/releasing.md) (in Vietnamese) for how to check, stage, and publish a version.

## License

[MIT](LICENSE)
