#!/usr/bin/env python3
"""STAQ Decentralized Cluster Coordinator.

Manages autonomous multi-node self-hosting across 3 computers:
  fareed-pc, kabeer-pc, cmg-pc

Features:
- P2P Gossip & Heartbeat with HMAC-SHA256 authentication.
- Continuous real-time speed & latency benchmarking:
    * Local API /v1/health latency
    * Base blockchain RPC latency (eth_blockNumber)
    * Local Postgres query latency
    * System CPU load
- Speed Hierarchy Engine:
    * Ranks active nodes by Composite Performance Score (lower is faster)
    * Automatically elects the fastest live node as Primary Leader
    * Hysteresis / Anti-flapping: prevents oscillation between close scores
- Automatic Failover:
    * If Primary drops (3 missed heartbeats), Standby promotes immediately
    * Cloudflare Tunnel / DNS routing steering
- Dynamic Mesh Reverse Proxy:
    * If traffic hits a Standby node during DNS transition, transparently
      proxies to the elected Leader over the mesh.

Usage:
  python3 infra/cluster/coordinator.py run [--node NAME] [--config PATH]
  python3 infra/cluster/coordinator.py status [--config PATH]
  python3 infra/cluster/coordinator.py benchmark [--config PATH]
  python3 infra/cluster/coordinator.py test-failover
"""

import argparse
import base64
import hashlib
import hmac
import http.server
import json
import os
import shutil
import socket
import socketserver
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
from telegram_notifier import TelegramNotifier

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
DEFAULT_CONFIG_PATH = HERE / "cluster_config.json"
EXAMPLE_CONFIG_PATH = HERE / "cluster_config.example.json"
LOCAL_ENV_PATH = REPO / "infra/selfhost/.env.selfhost.local"


# --- Data Structures ---

@dataclass
class NodeBenchmark:
    api_latency_ms: float
    rpc_latency_ms: float
    db_latency_ms: float
    cpu_load_factor: float
    composite_score: float
    block_number: int
    timestamp: float
    healthy: bool
    has_docker: bool = True


@dataclass
class NodeState:
    name: str
    mesh_ip: str
    cluster_port: int
    api_port: int
    priority_tiebreaker: int
    cloudflare_tunnel_id: str
    is_alive: bool = False
    last_heartbeat: float = 0.0
    latest_benchmark: Optional[NodeBenchmark] = None
    rank: int = 99
    role: str = "standby"  # "primary" | "standby" | "down"


# --- Config Loader ---

def load_config(config_path: Optional[Path] = None) -> dict:
    target = config_path or (DEFAULT_CONFIG_PATH if DEFAULT_CONFIG_PATH.exists() else EXAMPLE_CONFIG_PATH)
    if not target.exists():
        raise FileNotFoundError(f"Cluster config not found at {target}")
    with open(target, "r") as f:
        return json.load(f)


def compute_speed_tag(score: Optional[float], is_alive: bool, has_docker: bool = True) -> str:
    """Human-friendly speed rating for non-technical users."""
    if not is_alive or score is None:
        return "OFFLINE"
    if not has_docker:
        return "NO DOCKER ⚠️"
    if score < 800:
        return "FAST ⚡"
    if score <= 1500:
        return "AVERAGE 🟡"
    return "SLOW 🐢"


def get_local_node_name(config: dict, explicit_name: Optional[str] = None) -> str:
    if explicit_name:
        return explicit_name
    env_name = os.getenv("STAQ_NODE_NAME")
    if env_name:
        return env_name
    hostname = socket.gethostname().lower()
    for n in config["nodes"]:
        if n["name"].lower() in hostname or hostname in n["name"].lower():
            return n["name"]
    # Fallback to first node
    return config["nodes"][0]["name"]


def read_env(path: Path) -> dict:
    if not path.exists():
        return {}
    values = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            values[k.strip()] = v.strip().strip("'\"")
    return values


# --- Cryptographic Security (HMAC-SHA256) ---

def sign_payload(secret: str, payload_bytes: bytes) -> str:
    return hmac.new(secret.encode("utf-8"), payload_bytes, hashlib.sha256).hexdigest()


def verify_signature(secret: str, payload_bytes: bytes, signature: str) -> bool:
    expected = sign_payload(secret, payload_bytes)
    return hmac.compare_digest(expected, signature)


