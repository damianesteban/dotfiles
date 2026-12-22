# Mac mini AI engineering server — end-to-end setup runbook

**For Damian / Eddi · 19 December 2026**  
Target: Apple Silicon, 32 GB unified memory, macOS host, two persistent sandbox-like Linux development VMs, optional third agent, and self-hosted SuperPlane.

## 0. Read this first

This is a fresh-machine runbook, not a script to execute on your existing MacBook. Commands are labeled **Mini**, **Guest**, or **MacBook**. Every sample domain, account and repository must be replaced with approved Eddi values. Never paste secrets into this file or commit configuration containing secrets. No command here requires production AWS access.

**Version notes:** I inspected the actual SuperPlane `v1.1.1` single-host tarball and its tagged source, including `install.sh`, `docker-compose.yml`, `Caddyfile`, runner config and HTTPS redirect middleware. The tunnel recipe below is based on these files, not a guessed installer flag. I also checked the Tern executable installed on your MacBook: **Stencil Tern 0.9.58 (c20453c)**. Its built-in `tern docs guide/remote` describes SSH bootstrapping, UDP 8376, a relay fallback and mobile pairing. This is not the same command interface as the unrelated Tern documentation at tern.build referenced in the earlier overview. Use the installed application's help and matching release, rather than installing an unrelated package. OMP was reported as 19.8.3; match your existing agent versions. I have not run the full Linux stack, configured your Cloudflare account, or tested the new Mac mini. Treat the acceptance tests as mandatory.

## 1. Architecture and sizing

```
 MacBook Pro (Tern, SSH)       iPhone (Safari / Tern mobile)
          |                              |
          +-------- private Tailscale ---+   public HTTPS
                   |          |                     |
              coding-01    coding-02          Cloudflare edge
                   |          |                     |
                   |          |             outbound cloudflared
                   |          |                     |
                Linux VM   Linux VM           SuperPlane VM
                OMP/OC     OMP/OC             Caddy -> app
                Docker     Docker            Postgres/RabbitMQ
                Git repo   Git repo          Fleet Manager -> Docker runner
                   |          |                     |
                   +----------+--- GitHub / Linear -+

       All three VMs run on macOS + Lima + Apple Virtualization.framework.
```

| Role | VM | vCPU | Memory (GiB) | Virtual disk (GiB) |
|---|---|---:|---:|---:|
| Software factory | superplane | 4 | 10 | 100 |
| Primary coding | coding-01 | 4 | 6 | 80–100 |
| Independent coding | coding-02 | 4 | 6 | 80–100 |
| Optional lightweight coding | coding-03 | 2 | 4 | 60 |
| macOS reserve | host | — | ~6 | — |

The normal two-coding-VM allocation is 22 GiB for guests and about 10 GiB left for macOS and headroom. Start with one SuperPlane runner (8 GB configured runner memory, 2 vCPU); the core app, PostgreSQL and RabbitMQ need additional memory. 10 GiB is a starting experiment, not a guarantee. Increase SuperPlane to 12 GiB if needed and pause another VM. A third persistent coding VM would leave little headroom under concurrent peak load. Prefer a third lightweight worktree inside an existing VM or start the third VM while one of the others is stopped. Don't oversubscribe memory based on the fact that idle VMs appear cheap.

Storage: 512 GB minimum recommended, 1 TB preferred. Virtual disks may grow over time and Docker images, caches and backups consume real storage. On 256 GB hardware use an approved encrypted external SSD, or reduce allocations and keep the third VM stopped. Make backups off the mini, not just on another partition.

**Important distinctions:** Git worktrees prevent checkout conflicts; a VM provides a separate kernel and filesystem. Docker Engine runs inside each VM and an agent with access to its Docker socket can effectively control that guest. Guest isolation does not automatically imply egress isolation, or protect credentials deliberately given to the agent. The Tailscale policy is additive and only governs tailnet traffic, not all possible LAN or Internet traffic. Use least privilege, deny direct production access and verify the host is not exposing privileged local services to guests.

### Naming and prerequisites

Before beginning, record:

| Variable | Example |
|---|---|
| Mini name | eddi-agent-mini |
| Linux guest login | discover with `id -un` |
| Tailnet hostnames | eddi-coding-01, eddi-coding-02, eddi-superplane |
| Public DNS hostname | superplane.example.com |
| GitHub repository | EDDI_ORG/REPOSITORY |
| Company identity | approved GitHub, Linear, Cloudflare and Tailscale accounts |
| Toolchain versions | from existing MacBook and repository lockfiles |

You need access to a Cloudflare-managed DNS zone, permission to manage a dedicated GitHub App and install it on a selected repo, a Linear admin to authorize webhooks, approved AI provider credentials, and a company-approved device/secrets policy. Use a test repo/workspace first. No public router port forwarding is required.

## 2. Prepare macOS (Mini)

1. Boot and enroll the Mac in your company's MDM; enable FileVault and install supported macOS security updates. Use a dedicated operator account to own Lima; agents run in Linux, not under this macOS account.
2. Connect Ethernet, power and optionally a UPS. In System Settings > Energy, prevent automatic system sleep and enable automatic restart after a power failure if available. Keep the display free to sleep.
3. Set the computer name in System Settings > General > About. Enable Remote Login only if needed for host administration, restricted to the operator account. Never forward port 22 from your router.
4. Install Homebrew following https://brew.sh and use the Apple Silicon prefix it prints. Then install Lima:

```bash
brew install lima
limactl --version
limactl create --help
limactl autostart --help
uname -m
sysctl -n hw.memsize
pmset -g custom
df -h "$HOME"
```

Expect `arm64`. Use a current Lima version (2.2+ for boot autostart). Optional: install the approved Tailscale macOS client for operator access; leave the VMs independently registered so they don't depend on a macOS GUI VPN session. Test the macOS VPN after reboot — its availability before login varies by distribution and configuration.

If using an external SSD, format it with a company-approved encrypted APFS volume and ensure it is mounted before guest startup. Lima's `LIMA_HOME` overrides its storage location; set it consistently for all administrative commands and boot services. Do not migrate VM directories while the VMs are running. For predictable boot behavior I recommend initially keeping VM disks on the internal SSD.

**Checkpoint:** operator can log in, update software, and confirm free space. FileVault is a security control; do not turn it off to achieve unattended reboot. A cold boot may require physical unlock. Test both normal restarts and the actual recovery procedure before relying on the server remotely.

## 3. Create the VMs (Mini)

Use plain mode at creation to disable automatic mounts, dynamic port forwarding and bundled containerd; Linux will run its own Docker daemon. The commands below use the official Ubuntu template. Record the Ubuntu release that was actually installed, and pin that release in your infrastructure repository after testing.

```bash
limactl start --name=superplane --vm-type=vz --plain \
  --cpus=4 --memory=10 --disk=100 template://ubuntu

limactl start --name=coding-01 --vm-type=vz --plain \
  --cpus=4 --memory=6 --disk=100 template://ubuntu

limactl start --name=coding-02 --vm-type=vz --plain \
  --cpus=4 --memory=6 --disk=100 template://ubuntu

limactl list
```

