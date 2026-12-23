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

**24 GB note:** always set `SUPERPLANE_RUNNER_MAX_CAPACITY=1` and `SUPERPLANE_RUNNER_WARM_CAPACITY=0`. With 8 GiB the core stack consumes ~2–3 GiB at rest; the runner needs the remainder. Do not increase max capacity on this hardware.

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

### 9.7 24 GB–specific capacity notes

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

**24 GB note:** on this hardware, running a runner task while both coding VMs are active is peak load. Monitor `memory_pressure` on the host during the first few runner tests. If pressure goes yellow, stop coding-02 before dispatching runner tasks as a standard practice.

**Acceptance test:** a labelled test Linear issue can trigger a SuperPlane job, the job creates a safe change on a branch in a test repo, a PR opens, and GitHub webhook status returns. Test both original and duplicate delivery behavior; automation should be idempotent and avoid opening multiple PRs for the same issue. Require approval for merge, deploy, or production access; do not turn a generic issue webhook into unattended arbitrary command execution.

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