# --- Benchmarking Engine ---

class BenchmarkEngine:
    """Measures performance metrics on the local machine to determine speed ranking."""

    def __init__(self, config: dict, env_vars: Optional[dict] = None):
        self.config = config
        self.weights = config.get("weights", {
            "api_latency": 0.35,
            "rpc_latency": 0.35,
            "db_latency": 0.20,
            "cpu_load": 0.10,
        })
        self.env = env_vars or read_env(LOCAL_ENV_PATH)
        self.rpc_url = self.env.get("BASE_RPC_PRIMARY", "https://mainnet.base.org")
        self.api_url = "http://127.0.0.1:3100/v1/health"
        self.db_container = "staq-prod-db"

    def measure_api_latency(self) -> Tuple[float, bool]:
        start = time.perf_counter()
        try:
            req = urllib.request.Request(self.api_url, headers={"User-Agent": "staq-cluster-probe"})
            with urllib.request.urlopen(req, timeout=3.0) as resp:
                elapsed_ms = (time.perf_counter() - start) * 1000.0
                body = json.loads(resp.read().decode())
                is_ok = resp.status == 200 and body.get("status") == "ok"
                return round(elapsed_ms, 2), is_ok
        except Exception:
            # If local API isn't running or times out
            return 999.0, False

    def measure_rpc_latency(self) -> Tuple[float, int, bool]:
        payload = json.dumps({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "eth_blockNumber",
            "params": []
        }).encode("utf-8")
        start = time.perf_counter()
        try:
            req = urllib.request.Request(
                self.rpc_url,
                data=payload,
                headers={"Content-Type": "application/json", "User-Agent": "staq-cluster-probe"}
            )
            with urllib.request.urlopen(req, timeout=4.0) as resp:
                elapsed_ms = (time.perf_counter() - start) * 1000.0
                body = json.loads(resp.read().decode())
                block_hex = body.get("result", "0x0")
                block_num = int(block_hex, 16)
                return round(elapsed_ms, 2), block_num, True
        except Exception:
            return 999.0, 0, False

    def measure_db_latency(self) -> Tuple[float, bool]:
        start = time.perf_counter()
        try:
            proc = subprocess.run(
                ["docker", "exec", "-i", self.db_container, "psql", "-U", "staq", "-d", "staq", "-At", "-c", "SELECT 1;"],
                capture_output=True,
                timeout=3.0
            )
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            is_ok = proc.returncode == 0 and proc.stdout.strip() == b"1"
            return round(elapsed_ms, 2), is_ok
        except Exception:
            return 500.0, False

    def measure_cpu_load(self) -> float:
        try:
            load1, _, _ = os.getloadavg()
            cpu_count = os.cpu_count() or 1
            load_factor = load1 / cpu_count
            return round(load_factor, 2)
        except Exception:
            return 0.50

    def compute_composite_score(self, api_ms: float, rpc_ms: float, db_ms: float, cpu_load: float) -> float:
        w = self.weights
        score = (
            w["api_latency"] * api_ms +
            w["rpc_latency"] * rpc_ms +
            w["db_latency"] * db_ms +
            w["cpu_load"] * (cpu_load * 100.0)
        )
        return round(score, 2)

    def run_benchmark(self) -> NodeBenchmark:
        api_ms, api_ok = self.measure_api_latency()
        rpc_ms, block_num, rpc_ok = self.measure_rpc_latency()
        db_ms, db_ok = self.measure_db_latency()
        cpu_load = self.measure_cpu_load()

        # If key critical services fail, assign high penalty score
        healthy = rpc_ok  # RPC is mandatory
        if not api_ok:
            api_ms = max(api_ms, 500.0)
        if not db_ok:
            db_ms = max(db_ms, 500.0)

        score = self.compute_composite_score(api_ms, rpc_ms, db_ms, cpu_load)
        has_docker = bool(db_ok and api_ok)

        return NodeBenchmark(
            api_latency_ms=api_ms,
            rpc_latency_ms=rpc_ms,
            db_latency_ms=db_ms,
            cpu_load_factor=cpu_load,
            composite_score=score,
            block_number=block_num,
            timestamp=time.time(),
            healthy=healthy,
            has_docker=has_docker
        )