If the interactive create prompt appears, select the default/no-edit option; do not add host mounts. Plain mode is a creation-time choice. If your Lima version has different flags, consult `limactl start --help`; do not silently run a default template sharing your home directory. To create the optional third guest without starting it:

```bash
limactl create --name=coding-03 --vm-type=vz --plain \
  --cpus=2 --memory=4 --disk=60 template://ubuntu
```

Start it only when memory permits: `limactl start coding-03`.

Check each instance, replacing the name:

```bash
limactl shell coding-01
# From here on: Guest
id -un
printf 'HOME=%s\n' "$HOME"
uname -m
cat /etc/os-release
free -h
findmnt
ip addr
exit
```

Expect Ubuntu ARM64, a guest-native home directory, no `/Users/...` host filesystem mount, no automatic guest application forwarding. Use `limactl shell` as emergency management, including when Tailscale fails. Don't add macOS SSH keys or mount `~/.aws`, `~/.ssh`, the MacBook home directory or host Docker socket. Don't configure bridged networking or publish public SSH.

For persistent SuperPlane startup, use Lima's built-in feature:

```bash
limactl autostart enable superplane --condition=boot
# Optional after the system is stable:
# limactl autostart enable coding-01 --condition=boot
```

The registration can ask for the operator's sudo password once. Keep coding-02 and coding-03 on demand initially. Set the correct operator account if configuring boot as another user. A boot service needs access to the VM disk and any required encrypted storage.

## 4. Install baseline Linux dependencies and Docker (all Guests)

Run this in each VM separately, using `limactl shell NAME` on the Mini. It targets Ubuntu; the official Docker apt repository is used rather than Docker Desktop.

```bash
sudo apt-get update
sudo apt-get upgrade -y
sudo apt-get install -y ca-certificates curl git openssh-server \
  jq ripgrep unzip build-essential python3 tmux dnsutils rsync

sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<APT
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
APT
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$(id -un)"
exit
```

Reconnect into the guest so the new group membership applies; do not use a root shell for ordinary development.

```bash
docker version
docker compose version
docker run --rm hello-world
sudo systemctl status docker --no-pager
```

Docker group membership is effectively root-equivalent **inside the guest**. Don't give agents access to the Mini's Docker daemon or SuperPlane's Docker daemon. Consider an unprivileged agent account with rootless Docker for a more restrictive threat model, but first verify all Eddi development services and Compose behavior; the baseline is a dedicated guest with ordinary Docker Engine.

Docker logs should be bounded. On a fresh guest, create `/etc/docker/daemon.json` with the following (merge rather than overwrite if it already exists):

```json
{
  "log-driver": "json-file",
  "log-opts": {"max-size": "20m", "max-file": "3"}
}
```

Apply with `sudo systemctl restart docker` before running tasks. Existing containers need recreation to pick up new defaults. Never restart a daemon with active work without coordinating.

## 5. Configure private networking and SSH

### 5.1 Install Tailscale (each Guest)

Use your approved organization tailnet. Never use a reusable broad auth key shared between agents. Install from the official Linux installer (download and inspect before executing):

```bash
curl -fsSL https://tailscale.com/install.sh -o /tmp/install-tailscale.sh
less /tmp/install-tailscale.sh
sudo sh /tmp/install-tailscale.sh
sudo tailscale up --hostname=eddi-coding-01
```

Repeat with `eddi-coding-02`, `eddi-superplane` and eventually `eddi-coding-03`. Follow the printed login URL. In the admin console, approve/tag each device as appropriate, enable MagicDNS, and plan device key expiry for unattended guests. Install the Tailscale client on the MacBook and iPhone and authenticate to the same tailnet (or approved device-sharing configuration).

```bash
tailscale status
tailscale ip -4
sudo systemctl is-enabled tailscaled
```

### 5.2 Limit tailnet connectivity

The following is a **fragment** for the tailnet policy file. Merge with your organization's existing grants and tag owners. Replace the user email. Remove or narrow existing grants that already allow all devices to communicate, since matching allow rules are additive. Tag each coding VM as `tag:eddi-agent` and SuperPlane as `tag:eddi-factory`. Preserve access to existing unrelated services.

```json
{
  "tagOwners": {
    "tag:eddi-agent": ["autogroup:admin"],
    "tag:eddi-factory": ["autogroup:admin"]
  },
  "grants": [
    {
      "src": ["damian@example.com"],
      "dst": ["tag:eddi-agent"],
      "ip": ["tcp:22", "udp:8376"]
    },
    {
      "src": ["damian@example.com"],
      "dst": ["tag:eddi-factory"],
      "ip": ["tcp:22"]
    }
  ]
}
```

UDP 8376 is for the installed Stencil Tern remote service; SSH TCP 22 bootstraps the service. The policy intentionally gives no coding-VM-to-SuperPlane or coding-VM-to-coding-VM grants. Test from actual devices; a default broad policy would defeat this. For stricter controls, limit source to specific managed MacBook devices with your approved posture policy. No subnet router, exit node or Funnel is required.

### 5.3 Create separate SSH keys (MacBook)

```bash
ssh-keygen -t ed25519 -a 64 -f ~/.ssh/eddi-coding-01
ssh-keygen -t ed25519 -a 64 -f ~/.ssh/eddi-coding-02
ssh-keygen -t ed25519 -a 64 -f ~/.ssh/eddi-superplane
```

Use passphrases. Only move each `.pub` file to the Mini through an approved means. From the Mini append the corresponding public key inside the guest, for example:

```bash
# This assumes the *public* file is already at ~/keys/eddi-coding-01.pub on Mini.
limactl shell coding-01 bash -c \
  'umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys; chmod 600 ~/.ssh/authorized_keys' \
  < ~/keys/eddi-coding-01.pub
```

Do not overwrite Lima's SSH management key. Use a separate SSH key for GitHub or approved token auth; the MacBook-to-guest key is not the GitHub identity.

Verify the guest's server SHA256 fingerprint on the Mini using `limactl shell coding-01 sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Configure `~/.ssh/config` on the MacBook, replacing `GUEST_USER` with the actual `id -un` from the guest:

```sshconfig
Host eddi-coding-01
    HostName eddi-coding-01
    User GUEST_USER
    IdentityFile ~/.ssh/eddi-coding-01
    IdentitiesOnly yes
    ForwardAgent no
    ServerAliveInterval 60

Host eddi-coding-02
    HostName eddi-coding-02
    User GUEST_USER
    IdentityFile ~/.ssh/eddi-coding-02
    IdentitiesOnly yes
    ForwardAgent no
    ServerAliveInterval 60

Host eddi-superplane
    HostName eddi-superplane
    User GUEST_USER
    IdentityFile ~/.ssh/eddi-superplane
    IdentitiesOnly yes
    ForwardAgent no
    ServerAliveInterval 60
```

```bash
ssh eddi-coding-01 'hostname; id; uname -m'
ssh eddi-coding-02 'hostname; id; uname -m'
ssh eddi-superplane 'hostname; id; uname -m'
```

On each guest, after confirming key-based login, configure an sshd drop-in in `/etc/ssh/sshd_config.d/` (check effective options with `sudo sshd -T`):

```text
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
```

