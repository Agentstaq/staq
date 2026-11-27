#!/usr/bin/env bash
# Simulates all 3 cluster nodes (fareed-pc, kabeer-pc, cmg-pc) on this machine
# using loopback ports to demonstrate live gossip, speed benchmarking,
# dynamic hierarchy ranking, and automatic failover in real-time.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_SIM="$SCRIPT_DIR/cluster_config.sim.json"

cat << 'EOF' > "$CONFIG_SIM"
{
  "cluster_name": "staq-simulation-cluster",
  "auth_secret": "sim-secret-12345",
  "heartbeat_interval_seconds": 3,
  "heartbeat_timeout_seconds": 9,
  "hysteresis_threshold_pct": 20.0,
  "hysteresis_min_cycles": 2,
  "weights": {
    "api_latency": 0.35,
    "rpc_latency": 0.35,
    "db_latency": 0.20,
    "cpu_load": 0.10
  },
  "nodes": [
    {
      "name": "fareed-pc",
      "mesh_ip": "127.0.0.1",
      "cluster_port": 3201,
      "api_port": 3001,
      "priority_tiebreaker": 1,
      "cloudflare_tunnel_id": "fareed-tunnel-sim"
    },
    {
      "name": "kabeer-pc",
      "mesh_ip": "127.0.0.1",
      "cluster_port": 3202,
      "api_port": 3002,
      "priority_tiebreaker": 2,
      "cloudflare_tunnel_id": "kabeer-tunnel-sim"
    },
    {
      "name": "cmg-pc",
      "mesh_ip": "127.0.0.1",
      "cluster_port": 3203,
      "api_port": 3003,
      "priority_tiebreaker": 3,
      "cloudflare_tunnel_id": "cmg-tunnel-sim"
    }
  ]
}
EOF

echo "================================================================="
echo " Starting STAQ 3-Node Cluster Simulation (fareed-pc, kabeer-pc, cmg-pc)"
echo " Press Ctrl+C at any time to stop all nodes."
echo "================================================================="

cleanup() {
  echo ""
  echo "Stopping simulation nodes..."
  kill $(jobs -p) 2>/dev/null || true
  rm -f "$CONFIG_SIM"
  echo "All nodes stopped."
}
trap cleanup EXIT INT TERM

# Start Kabeer and CMG in background
python3 "$SCRIPT_DIR/coordinator.py" run --node kabeer-pc --config "$CONFIG_SIM" --interval 3 &
PID_KABEER=$!

python3 "$SCRIPT_DIR/coordinator.py" run --node cmg-pc --config "$CONFIG_SIM" --interval 3 &
PID_CMG=$!

sleep 1

# Run Fareed in foreground so user sees live output
python3 "$SCRIPT_DIR/coordinator.py" run --node fareed-pc --config "$CONFIG_SIM" --interval 3