# --- Speed Hierarchy & Consensus Engine ---

class HierarchyEngine:
    """Evaluates peer performance reports, computes the cluster hierarchy, and elects the primary leader."""

    def __init__(self, config: dict):
        self.config = config
        self.heartbeat_timeout = config.get("heartbeat_timeout_seconds", 60)
        self.hysteresis_threshold_pct = config.get("hysteresis_threshold_pct", 20.0)
        self.hysteresis_min_cycles = config.get("hysteresis_min_cycles", 3)
        self.challenger_win_counts: Dict[str, int] = {}
        self.current_leader: Optional[str] = None

    def evaluate(self, nodes: Dict[str, NodeState], now: Optional[float] = None) -> Tuple[List[str], Optional[str]]:
        """Returns (ranked_node_names, elected_leader_name).

        Fastest healthy node is Rank 1.
        """
        now = now or time.time()

        # 1. Determine liveness
        alive_nodes: List[NodeState] = []
        for name, node in nodes.items():
            time_since_hb = now - node.last_heartbeat
            is_recent = time_since_hb <= self.heartbeat_timeout
            has_benchmark = node.latest_benchmark is not None
            is_healthy = has_benchmark and node.latest_benchmark.healthy

            if is_recent and is_healthy:
                node.is_alive = True
                alive_nodes.append(node)
            else:
                node.is_alive = False
                node.role = "down"
                node.rank = 99

        if not alive_nodes:
            self.current_leader = None
            return [], None

        # 2. Sort alive nodes by composite_score ascending (lowest score = fastest)
        sorted_nodes = sorted(
            alive_nodes,
            key=lambda n: (
                n.latest_benchmark.composite_score if n.latest_benchmark else 9999.0,
                n.priority_tiebreaker
            )
        )

        ranked_names = [n.name for n in sorted_nodes]
        for rank_idx, node in enumerate(sorted_nodes, start=1):
            node.rank = rank_idx

        # A node is eligible to be PRIMARY LEADER only if its local Docker stack (API and DB) is running!
        def is_docker_ready(n: NodeState) -> bool:
            bm = n.latest_benchmark
            if not bm:
                return False
            if hasattr(bm, "has_docker") and bm.has_docker is not None:
                return bool(bm.has_docker)
            return bm.db_latency_ms < 500.0

        eligible_for_leadership = [n for n in sorted_nodes if is_docker_ready(n)]
        if not eligible_for_leadership:
            self.current_leader = None
            for node in alive_nodes:
                node.role = "monitor"
            return ranked_names, None

        fastest_node = eligible_for_leadership[0]

        # 3. Apply Hysteresis for Leader Election
        # If no current leader or current leader is dead, fastest takes over immediately
        if self.current_leader is None or self.current_leader not in [n.name for n in alive_nodes]:
            self.current_leader = fastest_node.name
            self.challenger_win_counts.clear()
        elif fastest_node.name != self.current_leader:
            # A challenger is faster than the current leader.
            # Must exceed threshold by hysteresis_threshold_pct for N cycles.
            leader_node = nodes[self.current_leader]
            leader_score = leader_node.latest_benchmark.composite_score if leader_node.latest_benchmark else 9999.0
            challenger_score = fastest_node.latest_benchmark.composite_score if fastest_node.latest_benchmark else 9999.0

            if leader_score > 0:
                improvement_pct = ((leader_score - challenger_score) / leader_score) * 100.0
            else:
                improvement_pct = 0.0

            if improvement_pct >= self.hysteresis_threshold_pct:
                count = self.challenger_win_counts.get(fastest_node.name, 0) + 1
                self.challenger_win_counts[fastest_node.name] = count
                if count >= self.hysteresis_min_cycles:
                    # Challenger has consistently beaten leader
                    self.current_leader = fastest_node.name
                    self.challenger_win_counts.clear()
            else:
                self.challenger_win_counts[fastest_node.name] = 0
        else:
            # Current leader is still the fastest
            self.challenger_win_counts.clear()

        # Update roles
        for node in alive_nodes:
            has_docker = is_docker_ready(node)
            if not has_docker:
                node.role = "monitor"
            elif node.name == self.current_leader:
                node.role = "primary"
            else:
                node.role = "standby"

        return ranked_names, self.current_leader


# --- Ingress & Failover Actions ---