Run `sudo sshd -t`, then `sudo systemctl reload ssh`. Keep an existing session and the Mini's `limactl shell` available for recovery. Do not disable forwarding in sshd if you want SSH browser previews; limit exposure by using loopback binds. Tern's service has its own authentication and should be verified separately.

## 6. Build the coding environment (coding-01 and coding-02)

### 6.1 Locate the actual project toolchain

Record from the MacBook or repo: `node --version`, `npm --version`, `pnpm --version` or `yarn --version`, `omp --version`, `opencode --version`, `tern --version`. Look at `.node-version`, `.nvmrc`, `.tool-versions`, `package.json` engines and `packageManager`, and lockfile. Run the commands below only after matching project versions; do not assume Eddi uses a particular Node version or package manager.

Install a version manager or approved Node ARM64 distribution inside the guest, set the repo's pinned Node and package manager versions, and ensure these executables are on the PATH of interactive and noninteractive sessions. For example, if the repository uses mise, install it following https://mise.jdx.dev/getting-started.html and run `mise install` in the repo. If it uses a pinned Node binary, use that instead. Set `PATH` in the appropriate guest shell startup file, not just in a single terminal.

Install GitHub CLI using https://github.com/cli/cli/blob/trunk/docs/install_linux.md, then login using an approved identity and selected repository access:

```bash
gh auth login --hostname github.com --web --git-protocol https
gh auth setup-git
gh auth status
```

Authenticate via the printed device flow. `gh auth login` may store a credential in a file on headless Linux; check storage behavior and company policy. For stronger agent separation, provision a scoped GitHub App installation token workflow or dedicated repo-scoped credentials per guest. Don't copy your personal unrestricted credential or forward your MacBook's SSH agent. Use branch protection, required PR reviews and no bypass permissions. Store the Git credentials outside the repo.

```bash
mkdir -p ~/src ~/worktrees
gh repo clone EDDI_ORG/REPOSITORY ~/src/eddi
cd ~/src/eddi
git remote -v
git status
# Set real author values for approved commits:
git config user.name 'Damian Esteban'
git config user.email 'YOUR_APPROVED_GIT_EMAIL'
```

### 6.2 Install coding agents

For Oh My Pi, its upstream installer is currently `https://omp.sh/install` and accepts a pinned binary release. Use the version you validated locally. Inspect the script before running it; example:

```bash
curl -fsSL https://omp.sh/install -o /tmp/install-omp.sh
less /tmp/install-omp.sh
sh /tmp/install-omp.sh --binary --ref v19.8.3
# Confirm the installed version and PATH:
command -v omp
omp --version
```

If a tag/version differs from your team's chosen release, replace the ref after consulting the upstream release list. OMP supports ARM64 Linux; shell/profile startup must make its binary visible to Tern. OpenCode currently has a v2 installation channel; use the same major version as your existing configuration and the official instructions for that version (https://opencode.ai/docs/). For v2:

```bash
curl -fsSL https://opencode.ai/v2/install -o /tmp/install-opencode.sh
less /tmp/install-opencode.sh
bash /tmp/install-opencode.sh
command -v opencode
opencode --version
```

If you are using OpenCode v1, do not replace it with v2 accidentally; install your pinned v1 release and preserve its config schema. Login to your preferred providers from each guest rather than copying a MacBook auth database. Open each harness interactively in `~/src/eddi` and verify that a harmless read-only task succeeds. Set appropriate approval rules and budget/rate limits. Do not enable unrestricted tool execution until the guest and credentials are verified.

### 6.3 AWS, Terraform, and testing tools

Install ARM64 AWS CLI v2 using https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html; verify the signed installer as documented. Install Terraform using the version Eddi pins, following https://developer.hashicorp.com/terraform/install. Authenticate using a dedicated development SSO profile:

```bash
aws configure sso --profile eddi-dev
aws sso login --profile eddi-dev --use-device-code
AWS_PROFILE=eddi-dev aws sts get-caller-identity
```

Read the account ID and role; if it isn't the expected development account, stop. Never pass production admin credentials into these guests. Terraform tasks should use read/plan-only roles by default and human-approved applies outside the agents. The device code flow can be completed from your MacBook or phone, but it does not make credentials permanent. Session expiration is a feature; don't attempt to bypass it.

Install the repo dependencies using its existing package manager and reproducible lockfile (e.g., `pnpm install --frozen-lockfile` if pnpm is actually used). If Playwright is part of the project, use its pinned version and install the required Linux browser dependencies using your existing package script (e.g., `pnpm exec playwright install --with-deps chromium`). Check arm64 image support and browser dependencies; only opt into emulation for an identified x86-only component.

### 6.4 Skills, MCP and reproducibility

Make a **private** agent-infrastructure repository separate from the Eddi app repo. Suggested layout:

```
agent-infrastructure/
  README.md
  versions.env              # nonsecret version pins
  scripts/bootstrap-linux.sh
  scripts/check-environment.sh
  config/opencode/          # reviewed nonsecret config
  config/omp/               # reviewed nonsecret config
  skills/                   # approved skills and SKILL.md trees
  superplane/               # Caddy/Compose patches, no secrets
```

On the MacBook, inventory your existing enabled skills, settings, plugins, hooks and MCP server definitions first. Export only reviewed files with secret values removed. OMP normally resolves native user config from `~/.omp/agent` (or a profile/`PI_CONFIG_DIR` override) and project config from `.omp`; check the actual loaded config in the VM. OpenCode user config is normally under `~/.config/opencode`, with project config and skill discovery supported by version. Confirm the exact locations for your installed major versions; do not import v1 config blindly into v2. Both support repository-owned skills, which should remain part of the Eddi repo where appropriate.

An example approved skill deployment (from the private config repo on Guest; review contents before running):

```bash
mkdir -p ~/.config/opencode/skills ~/.omp/agent/skills
rsync -av ./skills/ ~/.config/opencode/skills/
rsync -av ./skills/ ~/.omp/agent/skills/
```

This copies skill trees, not sessions, tokens or agent runtime metadata. If OMP uses a named profile, target its actual directories instead. No `--delete`: inspect stale files before removing them. Preserve `SKILL.md` and supporting files, including executable permission bits where required.

For MCP, keep config definitions version-specific. Remote Brain MCP/Linear/etc. endpoints use approved URLs and authenticated connections; local stdio tools need their binaries installed in the guest (Node, Python, uv, etc.) and must use paths that exist there, not `/Users/damianesteban/...`. Use the harness's documented MCP settings and secret references. OpenCode v2 supports `opencode mcp add NAME --url URL` for remote servers; verify with its MCP list/status command. For OMP, review https://github.com/can1357/oh-my-pi/blob/main/docs/mcp-config.md and use the matching release's config/discovery. Provision tokens from 1Password or approved secret delivery, narrowly scoped per VM. Avoid environment-wide broad secrets if not required by the tool. Ensure agents cannot read another VM's files, and do not grant a tool access to broad infrastructure merely because an agent nominally promises not to use it.

