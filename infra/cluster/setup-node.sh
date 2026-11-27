#!/usr/bin/env bash
# One-command bootstrap script for joining a PC to the STAQ Decentralized Cluster
# Usage: ./setup-node.sh [fareed-pc|kabeer-pc|cmg-pc]

set -euo pipefail

NODE_NAME="${1:-}"

if [[ -z "$NODE_NAME" ]]; then
  echo "Usage: $0 [fareed-pc | kabeer-pc | cmg-pc]"
  exit 1
fi

echo "=========================================================="
echo " Bootstrapping STAQ Cluster Node: $NODE_NAME"
echo "=========================================================="

# Check requirements
for cmd in docker python3; do
  if ! command -v "$cmd" &> /dev/null; then
    echo "ERROR: Required tool '$cmd' is not installed."
    exit 1
  fi
done

# Ensure cluster config exists
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ ! -f "$SCRIPT_DIR/cluster_config.json" ]]; then
  echo "Creating cluster_config.json from template..."
  cp "$SCRIPT_DIR/cluster_config.example.json" "$SCRIPT_DIR/cluster_config.json"
fi

echo "Setting STAQ_NODE_NAME=$NODE_NAME..."
export STAQ_NODE_NAME="$NODE_NAME"

echo "Building and starting cluster containers..."
docker compose -f "$SCRIPT_DIR/docker-compose.cluster.yml" up -d --build

echo ""
echo "Starting Cluster Coordinator Daemon..."
python3 "$SCRIPT_DIR/coordinator.py" run --node "$NODE_NAME"
