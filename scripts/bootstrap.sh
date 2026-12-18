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
step "1/9 — Xcode Command Line Tools"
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
step "2/9 — Homebrew"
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
info "Installing age, chezmoi, git, gh..."
brew install age chezmoi git gh 2>/dev/null || true

# =============================================================================
step "3/9 — Chezmoi: apply dotfiles + encrypted credentials"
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
step "4/9 — Brewfile (full package set)"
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
step "5/9 — Development toolchain"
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
step "6/9 — OrbStack (Docker)"
# =============================================================================

if [[ -d "/Applications/OrbStack.app" ]]; then
    ok "OrbStack already installed"
else
    info "Installing OrbStack..."
    brew install --cask orbstack 2>/dev/null || true
    if [[ -d "/Applications/OrbStack.app" ]]; then
        ok "OrbStack installed — open it to complete Docker setup"
    else
        warn "OrbStack install failed — install manually from orbstack.dev"
    fi
fi

# Make sure docker CLI is available (OrbStack provides it)
if need docker; then
    ok "Docker CLI available"
else
    warn "Docker CLI not found — open OrbStack.app first, then re-run"
fi

# =============================================================================
step "7/9 — Hermes Agent"
# =============================================================================

if need hermes; then
    ok "Hermes already installed ($(hermes --version 2>/dev/null || echo 'unknown version'))"
else
    info "Installing Hermes Agent..."
    curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash || true
    if [[ -f "$HOME/.local/bin/hermes" ]]; then
        ok "Hermes installed"
    else
        warn "Hermes install failed — install manually"
    fi
fi

# =============================================================================
step "8/9 — SuperPlane"
# =============================================================================

info "SuperPlane requires a Linux VM with Docker Compose."
info "Setting up an OrbStack Linux machine for SuperPlane..."

if need docker && docker info &>/dev/null 2>&1; then
    # Create an OrbStack Linux VM for SuperPlane if not exists
    if command -v orb &>/dev/null; then
        if orb list 2>/dev/null | grep -q superplane; then
            ok "OrbStack 'superplane' machine already exists"
        else
            info "Creating OrbStack Ubuntu machine 'superplane'..."
            orb create ubuntu superplane 2>/dev/null || true
            ok "Created 'superplane' Linux machine"
        fi

        info "Installing SuperPlane ${SUPERPLANE_VERSION} inside the Linux VM..."
        orb run -m superplane bash -c "
            set -e
            # Install Docker if needed
            if ! command -v docker &>/dev/null; then
                curl -fsSL https://get.docker.com | sh
                sudo usermod -aG docker \$USER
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
        " 2>/dev/null && ok "SuperPlane downloaded in OrbStack VM" \
                       || warn "SuperPlane download failed — set up manually"

        echo ""
        info "To finish SuperPlane setup, run:"
        echo "  orb shell superplane"
        echo "  cd ~/superplane && ./install.sh"
        echo ""
        info "Then open https://superplane.local/setup to create the owner account."
    else
        warn "OrbStack CLI (orb) not found — open OrbStack.app first"
    fi
else
    warn "Docker not running — open OrbStack.app, then re-run this script"
fi

# =============================================================================
step "9/9 — Final checks & manual steps"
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
           starship bat lsd diff-so-fancy direnv docker hermes; do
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
echo "  5. Open OrbStack.app                   # Complete Docker setup"
echo "  6. orb shell superplane                # Finish SuperPlane install:"
echo "     cd ~/superplane && ./install.sh"
echo "  7. Open a new terminal                 # Pick up the new shell config"
echo ""
printf "${GREEN}${BOLD}✅ Bootstrap complete!${NC}\n"
