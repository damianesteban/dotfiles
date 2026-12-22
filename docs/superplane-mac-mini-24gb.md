# Mac mini AI engineering server — end-to-end setup runbook (24 GB edition)

**For Damian / Eddi · 22 December 2026**  
Target: Apple Silicon, **24 GB unified memory**, macOS host, two persistent sandbox-like Linux development VMs, and self-hosted SuperPlane.

## 0. Read this first

This is the **24 GB variant** of the 32 GB runbook. It follows the same architecture, security model and conventions, but with tighter memory budgets. A third coding VM is **not supported** on this hardware — do not attempt it. If you need three concurrent agent sessions, use a worktree inside an existing VM instead of a third guest. Everything else — security, Cloudflare tunnel, Tern, backups, SuperPlane — is identical; only sizing, VM counts and capacity policy differ.

Commands are labeled **Mini**, **Guest**, or **MacBook**. Every sample domain, account and repository must be replaced with approved Eddi values. Never paste secrets into this file or commit configuration containing secrets. No command here requires production AWS access.

**Version notes:** identical to the 32 GB runbook. See that document for the full provenance of SuperPlane v1.1.1 install inspection, Stencil Tern 0.9.58 behavior and OMP 19.8.3 baseline.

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

       All VMs run on macOS + Lima + Apple Virtualization.framework.
```

| Role | VM | vCPU | Memory (GiB) | Virtual disk (GiB) |
|---|---|---:|---:|---:|
| Software factory | superplane | 4 | 8 | 80 |
| Primary coding | coding-01 | 4 | 5 | 80 |
| Independent coding | coding-02 | 3 | 4 | 80 |
| macOS reserve | host | — | ~7 | — |

**Budget rationale (24 GiB total):**

- SuperPlane (8 GiB): the app, PostgreSQL, RabbitMQ, Caddy, Fleet Manager and one on-demand runner need meaningful headroom. 8 GiB is tight; monitor closely and increase to 10 by pausing coding-02 if the runner struggles.
- coding-01 (5 GiB): primary agent session. Sufficient for one Nx build, one Compose service stack and one agent harness. Reduce Node heap with `NODE_OPTIONS='--max-old-space-size=3072'` if builds pressure the ceiling.
- coding-02 (4 GiB): secondary agent. Suitable for lighter tasks, code review, planning, or tasks that don't require a full monorepo Compose stack. If you need a heavy build here, stop SuperPlane or coding-01 first.
- macOS host (~7 GiB): provides kernel, Finder, Lima daemon, Tailscale and basic operator access. This is the minimum comfortable reserve — do not reduce it further.
- **No third VM.** A third guest would leave <3 GiB for macOS, inviting OOM and swap thrashing. Use a worktree inside coding-01 instead.

Storage: 512 GB minimum recommended. Virtual disks are smaller than the 32 GB edition but still grow. Docker images and caches add up. Keep the same backup and external SSD policy.

**Important distinctions:** identical to the 32 GB runbook — Git worktrees prevent checkout conflicts; a VM provides a separate kernel. Docker group is root-equivalent inside the guest. Tailscale policy is additive. Use least privilege, deny direct production access and verify isolation.

### Naming and prerequisites

Identical to the 32 GB runbook. Record your variables before beginning.

## 2. Prepare macOS (Mini)

Identical to the 32 GB runbook. Same Homebrew, Lima, FileVault, energy settings and checkpoint steps.

```bash
brew install lima
limactl --version
limactl create --help
limactl autostart --help
uname -m
sysctl -n hw.memsize       # expect 25769803776 (24 GiB)
pmset -g custom
df -h "$HOME"
```

**Checkpoint:** operator can log in, update software, and confirm free space. `hw.memsize` confirms 24 GiB.

## 3. Create the VMs (Mini)

Only **two coding VMs** and one SuperPlane VM. No coding-03.

```bash
limactl start --name=superplane --vm-type=vz --plain \
  --cpus=4 --memory=8 --disk=80 template://ubuntu

limactl start --name=coding-01 --vm-type=vz --plain \
  --cpus=4 --memory=5 --disk=80 template://ubuntu

limactl start --name=coding-02 --vm-type=vz --plain \
  --cpus=3 --memory=4 --disk=80 template://ubuntu

