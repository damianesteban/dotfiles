# Damian Esteban's Dotfiles

Managed with [chezmoi](https://www.chezmoi.io/) + [age](https://age-encryption.org/) encryption. macOS (Apple Silicon).

## Quick Start (new Mac mini)

```bash
# 1. Copy the age decryption key from a trusted source FIRST
mkdir -p ~/.config/chezmoi
# Transfer key.txt securely (AirDrop, USB, etc.)
cp /path/to/key.txt ~/.config/chezmoi/key.txt
chmod 600 ~/.config/chezmoi/key.txt

# 2. Run the bootstrap script (installs everything + SuperPlane)
curl -fsSL https://raw.githubusercontent.com/damianesteban/dotfiles/main/scripts/bootstrap.sh | bash
```

Or step by step:
```bash
# Just dotfiles (no SuperPlane)
sh -c "$(curl -fsLS get.chezmoi.io)" -- init --apply damianesteban
```

## What's Included

### Shell & Terminal
| File | Description |
|------|-------------|
| `dot_zshrc.tmpl` | Zsh config (zplug, starship, zsh-vi-mode, atuin, direnv, mise) — secrets sourced from `~/.secrets.env` |
| `dot_zprofile` | Homebrew, OrbStack, Volta, Hermes PATH |
| `dot_zshenv` | Cargo, Volta |
| `dot_bashrc` / `dot_bash_profile` | Bash fallback config |
| `dot_config/starship.toml` | Gruvbox Dark prompt theme |
| `dot_config/tmux/` | oh-my-tmux config + local overrides |
| `dot_config/atuin/` | Shell history sync config |

### Development
| File | Description |
|------|-------------|
| `dot_gitconfig` | GPG signing, diff-so-fancy, gh credential helper |
| `dot_tool-versions` | Node 26.13, pnpm 10.17 |
| `dot_npmrc.tmpl` | TipTap Pro registry (templated, token from secrets) |
| `dot_config/mise/` | Node + Terraform versions |
| `dot_config/nvim/` | LazyVim Neovim config |
| `dot_config/zed/` | Zed editor settings |
| `dot_config/gh/` | GitHub CLI config |
| `dot_aws/` | AWS SSO profiles (management, tooling, dev, staging, prod) |

### Encrypted Credentials (age)
| File | Contains |
|------|----------|
| `encrypted_private_dot_secrets.env.age` | TF_VAR_*, GITHUB_PAT, TIPTAP_PRO_TOKEN |
| `dot_ssh/encrypted_private_id_ed25519.age` | SSH private key |
| `private_dot_gnupg/encrypted_private_key.asc.age` | GPG signing key (3F51165EF242D4B2) |
| `private_dot_hermes/encrypted_private_dot_env.age` | Hermes agent API keys (OPENAI_API_KEY, etc.) |
| `dot_config/neonctl/encrypted_*.age` | Neon database OAuth tokens |
| `dot_docker/encrypted_*.age` | Docker registry auth |

### Other
| File | Description |
|------|-------------|
| `Brewfile` | 442 Homebrew packages/casks |
| `damianesteban.code-profile` | VS Code Insiders profile export |
| `cursor/` | Cursor editor settings and extensions |

## Security

- All secrets stored as **age-encrypted** files (`.age` suffix)
- The age identity key (`~/.config/chezmoi/key.txt`) is **NOT** in this repo
- Transfer it via AirDrop, USB drive, or another secure channel to new machines
- `.zshrc` sources `~/.secrets.env` for Terraform/GitHub/Datadog env vars
- `.npmrc` uses chezmoi template for TipTap token
- GPG key (3F51165EF242D4B2) is exported encrypted for git commit signing

## Post-Bootstrap Manual Steps

1. `gh auth login` — GitHub CLI auth
2. `aws sso login --sso-session eddi` — AWS SSO
3. `atuin login` — Shell history sync
4. `gpg --edit-key 3F51165EF242D4B2` → `trust` → `5` — Set ultimate trust
5. Install Tailscale from App Store
6. Install SuperPlane

## Agent Runner Notes

This setup is designed for a **SuperPlane coding agent runner** Mac mini:
- **Coding agents**: Hermes, Tern, OMP, OpenCode, Claude Code, Codex
- **Containers**: Docker Desktop + Lima (SuperPlane runs in a Lima Ubuntu VM)
- **Networking**: Tailscale (installed from Mac App Store via `mas`)
- OPENAI_API_KEY in encrypted Hermes `.env`
- AWS profiles use SSO (`aws sso login` once per session)
- GPG signing enabled for all git commits
- Node 26.13 + pnpm via mise/Volta

### SuperPlane Deployment

See [`docs/superplane-mac-mini.md`](docs/superplane-mac-mini.md) for the full guide:
- VM sizing by Mac mini RAM (16 GB → 1 runner, 32 GB → 2, 64 GB → 3)
- Launchd agent for auto-starting the VM after Mac reboot
- Hostname setup, HTTPS with Caddy, Cloudflare Tunnel for CGNAT
- K3s alternative (ServiceLB + Traefik + cert-manager) if Kubernetes is a goal

## Keeping It Up to Date

```bash
# Sync live configs back into chezmoi source
chezmoi re-add

# Or manually update and push
cd ~/.local/share/chezmoi
brew bundle dump --file=Brewfile --force
git add -A && git commit -m "sync dotfiles $(date +%Y-%m-%d)" && git push
```

## Tools & Stack

- **Shell**: zsh + starship + zplug + atuin (shell history sync)
- **Editor**: Cursor, VS Code Insiders, Neovim (LazyVim), Zed
- **Terminal**: Warp + tmux (oh-my-tmux)
- **Git**: diff-so-fancy, gh CLI, GPG signed commits
- **Languages**: TypeScript/Node (pnpm, bun, deno), Rust, Go, Python, Ruby (rbenv), Haskell (ghcup)
- **Databases**: PostgreSQL 16/17, Redis, Supabase, DuckDB, SQLite
- **Containers**: Docker Desktop, Lima
- **AI/Agents**: Hermes, Tern, OMP, OpenCode, Claude Code, Codex, Ollama
- **macOS**: Raycast, Keyboard Maestro, Bartender, Setapp, Karabiner-Elements, Tailscale
