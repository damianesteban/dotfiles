#!/usr/bin/env bash
# ============================================================================
# bootstrap.sh — Day-zero setup for a Mac mini coding-agent runner
# ============================================================================
#
# Usage (from a brand-new Mac):
#
#   1. Transfer the age key to the machine first:
#      mkdir -p ~/.config/chezmoi
#      cp /Volumes/USB/key.txt ~/.config/chezmoi/key.txt  # or AirDrop
#
#   2. Run this script:
#      curl -fsSL https://raw.githubusercontent.com/damianesteban/dotfiles/main/scripts/bootstrap.sh | bash
#
#   Or clone and run locally:
#      git clone https://github.com/damianesteban/dotfiles.git /tmp/dotfiles
#      bash /tmp/dotfiles/scripts/bootstrap.sh
#
# The script is idempotent — safe to re-run after a failure.
# ============================================================================
set -euo pipefail

# --- Colors & helpers --------------------------------------------------------
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
BLUE='\033[0;34m'; BOLD='\033[1m'; NC='\033[0m'

info()  { printf "${BLUE}▸${NC} %s\n" "$*"; }
ok()    { printf "${GREEN}✔${NC} %s\n" "$*"; }
warn()  { printf "${YELLOW}⚠${NC} %s\n" "$*"; }
fail()  { printf "${RED}✘${NC} %s\n" "$*"; exit 1; }
step()  { printf "\n${BOLD}━━━ %s ━━━${NC}\n" "$*"; }
need()  { command -v "$1" &>/dev/null; }

DOTFILES_REPO="damianesteban"
SUPERPLANE_VERSION="v1.1.1"
TAILSCALE_MAS_ID="1475387142"

# =============================================================================
step "Pre-flight checks"
# =============================================================================

[[ "$(uname)" == "Darwin" ]] || fail "This script is for macOS only."
[[ "$(uname -m)" == "arm64" ]] || warn "Expected Apple Silicon (arm64), got $(uname -m)"

if [[ ! -f "$HOME/.config/chezmoi/key.txt" ]]; then
    fail "Age decryption key not found at ~/.config/chezmoi/key.txt
    Copy it from your existing machine first:
      mkdir -p ~/.config/chezmoi
      cp /path/to/key.txt ~/.config/chezmoi/key.txt"
fi
chmod 600 "$HOME/.config/chezmoi/key.txt"
ok "Age key found"

# =============================================================================
step "1/11 — Xcode Command Line Tools"
# =============================================================================

if xcode-select -p &>/dev/null; then
    ok "Already installed"
else
    info "Installing Xcode Command Line Tools (this can take a few minutes)..."
    xcode-select --install 2>/dev/null || true
    # Wait for the install to finish
    until xcode-select -p &>/dev/null; do
        sleep 5
    done
    ok "Installed"
fi

# =============================================================================
step "2/11 — Homebrew"
# =============================================================================

if need brew; then
    ok "Already installed"
else
    info "Installing Homebrew..."
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
fi
eval "$(/opt/homebrew/bin/brew shellenv)"
ok "Homebrew ready ($(brew --version | head -1))"

# --- Install essentials before chezmoi apply ---
info "Installing age, chezmoi, git, gh, mas..."
brew install age chezmoi git gh mas 2>/dev/null || true

# =============================================================================
step "3/11 — Chezmoi: apply dotfiles + encrypted credentials"
# =============================================================================

if [[ -d "$HOME/.local/share/chezmoi" ]]; then
    info "Updating existing chezmoi source..."
    chezmoi update --apply=false 2>/dev/null || true
else
    info "Cloning dotfiles from github.com/${DOTFILES_REPO}/dotfiles..."
    chezmoi init "$DOTFILES_REPO" 2>/dev/null
fi

info "Applying dotfiles (decrypting credentials with age)..."
chezmoi apply --force 2>&1 | grep -v '^age: warning' || true
ok "Dotfiles applied — shell configs, SSH key, GPG key, secrets in place"