limactl list
```

Same plain-mode rules as the 32 GB edition: no host mounts, no bundled containerd, no automatic forwarding. If the interactive create prompt appears, select the default/no-edit option.

Check each instance:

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

Expect Ubuntu ARM64, guest-native home directory, no `/Users/...` host filesystem mount. Same security rules: don't add macOS SSH keys, mount `~/.aws`, `~/.ssh`, the MacBook home directory or host Docker socket. Don't configure bridged networking or publish public SSH.

For persistent SuperPlane startup:

```bash
limactl autostart enable superplane --condition=boot
```

Keep coding VMs on demand initially. Enable coding-01 autostart only after confirming the system is stable under sustained load.

## 4. Install baseline Linux dependencies and Docker (all Guests)

Identical to the 32 GB runbook. Run in each VM separately via `limactl shell NAME`.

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

Reconnect, then verify:

```bash
docker version
docker compose version
docker run --rm hello-world
sudo systemctl status docker --no-pager
```

Same Docker log bounding — create `/etc/docker/daemon.json`:

```json
{
  "log-driver": "json-file",
  "log-opts": {"max-size": "20m", "max-file": "3"}
}
```

Apply with `sudo systemctl restart docker`.

## 5. Configure private networking and SSH

Identical to the 32 GB runbook for Tailscale setup, ACL policy, SSH keys and sshd hardening. Only two coding VMs and one SuperPlane VM instead of three+.

### 5.1 Install Tailscale (each Guest)

```bash
curl -fsSL https://tailscale.com/install.sh -o /tmp/install-tailscale.sh
less /tmp/install-tailscale.sh
sudo sh /tmp/install-tailscale.sh
sudo tailscale up --hostname=eddi-coding-01
```

Repeat with `eddi-coding-02` and `eddi-superplane`.

### 5.2 Limit tailnet connectivity

Same policy fragment as the 32 GB runbook. Same UDP 8376 / SSH rules.

### 5.3 Create separate SSH keys (MacBook)

```bash
ssh-keygen -t ed25519 -a 64 -f ~/.ssh/eddi-coding-01
ssh-keygen -t ed25519 -a 64 -f ~/.ssh/eddi-coding-02
ssh-keygen -t ed25519 -a 64 -f ~/.ssh/eddi-superplane
```

Same key distribution and sshd hardening as the 32 GB runbook.

SSH config:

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

Verify, then harden sshd. Same procedure as the 32 GB edition.

## 6. Build the coding environment (coding-01 and coding-02)

Identical to the 32 GB runbook for toolchain installation, GitHub CLI, agent setup (OMP, OpenCode), AWS/Terraform, skills/MCP configuration and acceptance tests.

**24 GB–specific guidance:**

- On coding-02 (4 GiB), avoid running a full monorepo `pnpm install` and `nx build` concurrently with coding-01. Stagger heavy builds.
- Set `NODE_OPTIONS='--max-old-space-size=3072'` in coding-01 and `NODE_OPTIONS='--max-old-space-size=2560'` in coding-02 to prevent Node from consuming all guest memory during large builds. Add to the shell profile, not just the current session.
- Skip Playwright browser installation on coding-02 unless specifically needed; Chromium alone consumes ~400 MB on disk and significant RAM at runtime.
- If both coding VMs are running agents and SuperPlane dispatches a runner simultaneously, monitor immediately — this is peak load on 24 GB.

## 7. Connect Stencil Tern from the MacBook

Identical to the 32 GB runbook. Set up two remote hosts (coding-01, coding-02). Same Tern version, remote setup, doctor checks, mobile pairing and persistence verification.

## 8. Git worktrees and parallel coding

Same procedure as the 32 GB runbook but limited to **two VMs only**. For a third concurrent task, use a worktree inside coding-01:

```bash
cd ~/src/eddi
git fetch origin
git worktree add -b damian/agent-789 \
  ~/worktrees/agent-789 origin/main
```

Launch a Tern session in the worktree:

```bash
tern new session agent-789 --cwd "$HOME/worktrees/agent-789" -- omp
```

Accept that two agent processes in the same 5 GiB guest will compete for memory. Restrict Compose to essential services only and limit Node heap sizes. This is a fallback for lightweight tasks, not a substitute for a third VM.

Same Compose project isolation, port parameterization, SSH forwarding and cleanup procedures as the 32 GB edition.

## 9. SuperPlane installation with Cloudflare Tunnel (SuperPlane Guest)

Identical procedure to the 32 GB runbook. Same v1.1.1 release, config-only mode, Caddy loopback patch, cloudflared tunnel, Access policy, owner setup.

### 9.1–9.6

Follow sections 9.1 through 9.6 of the 32 GB runbook exactly. The only difference is the SuperPlane VM has 8 GiB instead of 10 GiB.

**24 GB–specific notes:**

- Keep `SUPERPLANE_RUNNER_MAX_CAPACITY=1` and `SUPERPLANE_RUNNER_WARM_CAPACITY=0`. Do not increase max capacity. With 8 GiB, the core stack (app + Postgres + RabbitMQ + Caddy + Fleet Manager) consumes ~2–3 GiB at rest; the runner needs the remainder.
- If the runner OOMs during a task, resize SuperPlane to 10 GiB by stopping coding-02 first:

```bash
# On Mini:
limactl stop coding-02
limactl stop superplane
limactl edit superplane --memory=10   # if supported; otherwise recreate
limactl start superplane
```

Restart coding-02 at 4 GiB (or 2 GiB) after the runner completes.

- Monitor after every runner task:

```bash
ssh eddi-superplane
cd ~/services/superplane
docker stats --no-stream
free -h
sudo journalctl -k --since today | grep -Ei 'oom|out of memory|killed process'
```

## 10. Connect GitHub and Linear and test SuperPlane

Identical to the 32 GB runbook. Same GitHub App, Linear integration, test runner procedure and acceptance tests.

## 11. Day-to-day operations and capacity

### On the Mini

```bash
limactl list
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