**Acceptance test:** start each agent in the repo, ask it to list available skills and MCP tools, read one harmless Brain documentation item, and identify a non-sensitive Linear test issue. Verify the actual tool calls and successful auth (don't accept a fabricated agent response). Test both OpenCode and OMP in each VM. Reconcile the inventory with the MacBook and document intentionally omitted integrations.

## 7. Connect Stencil Tern from the MacBook

This section follows **your installed Stencil Tern 0.9.58**, not the separate Tern product on tern.build. If your version changes, its built-in help is the authority:

```bash
tern --version
tern docs guide/remote
tern remote --help
tern new --help
```

### 7.1 Add hosts (MacBook)

Ensure your Stencil Tern is authenticated and SSH to both guests works. In the Desktop app, use **Add remote host…** (Control-Command-N in the inspected release) and select `eddi-coding-01` from SSH config. The setup uses your SSH connection to install a compatible per-user Tern on Linux, start its remote service and authorize this client. It pins the server's host key. Repeat for coding-02. Equivalent CLI:

```bash
tern remote setup eddi-coding-01
tern remote setup eddi-coding-02
tern remote doctor eddi-coding-01
tern remote doctor eddi-coding-02
```

If prompted for a fingerprint, verify it with `tern remote host-key --user` inside that guest. Don't blindly accept a changed fingerprint. `tern remote doctor` checks SSH, UDP and relay reachability. Tern 0.9.58 connects over UDP 8376 or the Stencil relay if it cannot connect directly. Tailscale should make the direct path reachable. The relay is a distinct third-party connectivity path; verify company security approval before allowing it. If the policy disallows any relay, the inspected CLI documents `tern remote serve --user --relay none`; configure the per-user service using the matching release's supported persistent service options, and confirm doctor/direct access before entrusting the machine with company tasks. A Tailscale allow rule alone does not disable a relay fallback. Use only per-user remote services unless you have a specific multi-user requirement.

After connection, use **Switch host…** to move between the guests, or open separate windows for the two hosts. In a remote window, open the Eddi repository and launch `omp` or `opencode` in a terminal; use the host's project directory, not the MacBook path. Agent install checks from that remote terminal:

```bash
hostname
pwd
command -v omp opencode docker git gh
omp --version
opencode --version
git status
```

The remote daemon manages the terminal sessions. On Linux, verify service persistence and login behavior using `tern remote doctor --host` and the installed `tern remote install --help`. Do not assume a VM reboot will resume an in-flight process. Committing or pushing checkpoints before a restart is still necessary.

### 7.2 Optional phone access to Tern

Install the matching Stencil Tern mobile app following your desktop's built-in documentation (`tern docs guides/mobile` if available, or use `tern docs` to locate the mobile guide). In a remote guest, `tern remote pair` prints a pairing code. The desktop also exposes **Connect from mobile…**. Pair only your own managed phone, compare host fingerprints and verify connectivity on cellular. Revoke lost devices. This is separate from accessing SuperPlane through Safari. Confirm that direct/relay behavior satisfies Eddi policy. Pair an additional host separately if you need to manage both environments.

### 7.3 Verify persistence

Start a trivial agent question, disconnect the remote window, reopen it and observe the same process. Then test on another network. On the MacBook use `tern remote doctor` for troubleshooting. Do not expose the UDP listener via a public router rule; permit only private network access as required.

## 8. Git worktrees and parallel coding

Keep one independent repository clone in each VM. For multiple tasks within one guest, use native Git worktrees rather than sharing a checkout. The Stencil Tern version inspected supports remote terminal sessions; these Git commands do not depend on any undocumented Tern worktree orchestration.

Example in coding-01:

```bash
cd ~/src/eddi
git fetch origin
git worktree add -b damian/agent-123 \
  ~/worktrees/agent-123 origin/main
cd ~/worktrees/agent-123
git status --short --branch
```

Example in coding-02:

```bash
cd ~/src/eddi
git fetch origin
git worktree add -b damian/agent-456 \
  ~/worktrees/agent-456 origin/main
```

Run dependency installation in each worktree as the repository requires. In the remote Tern terminal, launch `omp` or `opencode` from the appropriate worktree. Optional third agent can use a separate worktree with its own environment inside coding-01 if the task is lightweight and you accept shared-guest trust. Tern's installed CLI syntax for separate named sessions is:

```bash
tern new session agent-123 --cwd "$HOME/worktrees/agent-123" -- omp
# Alternative session in another worktree:
# tern new session agent-456 --cwd "$HOME/worktrees/agent-456" -- opencode
```

Run this from the intended remote host's Tern session; command behavior depends on which window/session the shell belongs to. The GUI is an equally good alternative. Do not assume that a Tern session automatically creates a new worktree.

For a parallel Compose environment, assign a stable project identifier per worktree. From the worktree:

```bash
export COMPOSE_PROJECT_NAME="eddi-$(basename "$PWD" \
  | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9_-' '-')"
docker compose config --quiet
docker compose up -d
```

Compose projects isolate default networks and project-scoped volumes, not host ports, `container_name`, explicitly named volumes or externally shared resources. Separate VMs can use identical guest ports. Within one VM, parameterize published ports in the repo's Compose configuration (illustrative only, not verified Eddi names):

```yaml
services:
  anvil:
    ports:
      - "127.0.0.1:${ANVIL_PORT:-3000}:3000"
  warden:
    ports:
      - "127.0.0.1:${WARDEN_PORT:-4111}:4111"
  postgres:
    ports:
      - "127.0.0.1:${POSTGRES_PORT:-5432}:5432"
```

Do not duplicate services the worktree doesn't need. Use Compose profiles and Nx affected/targeted tasks where the repo supports them. Restrict Nx workers and Node heap size when memory is tight (measure, don't impose tiny universal heaps). Keep a separate dev database/schema for each environment and use synthetic or sanitized seed data only. Never share production DB credentials, Temporal namespaces, queues or webhook destinations across experimental tasks. Consult the actual repository's env and compose definitions before editing them.

To preview a guest service on the MacBook, forward a loopback port using ordinary SSH (example Anvil port):

```bash
ssh -N -L 13000:127.0.0.1:3000 eddi-coding-01
# Open http://127.0.0.1:13000 on MacBook.
```

Another VM can use a different MacBook local port. For a browser with hot reload or authentication redirects, configure the dev server's allowed origins and callback URLs appropriately. Avoid publishing development APIs through Cloudflare.

### Finish and clean up a task

```bash
cd ~/worktrees/agent-123
git diff
git status
# Run repository-defined lint, typecheck and test commands.
git add -p
git commit -m "Implement selected change"
git push -u origin HEAD
gh pr create --fill
```

Have a human review changes, verify CI and enforce branch protection. Do not let agents merge directly to protected main. When the task and PR are done, stop that worktree's Compose project with the same name used at startup and remove only that worktree, without `--force` and without deleting volumes unless explicitly intended:

```bash
docker compose down
cd ~/src/eddi
git worktree list
git worktree remove ~/worktrees/agent-123
```

`docker compose down` preserves named volumes by default. Reclaim them selectively after confirming they contain no useful data. Never use global Docker prune as routine cleanup while parallel jobs are running.

## 9. SuperPlane installation with Cloudflare Tunnel (SuperPlane Guest)

### 9.1 Why the custom origin is necessary