# Verify critical files landed
[[ -f "$HOME/.ssh/id_ed25519" ]]  && ok "SSH key decrypted" || warn "SSH key missing"
[[ -f "$HOME/.secrets.env" ]]     && ok "Secrets env decrypted" || warn "Secrets env missing"
[[ -f "$HOME/.hermes/.env" ]]     && ok "Hermes env decrypted" || warn "Hermes env missing"

# =============================================================================
step "4/11 — Brewfile (full package set)"
# =============================================================================

BREWFILE="$HOME/.local/share/chezmoi/Brewfile"
if [[ -f "$BREWFILE" ]]; then
    info "Installing $(wc -l < "$BREWFILE" | tr -d ' ') Brewfile entries (this takes a while on a fresh machine)..."
    brew bundle --file="$BREWFILE" --no-lock 2>&1 | tail -5 || true
    ok "Brewfile done"
else
    warn "No Brewfile found, skipping"
fi

# =============================================================================
step "5/11 — Development toolchain"
# =============================================================================

# --- GPG ---
info "Importing GPG keys..."
CHEZMOI_SRC="$(chezmoi source-path)"
if [[ -f "$CHEZMOI_SRC/private_dot_gnupg/public_key.asc" ]]; then
    gpg --import "$CHEZMOI_SRC/private_dot_gnupg/public_key.asc" 2>/dev/null || true
fi
if [[ -f "$CHEZMOI_SRC/private_dot_gnupg/encrypted_private_key.asc.age" ]]; then
    age -d -i "$HOME/.config/chezmoi/key.txt" \
        "$CHEZMOI_SRC/private_dot_gnupg/encrypted_private_key.asc.age" \
        | gpg --import 2>/dev/null || true
fi
if [[ -f "$CHEZMOI_SRC/private_dot_gnupg/ownertrust.txt" ]]; then
    gpg --import-ownertrust "$CHEZMOI_SRC/private_dot_gnupg/ownertrust.txt" 2>/dev/null || true
fi
ok "GPG key 3F51165EF242D4B2 imported"

# --- SSH agent ---
info "Adding SSH key to agent..."
mkdir -p ~/.ssh && chmod 700 ~/.ssh
[[ -f ~/.ssh/id_ed25519 ]] && chmod 600 ~/.ssh/id_ed25519
eval "$(ssh-agent -s)" 2>/dev/null
ssh-add ~/.ssh/id_ed25519 2>/dev/null || true
ok "SSH agent configured"

# --- Zplug ---
if [[ ! -d "$HOME/.zplug" ]]; then
    info "Installing zplug..."
    git clone https://github.com/zplug/zplug "$HOME/.zplug"
    ok "zplug installed"
else
    ok "zplug present"
fi

# --- Volta (Node) ---
if [[ ! -d "$HOME/.volta" ]]; then
    info "Installing Volta..."
    curl -fsSL https://get.volta.sh | bash -s -- --skip-setup
    ok "Volta installed"
else
    ok "Volta present"
fi

# --- Bun ---
if ! need bun; then
    info "Installing Bun..."
    curl -fsSL https://bun.sh/install | bash || true
fi
ok "Bun ready"

# --- Rust ---
if [[ ! -d "$HOME/.cargo" ]]; then
    info "Installing Rust..."
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
    ok "Rust installed"
else
    ok "Rust present"
fi

# --- mise ---
need mise || { info "Installing mise..."; brew install mise; }
ok "mise ready"

# --- Standalone tools (may already be in Brewfile) ---
for tool in bat lsd starship diff-so-fancy atuin direnv rbenv jq; do
    need "$tool" || brew install "$tool" 2>/dev/null || true
done
ok "Shell tools ready (bat, lsd, starship, atuin, direnv, etc.)"

# =============================================================================
step "6/11 — Docker Desktop + Lima"
# =============================================================================

# --- Docker Desktop ---
if [[ -d "/Applications/Docker.app" ]]; then
    ok "Docker Desktop already installed"
else
    info "Installing Docker Desktop..."
    brew install --cask docker 2>/dev/null || true
    if [[ -d "/Applications/Docker.app" ]]; then
        ok "Docker Desktop installed — open it to complete setup"
    else
        warn "Docker Desktop install failed — download from docker.com/products/docker-desktop"
    fi
fi

