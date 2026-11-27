#!/usr/bin/env bash
# STAQ 1-Click Cluster Launcher for Linux (Fareed & CMG)

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COORD_SCRIPT="$SCRIPT_DIR/infra/cluster/coordinator.py"

echo "=========================================================="
echo "          STAQ DECENTRALIZED SERVER NETWORK               "
echo "               Lagos <---> Ilorin Mesh                    "
echo "=========================================================="
echo ""

# Identify who is running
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

echo ">> Starting node as: $NODE_NAME"

# Check Tailscale connectivity
if ! command -v tailscale &> /dev/null; then
    echo ""
    echo "[!] Tip: Tailscale is recommended to connect Lagos and Ilorin without router setup."
    echo "    To install: curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up"
    echo ""
fi

# Ensure Python3 is available
if ! command -v python3 &> /dev/null; then
    echo "ERROR: Python 3 is not installed. Please install python3."
    exit 1
fi

echo ">> Connecting to STAQ network..."
echo ""
python3 "$COORD_SCRIPT" run --node "$NODE_NAME"
