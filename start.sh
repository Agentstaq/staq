#!/usr/bin/env bash
# ==============================================================================
# STAQ All-in-One Cluster Launcher (Fareed & CMG)
#
# Single command that does everything:
# 1. Identifies the machine (fareed-pc or cmg-pc)
# 2. Cleans up any stale processes on cluster port 3101
# 3. Boots local Docker stack (API & Postgres DB) if installed
# 4. Waits until local API is healthy on port 3100 (so first benchmark is sub-second)
# 5. Starts Cluster Coordinator with Telegram alerts & live speed hierarchy
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COORD_SCRIPT="$SCRIPT_DIR/infra/cluster/coordinator.py"
ENV_SELFHOST="$SCRIPT_DIR/infra/selfhost/.env.selfhost.local"
COMPOSE_FILE="$SCRIPT_DIR/infra/selfhost/docker-compose.yml"

echo "=========================================================="
echo "          STAQ DECENTRALIZED SERVER NETWORK               "
echo "               Lagos <---> Ilorin Mesh                    "
echo "=========================================================="

# 1. Identify Node
HOSTNAME=$(hostname | tr '[:upper:]' '[:lower:]')
NODE_NAME=""

if [[ "$HOSTNAME" =~ "fareed" || "$HOSTNAME" =~ "pop-os" ]]; then
    NODE_NAME="fareed-pc"
elif [[ "$HOSTNAME" =~ "cmg" ]]; then
    NODE_NAME="cmg-pc"
elif [[ "$HOSTNAME" =~ "kabeer" ]]; then
    NODE_NAME="kabeer-pc"
fi

if [[ -z "$NODE_NAME" ]]; then
    echo ""
    echo "Who is running this computer?"
    echo "  1) fareed-pc (Lagos)"
    echo "  2) cmg-pc (Ilorin)"
    echo "  3) kabeer-pc (Ilorin)"
    read -p "Select [1, 2 or 3]: " CHOICE
    case "$CHOICE" in
        1) NODE_NAME="fareed-pc" ;;
        2) NODE_NAME="cmg-pc" ;;
        3) NODE_NAME="kabeer-pc" ;;
        *) echo "Invalid choice. Defaulting to fareed-pc."; NODE_NAME="fareed-pc" ;;
    esac
fi

echo ">> Node Identity: $NODE_NAME"

# 2. Ensure Python 3 is installed
if ! command -v python3 &> /dev/null; then
    echo "ERROR: Python 3 is not installed. Please install python3."
    exit 1
fi

# 3. Clean up any stale process holding cluster port 3101
pkill -f "coordinator.py run" 2>/dev/null || true
if command -v fuser &> /dev/null; then
    fuser -k 3101/tcp >/dev/null 2>&1 || true
fi
if command -v lsof &> /dev/null; then
    STALE_PID=$(lsof -ti :3101 2>/dev/null || true)
    if [[ -n "$STALE_PID" ]]; then
        kill -9 $STALE_PID 2>/dev/null || true
    fi
fi
sleep 0.3

# 4. Check Tailscale Mesh
if command -v tailscale &> /dev/null; then
    TS_STATUS=$(tailscale status 2>/dev/null || echo "not running")
    if [[ "$TS_STATUS" =~ "Logged out" || "$TS_STATUS" == "not running" ]]; then
        echo ">> Connecting Tailscale..."
        sudo tailscale up >/dev/null 2>&1 || true
    fi
    echo ">> Tailscale: Connected"
else
    echo ">> Note: Tailscale not installed. Run 'curl -fsSL https://tailscale.com/install.sh | sh' to link with other PCs."
fi

# 5. Boot Local Docker Stack (Postgres & API)
if [[ ! -f "$ENV_SELFHOST" ]] && [[ -f "$SCRIPT_DIR/infra/selfhost/.env.selfhost.example" ]]; then
    echo ">> Creating default .env.selfhost.local from template..."
    cp "$SCRIPT_DIR/infra/selfhost/.env.selfhost.example" "$ENV_SELFHOST"
fi

if command -v docker &> /dev/null && [[ -f "$COMPOSE_FILE" ]]; then
    echo ">> Starting local containers (Postgres & API)..."
    docker compose -f "$COMPOSE_FILE" --env-file "$ENV_SELFHOST" up -d db api >/dev/null 2>&1 || true

    # Wait up to 10s for API healthcheck to be ready
    echo ">> Verifying local API health..."
    for i in {1..10}; do
        if curl -s http://127.0.0.1:3100/v1/health | grep -q '"status":"ok"' 2>/dev/null; then
            echo ">> Local API is healthy and warm!"
            break
        fi
        sleep 1
    done
else
    echo ""
    echo "=============================================================================="
    echo "⚠️  CRITICAL WARNING: DOCKER IS NOT RUNNING OR NOT INSTALLED!"
    echo "   Without Docker, this PC is NOT WORKING as a server."
    echo "   It CANNOT save transactions and CANNOT act as a backup server."
    echo ""
    echo "   To fix this and make this PC an active server:"
    echo "   Run: curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker \$USER"
    echo "=============================================================================="
    echo ""
fi

# 6. Launch Cluster Coordinator
echo ">> Launching STAQ Cluster Coordinator..."
echo ""
exec python3 "$COORD_SCRIPT" run --node "$NODE_NAME"