The official SuperPlane single-VM install uses Caddy to obtain public HTTPS certificates. A tunnel instead terminates public TLS at Cloudflare, and its connector reaches a local origin. The exact v1.1.1 release supports `SUPERPLANE_CONFIG_ONLY=yes`; we'll generate its secure environment, keep `BASE_URL` and `WEBHOOKS_BASE_URL` at the public HTTPS URL, switch the bundled Caddy to a loopback-only HTTP origin, then start the Compose stack. Caddy explicitly passes `X-Forwarded-Proto: https`; the inspected app source uses this forwarded header for secure-request detection and its HTTP-to-HTTPS redirect. The cloudflared-to-Cloudflare connection is encrypted. Local connector-to-Caddy HTTP never needs to leave the guest. This avoids certificate validation bypasses, public ports and redirect loops.

**Scope:** this is a deliberate, release-specific customization, not the vendor's default public IP setup. Do not use a loopback HTTP origin if cloudflared runs on a different host. Do not expose port 8080 to the LAN, tailnet, macOS or Internet. If you need end-to-end origin TLS, configure a trusted origin certificate and correct SNI/CA trust, not `noTLSVerify`. For the official direct-IP architecture see https://docs.superplane.com/self-hosting/single-vm/.

### 9.2 Download and generate configuration

SSH from the MacBook into `eddi-superplane` (or Lima shell on the Mini). Do not run the following in a coding VM. Ensure Docker and Compose are installed. Choose a domain you control; this string must match the Cloudflare route exactly.

```bash
umask 077
mkdir -p ~/services
cd ~/services
VERSION=v1.1.1
curl -fsSL -o superplane-single-host.tar.gz \
  "https://github.com/superplanehq/superplane/releases/download/${VERSION}/superplane-single-host.tar.gz"
tar -tzf superplane-single-host.tar.gz
tar -xzf superplane-single-host.tar.gz
cd superplane
chmod 700 .

# Inspect these files; do not run a newer version without rechecking the patch.
cat Caddyfile
grep -nE 'SUPERPLANE_CONFIG_ONLY|write_caddyfile|REQUESTED_RUNNER' install.sh
```

The inspected v1.1.1 Compose stack is named `superplane` and has `app`, `caddy`, `db`, `rabbitmq`, `fleet-manager`, and one-shot `prepare-volumes` services. Generate secrets and the fleet config without starting anything:

```bash
SUPERPLANE_DOMAIN=superplane.example.com \
SUPERPLANE_RUNNER_MAX_CAPACITY=1 \
SUPERPLANE_RUNNER_WARM_CAPACITY=0 \
SUPERPLANE_CONFIG_ONLY=yes \
./install.sh
```

Replace `superplane.example.com` before running. On a fresh install this creates `superplane.env`, `rabbitmq.env`, `fleet-manager.env`, `fleet-manager.yaml`, and OIDC keys. The ARM64 fleet uses runner v0.3.0 and Fleet Manager v0.2.0-docker (do not independently change these versions).

Verify relevant nonsecret settings only; avoid printing the entire env file:

```bash
grep -E '^(BASE_URL|WEBHOOKS_BASE_URL|SUPERPLANE_DOMAIN|REDIRECT_HTTP_REQUESTS|BLOCK_SIGNUP|OWNER_SETUP_ENABLED|SUPERPLANE_RUNNER_(MAX|WARM)_CAPACITY)=' superplane.env
cat fleet-manager.yaml
ls -ld . oidc
ls -l *.env
```

Expected `BASE_URL=https://superplane.example.com`, HTTPS webhook URL, blocked signups, max runner 1, warm 0; fleet has `architecture: arm64` and `runnerApiUrl: http://app:8000`. The private Docker network means the runner can reach app without Cloudflare Access. Keep the installation folder restricted; do not sync generated keys/secrets into Git.

### 9.3 Change the Caddy origin; preserve vendor configuration

Save the original proxy and Compose files in the same secured directory. Replace Caddyfile with an explicit HTTP listener for the configured hostname:

```bash
cp -p Caddyfile Caddyfile.vendor
cp -p docker-compose.yml docker-compose.yml.vendor
cat > Caddyfile <<'CADDY'
http://{$SUPERPLANE_DOMAIN} {
    reverse_proxy app:8000 {
        header_up X-Forwarded-Proto https
    }
}
CADDY
```

Change just the published Caddy ports in the stock Compose file (not the app, database or Fleet Manager). Use this guarded v1.1.1-specific patch; it fails if the expected two-line block has changed. The listener is HTTP 80 inside Caddy's container, bound to 8080 on guest loopback:

```bash
python3 - <<'PY'
from pathlib import Path
p = Path('docker-compose.yml')
s = p.read_text()
old = '      - "80:80"\n      - "443:443"'
new = '      - "127.0.0.1:8080:80"'
assert s.count(old) == 1, 'Unexpected Compose release; inspect caddy ports before proceeding'
p.write_text(s.replace(old, new, 1))
PY

diff -u docker-compose.yml.vendor docker-compose.yml || true
docker compose config --quiet
```

The installer exports absolute OIDC host paths before starting; the Compose file also defaults to `./oidc`. Preserve that path and run Compose from this directory. Pull the stock images and the runner image yourself because config-only mode ended before pulls:

```bash
docker compose pull
# Match the release's documented runner version.
docker pull ghcr.io/superplanehq/runner:v0.3.0

docker compose run --rm --no-deps --entrypoint caddy caddy \
  validate --config /etc/caddy/Caddyfile --adapter caddyfile

docker compose up -d --wait
```

Check:

```bash
docker compose ps -a
docker compose logs --tail=80 app caddy fleet-manager
curl -fsS -H 'Host: superplane.example.com' \
  http://127.0.0.1:8080/health
ss -lnt | grep -E ':(8080|443|80)\b' || true
```

Health must return 200, the origin should bind to `127.0.0.1:8080` only, and no public Caddy ports 80/443 should be listening. `prepare-volumes` exiting successfully is normal. Check `docker compose port caddy 80`. With current Docker Engine, loopback-bound published ports should not be reachable from another guest or LAN; validate from coding-01 or another VM using the SuperPlane guest IP. If reachable, stop Caddy and resolve Docker networking before publishing the tunnel.

### 9.4 Configure the public hostname in Cloudflare

Use the company's Cloudflare account and DNS zone. In Cloudflare One / Networking > Tunnels, create a remotely managed `cloudflared` tunnel named `eddi-superplane`. Use the Linux ARM64 connector instructions shown, with the official apt repository or signed package. Install the agent on the **same SuperPlane guest**. The dashboard provides the service install command, generally `sudo cloudflared service install TOKEN`. Treat the token as a secret; disable local history for the command or use the currently documented token file installation option. Do not commit or screenshot the token. Rotate it if exposed. Confirm:

```bash
sudo systemctl is-enabled cloudflared
sudo systemctl is-active cloudflared
sudo journalctl -u cloudflared -n 50 --no-pager
```

Do not publish an unclaimed owner setup page to the internet. First create a Cloudflare Access **self-hosted application** for the exact SuperPlane hostname, with an allow policy scoped only to your approved company identity via your IdP (and MFA if available). Don't add any webhook bypass yet. Then in the tunnel's published application routes, add the exact hostname and set:

| Setting | Value |
|---|---|
| Public hostname | superplane.example.com |
| Service type | HTTP |
| Service URL | http://127.0.0.1:8080 |
| HTTP Host Header (if needed) | superplane.example.com |
| Origin TLS settings | not applicable to this loopback HTTP service |