class IngressManager:
    """Manages Cloudflare routing and PostgreSQL promotion during failovers."""

    def __init__(self, local_node_name: str, config: dict):
        self.node_name = local_node_name
        self.config = config

    def promote_local_node_to_primary(self, has_docker: bool = True) -> bool:
        """Promotes this node to serve public traffic as Primary Leader."""
        if not has_docker:
            print(f"\n[INGRESS BLOCKED] Cannot promote {self.node_name} to primary: Docker is NOT running!", flush=True)
            return False

        print(f"\n[LEADER PROMOTION] *** Promoting {self.node_name} to PRIMARY LEADER ***", flush=True)

        # 1. Promote Postgres DB if running in standby
        try:
            subprocess.run(
                ["docker", "exec", "staq-prod-db", "pg_ctl", "promote"],
                capture_output=True,
                timeout=5
            )
            print("  -> PostgreSQL promoted to read-write mode.", flush=True)
        except Exception as e:
            print(f"  -> DB promotion notice: {e}", flush=True)

        # 2. Update Cloudflare DNS / Tunnel route
        try:
            node_cfg = next((n for n in self.config["nodes"] if n["name"] == self.node_name), None)
            tunnel_id = node_cfg.get("cloudflare_tunnel_id", "") if node_cfg else ""
            if tunnel_id and shutil.which("cloudflared"):
                proc = subprocess.run(
                    ["cloudflared", "tunnel", "route", "dns", "--overwrite-dns", tunnel_id, "api.agentstaq.xyz"],
                    capture_output=True,
                    timeout=10
                )
                if proc.returncode == 0:
                    print(f"  -> Ingress successfully routed to {self.node_name} (tunnel: {tunnel_id})", flush=True)
                else:
                    err_msg = proc.stderr.decode(errors="replace").strip()
                    print(f"  -> Ingress route warning: {err_msg}", flush=True)
            else:
                print(f"  -> Ingress pointing to {self.node_name} (tunnel: {tunnel_id})", flush=True)
            return True
        except Exception as e:
            print(f"  -> Ingress update error: {e}", flush=True)
            return False

    def demote_local_node_to_standby(self, current_leader: str) -> None:
        """Configures this node to operate as Standby replica."""
        print(f"\n[STANDBY DEMOTION] Node {self.node_name} operating as STANDBY (Primary: {current_leader})", flush=True)


# --- Cluster Daemon ---