if need docker; then
    ok "Docker CLI available"
else
    warn "Docker CLI not found — open Docker Desktop first, then re-run"
fi

# --- Lima ---
if need limactl; then
    ok "Lima already installed ($(limactl --version 2>/dev/null || echo 'unknown'))"
else
    info "Installing Lima..."
    brew install lima 2>/dev/null || true
    if need limactl; then
        ok "Lima installed"
    else
        warn "Lima install failed"
    fi
fi

# =============================================================================
step "7/11 — Tailscale"
# =============================================================================

if [[ -d "/Applications/Tailscale.app" ]]; then
    ok "Tailscale already installed"
else
    info "Installing Tailscale from Mac App Store..."
    mas install "$TAILSCALE_MAS_ID" 2>/dev/null || true
    if [[ -d "/Applications/Tailscale.app" ]]; then
        ok "Tailscale installed — open it to sign in"
    else
        warn "Tailscale install failed — install from App Store (search 'Tailscale')"
    fi
fi

# =============================================================================
step "8/11 — Coding agents"
# =============================================================================

# --- Hermes Agent ---
if need hermes; then
    ok "Hermes already installed ($(hermes --version 2>/dev/null || echo 'unknown'))"
else
    info "Installing Hermes Agent..."
    curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash || true
    [[ -f "$HOME/.local/bin/hermes" ]] && ok "Hermes installed" || warn "Hermes install failed"
fi

# --- Tern ---
if need tern; then
    ok "Tern already installed"
else
    info "Installing Tern..."
    curl -fsSL https://tern.sh/install | bash || true
    [[ -f "$HOME/.local/bin/tern" ]] && ok "Tern installed" || warn "Tern install failed — visit https://tern.sh"
fi

# --- OMP (Oh My Pi) ---
if need omp; then
    ok "OMP already installed ($(omp --version 2>/dev/null | head -1 || echo 'unknown'))"
else
    info "Installing OMP..."
    # OMP is a bun package
    if need bun; then
        bun install -g @anthropic-ai/omp 2>/dev/null || \
        bun install -g omp 2>/dev/null || true
    fi
    # Fallback: direct install if bun method fails
    if ! need omp; then
        curl -fsSL https://omp.sh/install | bash 2>/dev/null || true
    fi
    need omp && ok "OMP installed" || warn "OMP install failed — visit https://omp.sh"
fi

# --- OpenCode ---
if need opencode; then
    ok "OpenCode already installed"
else
    info "Installing OpenCode..."
    curl -fsSL https://opencode.ai/install | bash || true
    [[ -f "$HOME/.opencode/bin/opencode" ]] && ok "OpenCode installed" || warn "OpenCode install failed — visit https://opencode.ai"
fi

# --- Claude Code ---
if need claude; then
    ok "Claude Code already installed ($(claude --version 2>/dev/null || echo 'unknown'))"
else
    info "Installing Claude Code..."
    curl -fsSL https://claude.ai/install.sh | bash || true
    [[ -f "$HOME/.local/bin/claude" ]] && ok "Claude Code installed" || warn "Claude Code install failed"
fi

# --- Codex (OpenAI) ---
if need codex; then
    ok "Codex already installed"
else
    info "Installing Codex..."
    brew install codex 2>/dev/null || true
    need codex && ok "Codex installed" || warn "Codex install failed — brew install codex"
fi

# =============================================================================
step "9/11 — SuperPlane"
# =============================================================================

info "SuperPlane requires a Linux VM with Docker Compose."
info "Setting up a Lima VM for SuperPlane..."