### Operating policy (24 GB — stricter than 32 GB)

| Workload | Feasibility |
|---|---|
| Two interactive agents, light services | ✅ Normal — coding-01 + coding-02 |
| One interactive agent + heavy Nx build | ✅ Run on coding-01 only; coding-02 idle or stopped |
| Two agents + one SuperPlane runner | ⚠️ Peak load — monitor `memory_pressure` constantly |
| One agent + SuperPlane runner (expanded) | ✅ Stop coding-02, give SuperPlane 10 GiB |
| Three worktrees across two VMs | ⚠️ Only if third task is lightweight (review, planning) |
| Two full monorepo stacks + runner | ❌ Don't attempt — guaranteed memory pressure |
| Three VMs | ❌ Not supported on 24 GB |

**Critical thresholds:**
- macOS Memory Pressure **yellow**: stop coding-02 or reduce Docker services. Don't wait for red.
- macOS Memory Pressure **red**: immediately stop one VM. Investigate before restarting.
- Swap > 2 GiB sustained: you're oversubscribed. Reduce workload.
- Any guest OOM kill: `sudo journalctl -k --since today | grep -Ei 'oom|out of memory'` — reduce that VM's workload or resize.

**Recommended workflow:** run coding-01 always. Start coding-02 only when you have a second task. Stop coding-02 before dispatching a SuperPlane runner if the task is memory-intensive. Resume coding-02 after the runner completes.

For resizing:

```bash
limactl stop coding-02
limactl edit coding-02 --memory=3    # free 1 GiB for other uses
limactl start coding-02
```

SuperPlane status checks are identical to the 32 GB runbook.

## 12. Backups, restore and upgrades

Identical to the 32 GB runbook. Same state identification, cold backup procedure, restore exercise and upgrade process. The 24 GB hardware does not change backup strategy.

## 13. Troubleshooting matrix

Same matrix as the 32 GB runbook, plus:

| Problem | First checks / fix |
|---|---|
| Frequent swap / yellow memory pressure | Stop coding-02; reduce Docker services in coding-01; check `docker stats` for runaway containers; reduce Node heap sizes. |
| Runner fails with OOM | Stop coding-02, resize SuperPlane to 10 GiB, retry. Keep max capacity at 1. |
| Both coding VMs sluggish simultaneously | Don't run heavy builds in both at once. Stagger work or use one VM at a time for compile-heavy tasks. |
| Can't start coding-02 | Check `memory_pressure`; stop SuperPlane runner or reduce coding-01 services first. |

## 14. Final go-live checklist

- [ ] Mini enrolled, patched, encrypted, Ethernet connected, sleep/power settings documented.
- [ ] `hw.memsize` confirms 24 GiB; memory budget documented and understood.
- [ ] **Two** VMs created (not three); guest-native filesystems; no host home mounts.
- [ ] SuperPlane VM boots automatically after normal reboot; FileVault cold recovery tested.
- [ ] SSH and Tern remote connections work from MacBook outside LAN; UDP direct route validated.
- [ ] Tailscale policy prevents agent-to-agent/factory access.
- [ ] Independent Docker daemons; no host or factory socket mounted into coding guests.
- [ ] Two agent sessions can run in separate worktrees/VMs; reconnect preserves sessions.
- [ ] Both OMP and OpenCode verified; skills and Brain/Linear MCP tools tested.
- [ ] Separate scoped credentials; dev-only AWS roles; no production PII or deploy permissions.
- [ ] Node heap sizes capped in both coding VMs.
- [ ] Caddy only binds guest loopback on 8080; cloudflared healthy; no router open ports.
- [ ] Public SuperPlane HTTPS valid; Access + app auth; owner setup completed; signups blocked.
- [ ] Safari on iPhone accesses SuperPlane over cellular.
- [ ] GitHub App scoped to test repo; webhook delivered; PR protection enforced.
- [ ] Linear test issue triggers job; exact webhook path public; invalid requests rejected.
- [ ] Local ARM64 runner provisions one task and cleans up; second task queues.
- [ ] **Peak memory tested with two coding agents plus one runner; memory pressure stays green.** If yellow, documented which VM to stop.
- [ ] Encrypted off-Mini backup completed, restore tested, recovery documented.
- [ ] Version pins and ingress patches recorded; upgrade procedure verified.

## 15. Reference links

Identical to the 32 GB runbook. See that document for the full link list.

**Recommended implementation order:** same as the 32 GB edition. Finish the Mini baseline, provision coding-01 and get one Tern/OMP session working, duplicate for coding-02, then provision SuperPlane. **Capacity-test with both coding VMs and one runner before relying on the system** — 24 GB leaves less margin than 32 GB and you need to know your actual pressure points before committing to concurrent workloads.