class ClusterDaemon:
    """The main background daemon running on each cluster node."""

    def __init__(self, config_path: Optional[Path] = None, explicit_node_name: Optional[str] = None):
        self.config = load_config(config_path)
        self.secret = self.config.get("auth_secret", "staq-mesh-default-secret")
        self.node_name = get_local_node_name(self.config, explicit_node_name)
        self.benchmark_engine = BenchmarkEngine(self.config)
        self.hierarchy_engine = HierarchyEngine(self.config)
        self.ingress_manager = IngressManager(self.node_name, self.config)

        # Initialize node states
        self.nodes: Dict[str, NodeState] = {}
        for n in self.config["nodes"]:
            self.nodes[n["name"]] = NodeState(
                name=n["name"],
                mesh_ip=n["mesh_ip"],
                cluster_port=n.get("cluster_port", 3101),
                api_port=n.get("api_port", 3000),
                priority_tiebreaker=n.get("priority_tiebreaker", 99),
                cloudflare_tunnel_id=n.get("cloudflare_tunnel_id", "")
            )

        self.local_node = self.nodes[self.node_name]
        self.running = False
        self.server: Optional[socketserver.TCPServer] = None
        self.last_known_leader: Optional[str] = None

        bot_token = self.config.get("telegram_bot_token") or os.getenv("TELEGRAM_BOT_TOKEN")
        chat_id = self.config.get("telegram_chat_id") or os.getenv("TELEGRAM_CHAT_ID")
        self.notifier = TelegramNotifier(bot_token, chat_id)
        self.node_liveness_cache: Dict[str, bool] = {}

    def start_http_server(self) -> None:
        daemon_self = self

        class GossipHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                return  # Suppress normal log spam

            def do_GET(self):
                if self.path == "/cluster/state":
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    data = daemon_self.get_cluster_status_dict()
                    self.wfile.write(json.dumps(data, indent=2).encode())
                elif self.path.startswith("/cluster/proxy/"):
                    # Transparent mesh proxy: if request arrives at a standby node,
                    # forward to the elected primary leader!
                    leader_name = daemon_self.hierarchy_engine.current_leader
                    if leader_name and leader_name != daemon_self.node_name:
                        leader_node = daemon_self.nodes[leader_name]
                        target_url = f"http://{leader_node.mesh_ip}:{leader_node.api_port}/{self.path[15:]}"
                        try:
                            req = urllib.request.Request(target_url, headers=dict(self.headers))
                            with urllib.request.urlopen(req, timeout=5) as resp:
                                self.send_response(resp.status)
                                for k, v in resp.headers.items():
                                    self.send_header(k, v)
                                self.end_headers()
                                self.wfile.write(resp.read())
                                return
                        except Exception as e:
                            self.send_response(502)
                            self.end_headers()
                            self.wfile.write(f"Proxy to primary leader failed: {e}".encode())
                            return
                    self.send_response(404)
                    self.end_headers()
                else:
                    self.send_response(404)
                    self.end_headers()

            def do_POST(self):
                if self.path == "/cluster/heartbeat":
                    content_len = int(self.headers.get("Content-Length", 0))
                    body = self.rfile.read(content_len)
                    auth_sig = self.headers.get("X-STAQ-Signature", "")

                    if not verify_signature(daemon_self.secret, body, auth_sig):
                        self.send_response(401)
                        self.end_headers()
                        self.wfile.write(b'{"error": "invalid signature"}')
                        return

                    payload = json.loads(body.decode())
                    sender_name = payload.get("node_name")
                    if sender_name in daemon_self.nodes:
                        bm_data = payload.get("benchmark", {})
                        if "has_docker" not in bm_data:
                            bm_data["has_docker"] = bm_data.get("db_latency_ms", 500.0) < 500.0
                        bm = NodeBenchmark(**bm_data)
                        node = daemon_self.nodes[sender_name]
                        node.last_heartbeat = time.time()
                        node.latest_benchmark = bm
                        node.is_alive = True

                    resp_data = {
                        "status": "ok",
                        "node_name": daemon_self.node_name,
                        "active_leader": daemon_self.hierarchy_engine.current_leader,
                        "benchmark": asdict(daemon_self.local_node.latest_benchmark) if daemon_self.local_node.latest_benchmark else None
                    }
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps(resp_data).encode("utf-8"))
                else:
                    self.send_response(404)
                    self.end_headers()

        port = self.local_node.cluster_port
        try:
            socketserver.TCPServer.allow_reuse_address = True
            self.server = socketserver.TCPServer(("0.0.0.0", port), GossipHandler)
            threading.Thread(target=self.server.serve_forever, daemon=True).start()
            print(f"[GOSSIP SERVER] Listening on 0.0.0.0:{port} (Node: {self.node_name})", flush=True)
        except Exception as e:
            print(f"[ERROR] Could not bind to cluster port {port}: {e}", flush=True)

    def send_heartbeat_to_peer(self, peer: NodeState, benchmark: NodeBenchmark) -> None:
        if peer.name == self.node_name:
            return
        payload = json.dumps({
            "node_name": self.node_name,
            "benchmark": asdict(benchmark),
            "sent_at": time.time()
        }).encode("utf-8")

        sig = sign_payload(self.secret, payload)
        host = peer.mesh_ip
        url = f"http://{host}:{peer.cluster_port}/cluster/heartbeat"

        try:
            req = urllib.request.Request(
                url,
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "X-STAQ-Signature": sig,
                    "User-Agent": "staq-coordinator"
                }
            )
            with urllib.request.urlopen(req, timeout=2.5) as resp:
                if resp.status == 200:
                    resp_data = json.loads(resp.read().decode())
                    peer_bm_data = resp_data.get("benchmark")
                    if peer_bm_data and peer.name in self.nodes:
                        if "has_docker" not in peer_bm_data:
                            peer_bm_data["has_docker"] = peer_bm_data.get("db_latency_ms", 500.0) < 500.0
                        peer_bm = NodeBenchmark(**peer_bm_data)
                        peer.latest_benchmark = peer_bm
                        peer.last_heartbeat = time.time()
                        peer.is_alive = True

                    active_leader = resp_data.get("active_leader")
                    if active_leader and not self.hierarchy_engine.current_leader:
                        self.hierarchy_engine.current_leader = active_leader
                        self.last_known_leader = active_leader
        except Exception:
            # Expected if peer is down
            pass

    def get_cluster_status_dict(self) -> dict:
        now = time.time()
        nodes_status = []
        for name, node in self.nodes.items():
            bm = node.latest_benchmark
            if bm:
                has_docker = getattr(bm, "has_docker", None)
                if has_docker is None:
                    has_docker = bm.db_latency_ms < 500.0
            else:
                has_docker = False
            speed_tag = compute_speed_tag(bm.composite_score if bm else None, node.is_alive, has_docker=has_docker)
            nodes_status.append({
                "name": name,
                "role": node.role,
                "rank": node.rank,
                "is_alive": node.is_alive,
                "speed_tag": speed_tag,
                "mesh_ip": node.mesh_ip,
                "last_seen_sec_ago": round(now - node.last_heartbeat, 1) if node.last_heartbeat > 0 else None,
                "score": bm.composite_score if bm else None,
                "api_latency_ms": bm.api_latency_ms if bm else None,
                "rpc_latency_ms": bm.rpc_latency_ms if bm else None,
                "db_latency_ms": bm.db_latency_ms if bm else None,
                "cpu_load": bm.cpu_load_factor if bm else None,
                "block_number": bm.block_number if bm else None,
            })

        return {
            "local_node": self.node_name,
            "active_leader": self.hierarchy_engine.current_leader,
            "timestamp": now,
            "nodes": sorted(nodes_status, key=lambda x: (x["rank"], x["name"]))
        }

    def print_status_table(self) -> None:
        status = self.get_cluster_status_dict()
        print("\n" + "=" * 90)
        print(f" STAQ DECENTRALIZED CLUSTER STATUS (Local Node: {self.node_name})")
        print(f" Active Primary Leader: {status['active_leader'] or 'NONE (Election in progress)'}")
        print("=" * 90)
        print(f"{'NODE':<12} {'ROLE':<10} {'RANK':<6} {'SPEED':<14} {'STATUS':<12} {'SCORE':<8} {'API (ms)':<10} {'RPC (ms)':<10} {'DB (ms)':<10} {'LOAD'}")
        print("-" * 95)
        for n in status["nodes"]:
            role_disp = n["role"].upper()
            if not n["is_alive"]:
                status_disp = "DOWN"
            elif role_disp == "MONITOR":
                status_disp = "NO-DOCKER"
            else:
                status_disp = "ALIVE"
            speed_disp = n["speed_tag"]
            score_disp = f"{n['score']:.1f}" if n["score"] is not None else "--"
            api_disp = f"{n['api_latency_ms']:.1f}" if n["api_latency_ms"] is not None else "--"
            rpc_disp = f"{n['rpc_latency_ms']:.1f}" if n["rpc_latency_ms"] is not None else "--"
            db_disp = f"{n['db_latency_ms']:.1f}" if n["db_latency_ms"] is not None else "--"
            load_disp = f"{n['cpu_load']:.2f}" if n["cpu_load"] is not None else "--"

            print(f"{n['name']:<12} {role_disp:<10} {n['rank']:<6} {speed_disp:<14} {status_disp:<12} {score_disp:<8} {api_disp:<10} {rpc_disp:<10} {db_disp:<10} {load_disp}")
        print("=" * 95)
        has_monitors = any(n["role"].lower() == "monitor" for n in status["nodes"])
        if has_monitors:
            print("⚠️  CRITICAL WARNING: Nodes marked 'MONITOR' are NOT WORKING as servers!")
            print("   Without Docker running, a PC cannot store database state or process user saves.")
            print("   To make that PC an active server: launch Docker Desktop (Windows) or start Docker (Linux).")
            print("=" * 95 + "\n")

    def run_cycle(self) -> None:
        # 1. Benchmark self
        bm = self.benchmark_engine.run_benchmark()
        now = time.time()
        self.local_node.last_heartbeat = now
        self.local_node.latest_benchmark = bm
        self.local_node.is_alive = True

        # 2. Gossip heartbeat to peers asynchronously in background threads
        # so DNS timeouts on offline peers NEVER block the local cycle!
        for peer in self.nodes.values():
            if peer.name != self.node_name:
                threading.Thread(
                    target=self.send_heartbeat_to_peer,
                    args=(peer, bm),
                    daemon=True
                ).start()

        # 3. Evaluate speed hierarchy and leadership
        ranked, leader = self.hierarchy_engine.evaluate(self.nodes, now=now)

        # 4. Check node state transitions (ALIVE <-> DOWN)
        for name, node in self.nodes.items():
            prev_alive = self.node_liveness_cache.get(name)
            if prev_alive is not None and prev_alive != node.is_alive:
                if not node.is_alive:
                    self.notifier.notify_node_down(name, "Heartbeat timed out or node unreachable")
                else:
                    score = node.latest_benchmark.composite_score if node.latest_benchmark else None
                    self.notifier.notify_node_recovered(name, score)
            self.node_liveness_cache[name] = node.is_alive

        # 5. Detect leader transition
        if leader != self.last_known_leader:
            reason = "Cluster initialization" if self.last_known_leader is None else (
                f"Previous leader '{self.last_known_leader}' is unreachable"
                if not getattr(self.nodes.get(self.last_known_leader), "is_alive", False)
                else f"Node '{leader}' is faster with lower latency"
            )
            leader_score = (
                self.nodes[leader].latest_benchmark.composite_score
                if (leader and leader in self.nodes and self.nodes[leader].latest_benchmark)
                else None
            )
            self.notifier.notify_leader_switch(
                prev_leader=self.last_known_leader,
                new_leader=leader or "NONE",
                reason=reason,
                score=leader_score,
                all_nodes=self.get_cluster_status_dict()["nodes"]
            )

            if leader == self.node_name:
                bm = self.local_node.latest_benchmark
                has_docker = getattr(bm, "has_docker", False) if bm else False
                self.ingress_manager.promote_local_node_to_primary(has_docker=has_docker)
            elif self.last_known_leader == self.node_name:
                self.ingress_manager.demote_local_node_to_standby(leader or "unknown")
            self.last_known_leader = leader

        # 6. Check 6-hour periodic summary
        self.notifier.check_and_send_periodic_report(self.get_cluster_status_dict())

    def discover_peers_at_boot(self, timeout_sec: float = 3.0) -> None:
        """Proactively polls existing peers at startup to sync cluster state before the first evaluation cycle."""
        threads = []
        for peer in self.nodes.values():
            if peer.name != self.node_name:
                t = threading.Thread(target=self._query_peer_state, args=(peer,), daemon=True)
                threads.append(t)
                t.start()
        for t in threads:
            t.join(timeout=timeout_sec)

    def _query_peer_state(self, peer: NodeState) -> None:
        url = f"http://{peer.mesh_ip}:{peer.cluster_port}/cluster/state"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "staq-cluster-discovery"})
            with urllib.request.urlopen(req, timeout=2.0) as resp:
                if resp.status == 200:
                    data = json.loads(resp.read().decode())
                    leader = data.get("active_leader")
                    if leader:
                        self.hierarchy_engine.current_leader = leader
                        self.last_known_leader = leader
                    for n in data.get("nodes", []):
                        p_name = n.get("name")
                        if p_name and p_name in self.nodes and p_name != self.node_name:
                            p_node = self.nodes[p_name]
                            if n.get("is_alive") and n.get("score") is not None:
                                p_node.is_alive = True
                                p_node.last_heartbeat = time.time()
                                p_node.role = n.get("role", "standby").lower()
                                p_node.rank = n.get("rank", 99)
                                p_node.latest_benchmark = NodeBenchmark(
                                    api_latency_ms=n.get("api_latency_ms") or 999.0,
                                    rpc_latency_ms=n.get("rpc_latency_ms") or 999.0,
                                    db_latency_ms=n.get("db_latency_ms") or 500.0,
                                    cpu_load_factor=n.get("cpu_load") or 0.5,
                                    composite_score=n.get("score") or 999.0,
                                    block_number=n.get("block_number") or 0,
                                    timestamp=time.time(),
                                    healthy=True,
                                    has_docker=(n.get("role") != "monitor" and n.get("speed_tag") != "NO DOCKER ⚠️")
                                )
                                self.node_liveness_cache[p_name] = True
        except Exception:
            pass

    def run(self, interval_seconds: Optional[int] = None) -> None:
        interval = interval_seconds or self.config.get("heartbeat_interval_seconds", 20)
        self.running = True
        self.start_http_server()

        # Proactively discover and sync existing cluster peers before starting loop
        print("[CLUSTER SYNC] Querying active cluster peers...")
        self.discover_peers_at_boot()

        print(f"\n[STAQ CLUSTER COORDINATOR] Starting loop for node '{self.node_name}' (Interval: {interval}s)...")
        try:
            while self.running:
                self.run_cycle()
                self.print_status_table()
                time.sleep(interval)
        except KeyboardInterrupt:
            print("\nShutting down coordinator gracefully...")
            if self.server:
                self.server.shutdown()
                self.server.server_close()


