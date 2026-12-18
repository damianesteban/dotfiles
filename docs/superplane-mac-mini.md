# SuperPlane on a Mac Mini — Deployment Guide

## Architecture Decision

For SuperPlane on a single Mac mini, run its official Docker Compose install
inside a dedicated Ubuntu VM. This is the simplest path that uses the stock
installer's bundled Caddy, Fleet Manager, and local Docker runners.

If Kubernetes itself is part of the goal, K3s + ServiceLB + Traefik +
cert-manager is the stack to use. The part to verify before committing
SuperPlane to K3s is the runner provisioning model — the official single-VM
installer already wires up local Docker runners, and the documented Kubernetes
path (Enterprise license, EKS/AKS/GKE) provisions cloud runner VMs.

---

## Setup Steps

### 1. Create a Dedicated Ubuntu VM

On Apple Silicon, use arm64. Lima is the CLI option used by the bootstrap
script. The bootstrap creates the VM with:

```bash
limactl create --name=superplane --vm-type=vz --mount-type=virtiofs \
    --cpus=4 --memory=8 --disk=60 \
    template://ubuntu
limactl start superplane
```

**Bridged networking** (optional, for direct LAN access): If you want the VM
reachable on the LAN without port-forwarding through the Mac, create a Lima
config with a bridged network over Ethernet:

```yaml
# ~/.lima/superplane/lima.yaml (add to networks section)
networks:
  - interface: lima0
    # bridged over the Mac's Ethernet interface
    socket: ""
    vzNAT: false
```

Reserve the VM's IP in your router for stability.

**Auto-start after Mac reboot**: Lima VMs don't start automatically. Add a
launch agent:

```bash
cat > ~/Library/LaunchAgents/com.lima.superplane.plist << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.lima.superplane</string>
    <key>ProgramArguments</key>
    <array>
        <string>/opt/homebrew/bin/limactl</string>
        <string>start</string>
        <string>superplane</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/tmp/lima-superplane.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/lima-superplane.log</string>
</dict>
</plist>
EOF
launchctl load ~/Library/LaunchAgents/com.lima.superplane.plist
```

### 2. Point a Stable Hostname at It

If you have a reachable public IP, point `superplane.example.com` at it and
forward TCP 80 and 443 to the VM. The stock installer includes Caddy and
requests the HTTPS certificate automatically. A stable public HTTPS URL also
lets GitHub reach SuperPlane's webhook and setup endpoints.

**Behind CGNAT or can't forward ports?** Use a **Cloudflare Tunnel**:

```bash
# Inside the Lima VM
limactl shell superplane

# Install cloudflared
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
  | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] \
  https://pkg.cloudflare.com/cloudflared $(lsb_release -cs) main" \
  | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install -y cloudflared

# Authenticate and create tunnel
cloudflared tunnel login
cloudflared tunnel create superplane
cloudflared tunnel route dns superplane superplane.example.com

# Run as a service
sudo cloudflared service install
```

Cloudflare handles browser-facing TLS at its edge, and `cloudflared` connects
outbound from the VM. This changes the HTTPS setup from the stock public
install.

If you specifically need a **Let's Encrypt certificate on the VM**, use
**DNS-01** with an ACME client that supports your DNS provider. DNS-01 can
issue a certificate without inbound port 80, while the tunnel supplies the
actual webhook connectivity.

### 3. Start with One Concurrent Runner

SuperPlane budgets per concurrent runner:

| Resource | Per Runner |
|----------|-----------|
| vCPUs    | 2         |
| RAM      | 8 GB      |
| Disk     | 30 GB     |

The default maximum of five runners can consume up to **40 GB of RAM** for
runners alone. On a **16 GB Mac mini**, cap concurrency at one:

```bash
limactl shell superplane
cd ~/superplane

SUPERPLANE_RUNNER_MAX_CAPACITY=1 \
SUPERPLANE_RUNNER_WARM_CAPACITY=1 \
./install.sh
```

Run a real repository task before increasing capacity.

On a **64 GB Mac mini** you could safely run 2–3 concurrent runners with the
VM sized at `--memory=32` or more.

### 4. Install SuperPlane

```bash
limactl shell superplane
cd ~/superplane && ./install.sh
# Enter your hostname when prompted (without https://)
```

Then open `https://superplane.example.com/setup` to create the owner account.

---

## Kubernetes Alternative (K3s)

If you want a Kubernetes lab or plan to host several services beyond
SuperPlane, use single-node K3s inside the Lima VM.

```bash
limactl shell superplane
curl -sfL https://get.k3s.io | sh -
```

K3s ships with:

| Component      | What it does on the Mac mini |
|----------------|------------------------------|
| **ServiceLB**  | Exposes a LoadBalancer Service on the VM's IP and available host ports. The bundled Traefik uses 80 and 443. |
| **Traefik**    | Routes HTTPS requests by hostname or path to services in the cluster. One VM IP can serve several apps. |

Add these yourself:

| Component        | What it does |
|------------------|--------------|
| **cert-manager** | Issues and renews Let's Encrypt certificates. Use HTTP-01 if public port 80 reaches Traefik, or DNS-01 for DNS-based validation or wildcard certs. |
| **MetalLB**      | Gives services separate LAN IPs from a pool you reserve. Only needed if you actually need those extra IPs. |

**Important**: SuperPlane's documented Kubernetes install requires an
Enterprise license and targets EKS, AKS, and GKE. Running it on K3s would be
a custom deployment — you'd need to figure out how Fleet Manager provisions
runners. The Docker Compose path is the supported community option.

---

## Recommendation

**Start here**: Ubuntu VM → Docker Compose → bundled Caddy → one runner.

**Move to K3s** only if Kubernetes itself is a goal or you need to run
multiple services with shared ingress, TLS, and scheduling.