if need limactl; then
    if limactl list 2>/dev/null | grep -q superplane; then
        ok "Lima 'superplane' VM already exists"
    else
        info "Creating Lima Ubuntu VM 'superplane'..."
        limactl create --name=superplane --vm-type=vz --mount-type=virtiofs \
            --cpus=4 --memory=8 --disk=60 \
            template://ubuntu 2>/dev/null || true
        limactl start superplane 2>/dev/null || true
        ok "Created 'superplane' Lima VM"
    fi

    if limactl list 2>/dev/null | grep superplane | grep -q Running; then
        info "Installing SuperPlane ${SUPERPLANE_VERSION} inside the Lima VM..."
        limactl shell superplane bash -c "
            set -e
            # Install Docker if needed
            if ! command -v docker &>/dev/null; then
                curl -fsSL https://get.docker.com | sh
                sudo usermod -aG docker \$USER
                echo 'Docker installed — you may need to log out and back in for group membership'
            fi

            # Download SuperPlane
            if [ ! -d ~/superplane ]; then
                cd ~
                curl -fsSL -o superplane-single-host.tar.gz \\
                    'https://github.com/superplanehq/superplane/releases/download/${SUPERPLANE_VERSION}/superplane-single-host.tar.gz'
                tar -xzf superplane-single-host.tar.gz
                rm superplane-single-host.tar.gz
                echo 'SuperPlane ${SUPERPLANE_VERSION} downloaded to ~/superplane'
            else
                echo 'SuperPlane directory already exists'
            fi
        " 2>/dev/null && ok "SuperPlane downloaded in Lima VM" \
                       || warn "SuperPlane download failed — set up manually"

        echo ""
        info "To finish SuperPlane setup, run:"
        echo "  limactl shell superplane"
        echo "  cd ~/superplane && ./install.sh"
        echo ""
        info "Then open the SuperPlane URL shown by the installer to create the owner account."
    else
        warn "Lima VM 'superplane' not running — start with: limactl start superplane"
    fi
else
    warn "Lima not installed — install with: brew install lima"
fi

# =============================================================================
step "10/11 — Verify PATH"
# =============================================================================

# Ensure ~/.local/bin and tool dirs are on PATH for this session
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.bun/bin:$HOME/.volta/bin:$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
ok "PATH updated for verification"

# =============================================================================
step "11/11 — Final checks"
# =============================================================================

echo ""
printf "${BOLD}Credential status:${NC}\n"
[[ -f ~/.ssh/id_ed25519 ]]                     && ok "SSH key" || warn "SSH key MISSING"
gpg --list-secret-keys 3F51165EF242D4B2 &>/dev/null \
                                                && ok "GPG signing key" || warn "GPG key MISSING"
[[ -f ~/.secrets.env ]]                         && ok "Terraform/GitHub/Datadog secrets" || warn "Secrets MISSING"
[[ -f ~/.hermes/.env ]]                         && ok "Hermes API keys" || warn "Hermes env MISSING"
[[ -f ~/.config/neonctl/credentials.json ]]     && ok "Neon credentials" || warn "Neon creds MISSING"
[[ -f ~/.docker/config.json ]]                  && ok "Docker registry auth" || warn "Docker auth MISSING"
[[ -f ~/.aws/config ]]                          && ok "AWS SSO profiles" || warn "AWS config MISSING"
gh auth status &>/dev/null 2>&1                 && ok "GitHub CLI authenticated" || warn "GitHub CLI NOT authenticated"

echo ""
printf "${BOLD}Tool status:${NC}\n"
for cmd in brew git gh chezmoi age gpg node pnpm rustc go mise atuin \
           starship bat lsd diff-so-fancy direnv docker limactl bun \
           hermes tern omp opencode claude codex; do
    if need "$cmd"; then
        ok "$cmd"
    else
        warn "$cmd not found"
    fi
done

echo ""
printf "${BOLD}${YELLOW}Manual steps remaining:${NC}\n"
echo ""
echo "  1. gh auth login                       # GitHub CLI authentication"
echo "  2. aws sso login --sso-session eddi    # AWS SSO (if using Eddi infra)"
echo "  3. atuin login                         # Shell history sync"
echo "  4. gpg --edit-key 3F51165EF242D4B2     # Set ultimate trust (trust → 5)"
echo "  5. Open Docker Desktop                 # Complete Docker setup"
echo "  6. Open Tailscale                      # Sign in to your tailnet"
echo "  7. limactl shell superplane            # Finish SuperPlane install:"
echo "     cd ~/superplane && ./install.sh"
echo "  8. Open a new terminal                 # Pick up the new shell config"
echo ""
printf "${GREEN}${BOLD}✅ Bootstrap complete!${NC}\n"