The tunnel creates the DNS mapping; remove a conflicting record only if you own it and have verified it is safe to do so. Enable edge HTTPS redirects for this hostname using a scoped redirect rule (don't change unrelated zone-wide settings without approval). No inbound router ports are required; the connector needs outbound Cloudflare connectivity. Disable caching of the app/API for this hostname and avoid blanket bot challenges or interactive challenges on webhook routes. Do not send HTTP traffic directly to the app.

From the MacBook open `https://superplane.example.com/health` in an authenticated browser. Expect a successful response after Access login. With Access enabled, anonymous curl can return a redirect to Access instead of 200 — that's correct. When debugging an authenticated route, use the browser network inspector or a tightly scoped Access service credential, not a broad bypass. Check TLS with Safari and confirm no redirect loop. An HTTPS response at the public edge is not enough if the origin remains unhealthy.

### 9.5 Complete owner setup immediately

Open `https://superplane.example.com/setup`, pass Cloudflare Access, and create your SuperPlane owner account with a strong unique password. Continue with Community edition, skip email setup if not needed. Restrict signups and users. Never expose an unclaimed setup page or public anonymous admin API. Keep SuperPlane's own application auth even behind Access.

Now sign in on the iPhone using Safari on cellular, authenticate through Access and then SuperPlane. Optionally add the page to your Home Screen. This public HTTPS URL is the same on and off your LAN.

### 9.6 Public webhook exceptions (only after setup)

GitHub and Linear cannot complete an interactive Access login. Use Cloudflare Access public path overrides (or separately scoped Bypass rules if your dashboard doesn't have overrides yet), using the **exact** machine-facing endpoints, not an entire API prefix.

For the installation GitHub App, documented receiver:

```
/api/v1/github/app/webhook
```

The setup URL `/api/v1/github/app/setup` is normally a browser return flow: keep it protected initially; verify the actual GitHub setup redirect. For Linear and additional event triggers, the tagged source uses `/api/v1/webhooks/<receiver-id>` endpoints. Register the integration, copy the exact URL SuperPlane produces, and add that path as a public override; if registration requires reachability immediately, narrowly expose an intended receiver route and tighten it once the actual URLs are known. Do not expose the entire `/api/v1/*` namespace, and don't expose `/setup`. Require provider webhook signatures/credentials in SuperPlane. Never bypass auth for an arbitrary API solely to silence a 403. Apply method restrictions at Cloudflare if suitable for documented provider verification and delivery. Use the actual configured paths, including any callback paths generated by the installed release. Browser OAuth callbacks can normally remain behind Access because the user is navigating in the authenticated browser. Verify each callback instead of guessing.

Check access anonymously in a private browser window: UI and `/setup` must not be anonymously available. Confirm the provider can deliver a valid signed webhook and an invalid/unauthed request fails. Cloudflare Access complements, but does not replace, SuperPlane auth or provider signature validation.

## 10. Connect GitHub and Linear and test SuperPlane

### 10.1 GitHub installation app

Use https://docs.superplane.com/self-hosting/github-app/ and SuperPlane's workspace setup. Choose a company-owned GitHub account/organization; create the installation's own GitHub App and install on one **test repository** first. Do not install on all repositories by default or grant organization permissions not required by SuperPlane. The app creation normally stores the ID/private key/webhook secret for you. Its setup and webhook URLs are:

```
https://superplane.example.com/api/v1/github/app/setup
https://superplane.example.com/api/v1/github/app/webhook
```

Verify you can list the selected repo. In GitHub App settings > Advanced / Recent Deliveries, inspect the initial ping/delivery and success status. Retry a failed delivery only after correcting the issue. Start with a safe automation that reads metadata or creates a branch in the test repo and opens a draft PR. Require normal review and checks. GitHub App authentication for SuperPlane is separate from coding VM Git credentials and separate from optional GitHub sign-in (which uses an OAuth App).

### 10.2 Linear

In SuperPlane's integration settings, connect Linear using the approved workspace authorization flow. Administrator consent is needed for automatic webhook provisioning. Start with a dedicated test project or team; create an issue-event trigger filtered by an explicit label such as `agent-test`. Record the generated receiver URL and allow only that path through Access. A harmless test issue should create an automation run; check the provider's webhook status/event, SuperPlane event log, signature validation and expected filtering. Only allow automatic changes to test issues until verified. Later use explicit eligibility labels (e.g. `agent-ready`) and human approval gates before writing to tickets or repos.

### 10.3 Test the local ARM64 runner

Create a simple automation on the local fleet using the available shell/agent execution component. Begin with a short task that prints the architecture and success marker without credentials or customer data:

```bash
uname -m
printf '%s\n' 'superplane-runner-ok'
```

In the guest, monitor:

```bash
cd ~/services/superplane
docker compose logs -f fleet-manager
# In a second terminal while running a test task:
docker ps
docker stats --no-stream
free -h
```

Expect one on-demand ARM64 runner; with warm capacity zero it starts on demand and should be removed after completion. Run two tasks and verify the second waits for capacity instead of provisioning beyond max 1. Check it can access a permitted test repo and report status. Do not assume every GitHub action or Docker image supports ARM64. For x86-only heavy jobs or scaling, use approved remote compute (e.g. EC2 supported by Fleet Manager) rather than exhausting the Mini.

**Acceptance test:** a labelled test Linear issue can trigger a SuperPlane job, the job creates a safe change on a branch in a test repo, a PR opens, and GitHub webhook status returns. Test both original and duplicate delivery behavior; automation should be idempotent and avoid opening multiple PRs for the same issue. Require approval for merge, deploy, or production access; do not turn a generic issue webhook into unattended arbitrary command execution.

## 11. Day-to-day operations and capacity

### On the Mini

```bash
limactl list
limactl start coding-02       # start if stopped
limactl stop coding-02        # only after agents finish/checkpoint
limactl start coding-03       # optional, after capacity check
vm_stat
memory_pressure
sysctl vm.swapusage
df -h "$HOME"
```

On each guest:

```bash
free -h
df -h /
docker stats --no-stream
docker system df
uptime
```

Suggested operating policy:

| Workload | Start with |
|---|---|
| Two interactive agents, limited services | coding-01 + coding-02 |
| One interactive agent + expensive integration build | coding-01 and only required services |
| Two agents + short SuperPlane runner | initial normal configuration; observe peak memory |
| Three light tasks | third worktree or optional VM, after measuring |
| Three full monorepo stacks + runner | don't attempt on 32 GB without offloading |

If macOS Memory Pressure becomes yellow/red, swap grows rapidly or Linux OOM kills occur, stop an unused VM or reduce services; don't use swap as an ordinary capacity plan. To check for guest OOM events: `sudo journalctl -k --since today | grep -Ei 'oom|out of memory|killed process'`. Monitor sustained CPU and disk as well. Baseline idle, one coding task, two coding tasks, then one runner concurrently; record actual memory and build times in your infrastructure repo. Make go/no-go decisions on observed workload, not synthetic free-memory metrics alone.

For resizing, shut down the VM gracefully, run `limactl edit --help`, and if supported use `limactl edit superplane --memory=12` then restart. Alternatively `limactl restart --memory=12 superplane` may be supported in recent versions, but only after coordinating active tasks. Never increase beyond available host headroom. Keep the total RAM budget on paper.

SuperPlane status:

```bash
ssh eddi-superplane
cd ~/services/superplane
docker compose ps
docker compose logs --tail=100 app fleet-manager caddy
sudo systemctl is-active docker cloudflared tailscaled
curl -fsS -H 'Host: superplane.example.com' http://127.0.0.1:8080/health
```

Increase fleet capacity only after profiling and deciding whether to offload. To change installer-managed settings in this release, rerun config-only mode with desired capacities, verify `fleet-manager.yaml`, and restart the fleet manager during a maintenance window. The installer preserves existing secrets. Stay with one concurrent local runner unless you have a clear memory budget for another. The Mini is an engineering workstation, not high-availability infrastructure for production-critical workflows.

## 12. Backups, restore and upgrades

### 12.1 Identify state

The pinned release stores critical state in PostgreSQL, a RabbitMQ volume, blob storage, runner logs, OIDC keys and the generated environment/configuration. Caddy state is also in named volumes. Git repositories contain code, not the SuperPlane database or encryption master keys. Losing either the database or its encryption keys can make saved integration credentials unusable.

Never commit generated secrets or put unencrypted backups in a consumer sync folder. Use a company-approved encrypted off-device backup target, restrict access and periodically test restore. A backup of only the virtual disk while running may be inconsistent. The following simple maintenance-window cold backup is designed for one-host SuperPlane.

### 12.2 Cold backup (SuperPlane Guest)

Drain tasks, pause incoming triggers/automations or schedule a maintenance window, confirm no runner is active, and accept temporary webhook failures/retries. Keep a separate rollback backup if upgrading. Run in the SuperPlane directory:

```bash
cd ~/services/superplane
umask 077
BACKUP="$HOME/backups/superplane-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP"
chmod 700 "$BACKUP"

# Review running containers first; don't stop jobs in flight.
docker compose ps
docker ps --filter network=superplane_default

# Optional logical database export while still online:
docker compose exec -T db pg_dump -U postgres -Fc superplane \
  > "$BACKUP/superplane.pgcustom"

# Stop the entire stack for a consistent volume snapshot.
docker compose stop
# Confirm no jobs or remaining writers are active.
docker ps --filter network=superplane_default
```

Check `docker volume ls` and verify the exact volume names. The inspected Compose release uses the project name `superplane` and the six volumes below. The loop first checks each volume exists; don't accidentally create empty volumes because of a naming mistake.

```bash
for suffix in postgres-data rabbitmq-data blob-data runner-active-logs caddy-data caddy-config; do
  vol="superplane_${suffix}"
  docker volume inspect "$vol" >/dev/null || break
  docker run --rm \
    -v "$vol:/data:ro" -v "$BACKUP:/backup" \
    busybox:1.36 tar -czf "/backup/${suffix}.tar.gz" -C /data . \
    || break
done

# Installation directory contains secrets; archive securely.
tar -czf "$BACKUP/installation.tar.gz" -C "$HOME/services" superplane
# Check files exist and gzip checks pass.
for f in "$BACKUP"/*.tar.gz; do gzip -t "$f" || break; done
ls -lh "$BACKUP"
```

Verify six volume archives plus installation archive and the optional logical dump. If a loop stopped early, report failure and retry the missing backup after fixing it; do not mistake a partial backup for a successful one. Restart the existing stack even after a failed backup when safe:

```bash
docker compose up -d --wait
```

Transfer the archive directory using your approved encrypted backup tooling. Preserve the Cloudflare route definition and record how to re-enroll/rotate the tunnel token; do not publish a copy of its service file. For an automated backup strategy later, use logical DB dumps plus coordinated blob/config backup and tested restore. Schedule the maintenance window outside heavy agent work.

### 12.3 Restore exercise (new isolated test VM only)

1. Create a fresh Linux Docker VM with enough resources and no public tunnel, use the same pinned release, and retrieve/decrypt the backup under controlled access. Restore `installation.tar.gz` into `~/services` after ensuring no existing production directory is there. Restore permissions and preserve `superplane.env`, `fleet-manager.env`, OIDC keys and modified Caddy/Compose files. Never overwrite live state.
2. Create the named volumes by running `docker compose create` in the restored install (no app services should start). Verify the restore target volumes are new and empty. If not, abort and use a genuinely fresh destination. The cold archives must match the database/image versions.
3. For each volume, restore contents into the corresponding empty volume. Example for one volume, using the backup absolute path; repeat for each suffix listed above:

```bash
# ONLY on an isolated, new, empty restore VM:
vol=superplane_postgres-data
docker volume inspect "$vol" >/dev/null
docker run --rm -v "$vol:/data" busybox:1.36 \
  sh -c 'test -z "$(ls -A /data)"'
# Continue only if the preceding command succeeded.
docker run --rm \
  -v "$vol:/data" -v "$BACKUP:/backup:ro" \
  busybox:1.36 tar -xzf /backup/postgres-data.tar.gz -C /data
```

4. Prevent the restore copy from acting on real GitHub/Linear events or inadvertently launching jobs using live credentials. Use an isolated test network and block outbound integration traffic, or restore into a dedicated test workspace with revoked/sandbox-only credentials. Start database first, verify it, then controlled app services. A full cold-volume restore preserves queued RabbitMQ messages, so starting consumers against live credentials can replay work. Never attach a test restore to the original public hostname/tunnel. Review the application's startup flags before starting workers.
5. Check login/data/integration metadata without exposing secrets; verify expected object counts. Document restore times and rotate credentials if a restoration could have exposed them. After a real disaster, restore to the intended hostname only after fencing the old installation, verify one authoritative control plane, rotate/re-enroll the tunnel connector, and reconcile queued/in-flight jobs. Don't run two copies against the same live integrations.

### 12.4 SuperPlane upgrades

Use the documented upgrade procedure for the intended release: https://docs.superplane.com/self-hosting/upgrade-and-uninstall/. Always inspect the new tarball offline before running it. Specifically compare `install.sh`, `Caddyfile`, `docker-compose.yml`, generated env keys and fleet versions against your known working deployment. Do not independently change Fleet Manager or Runner tags.

Because this guide customizes ingress, a vendor tar extraction/upgrade can overwrite the Caddyfile and Compose modifications. Keep a **nonsecret patch** and these instructions in your infrastructure repo. Back up state and secrets separately. Stage the new release in a temporary directory, preserve the existing env/keys as documented, reconcile changes, reapply the loopback mapping and forwarded proto setting, validate Compose and Caddy, then perform the documented migration. If the new release retains config-only mode, you may repeat the version-appropriate procedure while preserving secrets. Review any migration irreversibility; rolling back an image alone may not reverse schema changes. Rollback needs a matching database/config backup. Re-test signed webhooks, login, runner provisioning and local listener restrictions before enabling real workflows.

Upgrade Linux packages, Lima, Tern, OpenCode and OMP in controlled windows. Record versions, test in one coding VM first, then roll out to the other. Prefer a reproducible base VM bootstrap to cloning live credentials from a configured guest. Re-register a VM with a distinct Tailscale identity if rebuilding or cloning; don't clone tailnet device keys, SSH server keys or per-agent auth state.

## 13. Troubleshooting matrix

| Problem | First checks / fix |
|---|---|
| Mini unavailable after reboot | FileVault unlock; Ethernet; macOS sleep settings; Lima boot registration; non-mounted external disk. Use local console if needed. |
| VM not starting | `limactl list`, disk capacity, memory, `limactl start NAME`; inspect logs in Lima instance directory; stop unused guests. |
| Cannot SSH | `limactl shell NAME` from Mini; `tailscale status`; sshd status; correct guest username; key fingerprint; grants. Do not open public SSH. |
| Tern connects by relay rather than direct | `tern remote doctor HOST`; UDP 8376 grant; remote service status, matching build and company relay policy. |
| Agent CLI missing in Tern | `command -v`, correct guest, shell startup PATH, install matching ARM64 release, restart session. |
| Skill/MCP missing | Compare resolved config/profile, tool binaries, transport URL, secret provisioning, actual tool status. A MacBook-only executable isn't available in Linux. |
| Compose ports conflict | Different guest? If same guest, remove fixed host port assumptions and use per-worktree project name and published ports. |
| Database in wrong environment | Stop tasks, verify connection string/account/tenant and sanitized data before retrying. |
| Cloudflare 502 | Verify cloudflared service, same VM, route `http://127.0.0.1:8080`, Caddy health with Host header. |
| Cloudflare 403 or redirect to Access for webhook | Check exact public path override, sign-in required only where intended, WAF challenge rules, provider signature. |
| HTTPS redirect loop | Verify Caddy HTTP listener, explicit forwarded proto `https`, external `BASE_URL`, Host header; edge HTTPS redirects not origin. |
| GitHub App not listing repos | Verify installation account and selected repositories, App ID/private key/secret configuration, GitHub callback. |
| Linear issue not triggering | Workspace admin OAuth, team/label filters, webhook registration and exact HTTPS delivery URL, signature validation. |
| No SuperPlane runner | Look at Fleet Manager logs, arm64 image support, fleet max/warm capacity, Docker socket inside SuperPlane guest, `http://app:8000` network, queued task. |
| Runner or app OOM | `docker stats`, guest kernel logs, macOS `memory_pressure`; stop coding VM or resize within host budget; retain max 1 runner. |
| Disk full | Inspect Docker volumes/images and build cache; selectively remove obsolete items, verify backups; don't do destructive global prune. |
| Broken update | Disable automation triggers, inspect migration and patch differences, use matching backup for rollback, don't point old image at unsupported new schema. |

## 14. Final go-live checklist

- [ ] Mini enrolled, patched, encrypted, Ethernet connected, sleep/power settings documented.
- [ ] Three VMs created; guest-native filesystems; no host home mounts or automatic published development ports.
- [ ] SuperPlane VM boots automatically after normal reboot; FileVault cold recovery tested/documented.
- [ ] SSH and Tern remote connections work from MacBook outside LAN; UDP direct route/security policy validated.
- [ ] Tailscale policy prevents agent-to-agent/factory access unless explicitly granted and additional LAN risks assessed.
- [ ] Independent Docker daemons validated; no host or factory socket mounted into coding guests.
- [ ] Two agent sessions can run in separate worktrees/VMs; reconnect preserves running sessions.
- [ ] Both OMP and OpenCode versions/config/profile verified; all necessary Eddi skills and Brain/Linear MCP tools tested.
- [ ] Separate scoped GitHub/AI credentials and dev-only AWS roles; no production PII or deploy permissions.
- [ ] For each worktree, tests and Compose can run without port, DB, queue or filesystem collisions.
- [ ] Caddy only binds guest loopback on 8080; cloudflared outbound service healthy; no router open ports.
- [ ] Public SuperPlane HTTPS cert valid; UI protected by Access and app auth; owner setup completed; signups blocked.
- [ ] Safari on iPhone accesses SuperPlane over cellular; optional approved mobile Tern pairing verified.
- [ ] GitHub App scoped to test repo; signed webhook delivered; normal PR protection and checks enforced.
- [ ] Linear test issue triggers only intended job; exact webhook path public; invalid requests rejected.
- [ ] Local ARM64 runner provisions one task and cleans up; second task queues as intended.
- [ ] Peak memory tested with two coding agents plus one runner; no sustained memory pressure or OOM events.
- [ ] Encrypted off-Mini backup completed, restore tested in an isolated environment, recovery documented.
- [ ] Immutable version pins and nonsecret ingress patches recorded; upgrade procedure verified.

## 15. Reference links

- Lima configuration, native VZ, plain mode and auto-start: https://lima-vm.io/docs/config/ ; https://lima-vm.io/docs/config/vmtype/vz/ ; https://lima-vm.io/docs/config/plain/ ; https://lima-vm.io/docs/usage/autostart/
- Docker Engine Ubuntu: https://docs.docker.com/engine/install/ubuntu/ ; Compose project names: https://docs.docker.com/compose/how-tos/project-name/
- Tailscale Linux and grants: https://tailscale.com/docs/install/linux ; https://tailscale.com/docs/reference/syntax/grants ; https://tailscale.com/docs/reference/examples/grants
- Stencil Tern (matching the installed CLI): `tern --version`, `tern docs guide/remote`, `tern docs search worktree`, `tern new --help`, `tern remote --help`. These were read from the installed application on the MacBook. Do not substitute instructions from a different Tern product.
- Oh My Pi: https://github.com/can1357/oh-my-pi ; https://github.com/can1357/oh-my-pi/blob/main/docs/config-usage.md ; https://github.com/can1357/oh-my-pi/blob/main/docs/mcp-config.md
- OpenCode: https://opencode.ai/docs/ ; https://opencode.ai/docs/config/ ; https://opencode.ai/docs/skills/ ; https://opencode.ai/docs/mcp-servers/
- SuperPlane single VM requirements: https://docs.superplane.com/self-hosting/single-vm/ ; actual inspected release: https://github.com/superplanehq/superplane/releases/tag/v1.1.1 ; tagged source: https://github.com/superplanehq/superplane/tree/v1.1.1 ; GitHub App: https://docs.superplane.com/self-hosting/github-app/ ; Linear: https://docs.superplane.com/components/linear/ ; Fleet Manager: https://docs.superplane.com/self-hosting/fleet-manager/configuration/ ; upgrades: https://docs.superplane.com/self-hosting/upgrade-and-uninstall/
- Cloudflare Tunnel: https://developers.cloudflare.com/tunnel/get-started/ ; https://developers.cloudflare.com/tunnel/troubleshooting/https-origins/ ; https://developers.cloudflare.com/tunnel/reference/run-parameters/ ; path policies: https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/ ; public path overrides: https://developers.cloudflare.com/changelog/post/2026-12-09-access-public-path-overrides/

**Recommended implementation order:** finish the Mini baseline, provision coding-01 and get one real Tern/OMP session working, duplicate the verified bootstrap for coding-02, then provision SuperPlane and configure the tunnel and integrations. Capacity-test the full workload before adding the third coding VM. Start with one automated task at a time and expand only once you have repeatable isolation, credentials and recovery.
