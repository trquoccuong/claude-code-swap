# cc-swap (ccs)

Simple swap for Claude Code profiles. Switch between multiple accounts/configs by swapping `~/.claude` via symlinks.

## Install

```bash
npm install -g cc-swap
```

## Usage

Just run `ccs`:

```
$ ccs
   PROFILE    SIZE  TODAY  TOTAL  LAST USED
   ─────────  ────  ─────  ─────  ────────────
   personal   738M  -      1.2M   2h ago
❯* work       743M  52.3k  1.6M   just now    user@company.com (Acme)
  ↑/↓ navigate  Enter switch  a add  d del  s shared:off  q quit
```

`*` marks the active profile, `❯` marks the cursor.

Interactive keys:

| Key | Action |
|---|---|
| **↑/↓** or **j/k** | Navigate |
| **Enter** | Switch to selected profile (confirm y/n) |
| **a** | Add new profile |
| **d** | Delete selected profile (confirm y/n) |
| **s** | Toggle shared sessions on/off (confirm y/n) |
| **q** / **Esc** | Quit |

### Other commands

```
ccs add <name>        Save current ~/.claude as a new profile
ccs use <name>        Switch to a profile
ccs rm <name>         Remove a profile
ccs current           Show active profile
ccs share [on|off]    Toggle shared sessions across profiles (no arg shows status)
ccs update            Update Claude Code to latest version
ccs help              Show help
```

## Shared sessions

By default each profile keeps its own session history (the `projects/` directory).
Turn on shared sessions to make every profile read and write the same session
data, so your conversation history follows you across profile switches:

```bash
ccs share on     # all profiles share session data
ccs share off    # each profile gets its own copy back
ccs share        # show current status
```

Under the hood, each profile's `projects/` directory is symlinked to a shared
`~/.claude-code-swap/shared/projects/`. Existing sessions are merged in when you
enable it and copied back to each profile when you disable it.

## How it works

- Profiles are stored in `~/.claude-code-swap/profiles/<name>/`
- `~/.claude` becomes a symlink pointing to the active profile
- First run automatically migrates your existing `~/.claude` to a "default" profile

## Quick start

```bash
# Save your current config as "personal"
ccs add personal

# Add a work profile and switch to it
ccs add work
ccs use work

# Or just run ccs and pick interactively
ccs
```

## Notes

- On macOS, OAuth tokens are stored in Keychain per-app. After switching profiles, run `/logout` then `/login` in Claude Code.
- API key auth works seamlessly across profile switches.
- Warns you when Claude Code is outdated. Run `ccs update` to update.

## License

MIT