# --- CLI Commands ---

def main():
    parser = argparse.ArgumentParser(description="STAQ Decentralized Cluster Coordinator")
    subparsers = parser.add_subparsers(dest="command", help="Command to run")

    run_cmd = subparsers.add_parser("run", help="Run the cluster coordinator daemon")
    run_cmd.add_argument("--node", help="Explicit node name (fareed-pc, kabeer-pc, cmg-pc)")
    run_cmd.add_argument("--config", help="Path to cluster_config.json")
    run_cmd.add_argument("--interval", type=int, default=None, help="Heartbeat interval in seconds (default from config: 20s)")

    status_cmd = subparsers.add_parser("status", help="Show cluster status")
    status_cmd.add_argument("--config", help="Path to cluster_config.json")

    bm_cmd = subparsers.add_parser("benchmark", help="Run local speed benchmark")
    bm_cmd.add_argument("--config", help="Path to cluster_config.json")

    tg_cmd = subparsers.add_parser("test-telegram", help="Send a test alert to the Telegram group chat")
    tg_cmd.add_argument("--config", help="Path to cluster_config.json")

    args = parser.parse_args()

    cfg_path = Path(args.config) if getattr(args, "config", None) else None

    if args.command == "run":
        daemon = ClusterDaemon(cfg_path, args.node)
        daemon.run(interval_seconds=args.interval)

    elif args.command == "benchmark":
        cfg = load_config(cfg_path)
        engine = BenchmarkEngine(cfg)
        print("\n==> Running Live Performance Benchmark on this Machine...")
        bm = engine.run_benchmark()
        print(f"  * Local API Latency:   {bm.api_latency_ms:.2f} ms")
        print(f"  * Base RPC Latency:    {bm.rpc_latency_ms:.2f} ms (Block: {bm.block_number})")
        print(f"  * PostgreSQL Latency:  {bm.db_latency_ms:.2f} ms")
        print(f"  * System CPU Load:     {bm.cpu_load_factor:.2f}")
        print(f"  -------------------------------------------------")
        print(f"  ==> COMPOSITE SCORE:   {bm.composite_score:.2f} (Lower = Faster)")
        print(f"  ==> Healthy:           {bm.healthy}\n")

    elif args.command == "status":
        daemon = ClusterDaemon(cfg_path)
        daemon.run_cycle()
        daemon.print_status_table()

    elif args.command == "test-telegram":
        cfg = load_config(cfg_path)
        bot_token = cfg.get("telegram_bot_token") or os.getenv("TELEGRAM_BOT_TOKEN")
        chat_id = cfg.get("telegram_chat_id") or os.getenv("TELEGRAM_CHAT_ID")
        notifier = TelegramNotifier(bot_token, chat_id)
        if not notifier.is_configured:
            print("\n[!] Telegram is NOT configured yet.")
            print("Please add 'telegram_bot_token' and 'telegram_chat_id' in infra/cluster/cluster_config.json")
            print("or export TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env.")
            sys.exit(1)
        print("\n==> Sending test message to Telegram group chat...")
        notifier.send_message(
            "🚀 <b>STAQ Decentralized Cluster Notifier Connected!</b>\n\n"
            "This bot will automatically notify this group whenever:\n"
            "• The server switches to a new machine\n"
            "• A computer goes down or recovers\n"
            "• Every 6 hours with a speed leaderboard report"
        )
        print("Message dispatched! Check your Telegram group chat.\n")

    else:
        parser.print_help()


if __name__ == "__main__":
    main()
