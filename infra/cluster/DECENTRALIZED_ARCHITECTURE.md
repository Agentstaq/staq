# STAQ Decentralized Self-Hosting Cluster Architecture

## 1. Executive Summary

This document specifies the decentralized, multi-node self-hosting architecture for the STAQ Hub API (`api.agentstaq.xyz`).

Instead of relying on a single computer or a centralized cloud provider (such as Railway), the cluster runs cooperatively across **three independent physical computers**:
- **`fareed-pc`**
- **`kabeer-pc`**
- **`cmg-pc`**

The cluster ensures:
1. **High Availability (HA)**: If any 1 or 2 computers crash, lose power, or lose internet connectivity, the surviving node(s) automatically pick up traffic with zero operator intervention.
2. **Speed & Hierarchy-Based Routing**: The cluster continuously measures the health, response latency, upstream RPC speed, and system load of all live nodes. The **fastest active computer** is automatically selected as the **Primary Leader** to serve requests.
3. **Data Consistency**: PostgreSQL state (`rules`, `nonces`, `reserves`, `quotes`, `save_claims`) replicates across the three nodes using PostgreSQL streaming replication and row-count verification.
4. **Mesh Interconnect**: Nodes communicate over an encrypted, peer-to-peer overlay network (WireGuard or Tailscale), bypassing NATs and firewalls without opening public ports.
5. **Zero-Downtime Failover**: Edge routing through Cloudflare (DNS / Tunnel) shifts to the new leader immediately upon node failure, while mesh-level reverse proxies forward any in-flight requests during DNS convergence.

---

## 2. Cluster Topology & Network Mesh

```mermaid
flowchart TD
    Client["Client / Bankr Agent\n(https://api.agentstaq.xyz)"] --> CF["Cloudflare Edge\n(DNS / Tunnel Route)"]
    
    subgraph Encrypted_Mesh ["Encrypted P2P WireGuard / Tailscale Mesh Overlay (100.64.0.0/24)"]
        subgraph Node_Fareed ["Node 1: fareed-pc (100.64.0.1)"]
            F_Coord["Cluster Coordinator\n(:3101)"]
            F_API["STAQ API\n(:3000)"]
            F_DB["PostgreSQL 18\n(Primary/Standby)"]
            F_Tunnel["Cloudflared Connector"]
        end

        subgraph Node_Kabeer ["Node 2: kabeer-pc (100.64.0.2)"]
            K_Coord["Cluster Coordinator\n(:3101)"]
            K_API["STAQ API\n(:3000)"]
            K_DB["PostgreSQL 18\n(Standby)"]
            K_Tunnel["Cloudflared Connector"]
        end

        subgraph Node_CMG ["Node 3: cmg-pc (100.64.0.3)"]
            C_Coord["Cluster Coordinator\n(:3101)"]
            C_API["STAQ API\n(:3000)"]
            C_DB["PostgreSQL 18\n(Standby)"]
            C_Tunnel["Cloudflared Connector"]
        end
    end

    CF -->|Active Route| F_Tunnel
    F_Coord <== Heartbeat & Benchmarks ==> K_Coord
    K_Coord <== Heartbeat & Benchmarks ==> C_Coord
    C_Coord <== Heartbeat & Benchmarks ==> F_Coord

    F_DB -.->|PostgreSQL WAL Streaming| K_DB
    F_DB -.->|PostgreSQL WAL Streaming| C_DB
```

### 2.1 Mesh IP Allocation
Each node is assigned a stable internal IP address on the private mesh overlay:
- `fareed-pc`: `100.64.0.1` (Cluster Gossip Port: `3101`, API Port: `3000`, DB Port: `5432`)
- `kabeer-pc`: `100.64.0.2` (Cluster Gossip Port: `3101`, API Port: `3000`, DB Port: `5432`)
- `cmg-pc`: `100.64.0.3` (Cluster Gossip Port: `3101`, API Port: `3000`, DB Port: `5432`)

---

## 3. Dynamic Speed & Hierarchy Engine

The cluster does not use a rigid static leader. Instead, it uses a **performance-aware dynamic hierarchy** based on real-time empirical benchmarking.

### 3.1 Benchmark Metrics
Every node runs a self-diagnostic cycle every **20 seconds**:
1. **Local API Health & Latency ($L_{\text{api}}$)**:
   Measures time to execute `GET http://127.0.0.1:3000/v1/health` and verify hub contract code.
2. **Upstream Base RPC Latency ($L_{\text{rpc}}$)**:
   Measures time to execute `eth_blockNumber` against the configured Base RPC endpoint.
3. **Database Latency ($L_{\text{db}}$)**:
   Measures query execution time for `SELECT 1` on the local PostgreSQL instance.
4. **System Load Factor ($S_{\text{cpu}}$)**:
   Normalised CPU load average relative to available cores ($0.0 \dots 1.0+$).

### 3.2 Composite Performance Score ($Score$)
The Composite Performance Score is calculated as:
$$Score = (0.35 \times L_{\text{api}}) + (0.35 \times L_{\text{rpc}}) + (0.20 \times L_{\text{db}}) + (0.10 \times S_{\text{cpu}} \times 100)$$

- **Lower Score = Faster, Higher Performance.**
- A machine with faster broadband, lower RPC latency, and idle CPU has a lower score.
- If a machine experiences bandwidth throttling, high CPU load, or RPC degradation, its score increases.

### 3.3 Dynamic Hierarchy & Ranking
Every 20 seconds, nodes exchange signed heartbeat payloads containing their latest benchmark results.
The cluster sorts all **healthy, responding nodes** by $Score$ ascending:

$$\text{Hierarchy} = [\text{Rank 1 (Fastest)}, \text{Rank 2 (Second Fastest)}, \text{Rank 3 (Third Fastest)}]$$

- **Rank 1**: The active **Primary Leader** (handles public traffic, holds PostgreSQL write lock).
- **Rank 2**: **Hot Standby 1** (replicates data, ready for immediate sub-second takeover).
- **Rank 3**: **Hot Standby 2** (replicates data, tertiary failover).

### 3.4 Docker Requirement for Leadership Eligibility
A node is **strictly eligible** to become Primary Leader (serving live API traffic) only if its local Docker stack (`staq-prod-db` PostgreSQL and `staq-prod-api`) is running and healthy (`has_docker = True`).

Nodes running without Docker are restricted to **`MONITOR`** mode (`NO DOCKER ⚠️`):
- They participate in the gossip network and benchmark upstream Base RPC speed.
- They are **strictly excluded** from leader election and will never be switched to Primary Leader.
- Public user traffic will never be routed to a node without Docker, preventing downtime or 502 Bad Gateway errors.

### 3.5 Flapping Suppression (Hysteresis)
To prevent constant failover when two machines have nearly identical latencies (e.g. 21ms vs 23ms), a Standby node cannot preempt the current Leader unless:
$$\frac{Score_{\text{leader}} - Score_{\text{challenger}}}{Score_{\text{leader}}} \ge 20\% \quad \text{for 3 consecutive cycles (15s)}$$

This guarantees rock-solid stability during normal operational fluctuations.

---

## 4. Failover & Ingress Architecture

```mermaid
sequenceDiagram
    autonumber
    participant Client
    participant CF as Cloudflare Edge
    participant F as fareed-pc (Rank 1 - Primary)
    participant K as kabeer-pc (Rank 2 - Standby)
    participant C as cmg-pc (Rank 3 - Standby)

    Note over F,C: Normal State: fareed-pc is fastest (Rank 1)
    Client->>CF: GET /v1/health
    CF->>F: Route to fareed-pc
    F-->>Client: 200 OK (Served by fareed-pc)

    Note over F: Power outage or network cut on fareed-pc
    F-xK: Heartbeat lost (1/3)
    F-xC: Heartbeat lost (1/3)
    Note over K,C: 3 missed heartbeats (15s elapsed) -> fareed-pc marked DEAD

    Note over K,C: kabeer-pc is fastest of live nodes (Score: 28 < 35)
    Note over K: kabeer-pc promotes to Primary Leader
    K->>K: pg_ctl promote (Postgres Standby -> Read-Write Primary)
    K->>CF: Update Cloudflare Tunnel Route / CNAME to kabeer-pc
    
    Client->>CF: POST /v1/quote
    CF->>K: Route to kabeer-pc
    K-->>Client: 200 OK (Zero disruption)

    Note over F: fareed-pc boots back up
    F->>K: Sends Heartbeat (reports as Standby)
    K-->>F: Acknowledges, fareed-pc begins replicating from kabeer-pc
```

### 4.1 Failure Scenarios & Resolution

| Scenario | Behavior | Failover Time |
| :--- | :--- | :--- |
| **Primary crashes or loses internet** | Standby 1 detects 3 missing heartbeats (15s), promotes DB, re-routes Cloudflare Tunnel. | $\sim 15$ seconds |
| **2 PCs crash simultaneously** | The sole surviving PC promotes itself to standalone primary and serves all traffic. | $\sim 15$ seconds |
| **Primary recovers after outage** | Recovers as Standby replica. Resyncs data from current active primary. Only re-claims primary if hysteresis conditions are met. | Zero downtime |
| **Split-Brain Prevention** | Quorum rule: A node only promotes itself if it can verify that the previous leader is dead or it holds the lowest score among the surviving quorum. | Guaranteed consistency |

### 4.2 Ingress Routing Strategy
1. **Cloudflare Tunnel / Route Update**:
   Each machine runs Cloudflared. When a node becomes Primary, it uses Cloudflare's API / DNS update to point `api.agentstaq.xyz` to its tunnel target or updates the tunnel routing.
2. **Mesh Proxy Fallback**:
   Each node's local proxy contains an upstream fallback: if a request arrives at a node that is currently in Standby mode (due to DNS caching lag during failover), it immediately reverse-proxies the request over the mesh (`100.64.0.X:3000`) to the active Leader. This eliminates any 502/504 errors during transition.

---

## 5. PostgreSQL State Replication

STAQ's data consists of:
- `rules`: User savings parameters and cryptographic signatures.
- `nonces`: Single-use nonces for security.
- `reserves`: User reserve smart account mappings.
- `quotes`: Allocation audit logs.
- `save_claims`: Transaction deduplication and idempotency records.

### 5.1 Replication Protocol
1. **Primary Node**:
   - Runs PostgreSQL 18 with `wal_level = replica`, `max_wal_senders = 10`.
   - Accepts all write transactions.
2. **Standby Nodes**:
   - Run in Hot Standby mode (`hot_standby = on`).
   - Continuously stream WAL logs over the encrypted mesh connection (`postgres://replicator@100.64.0.X:5432/staq`).
3. **Promotion**:
   - On failover, the promoted node executes `pg_ctl promote` inside the container.
   - Database becomes read-write immediately (< 500ms).

---

## 6. Implementation Components in this Repository

The cluster infrastructure is structured under `infra/cluster/`:

- `DECENTRALIZED_ARCHITECTURE.md`: This comprehensive specification.
- `cluster_config.json`: Node definitions (`fareed-pc`, `kabeer-pc`, `cmg-pc`), mesh IPs, ports, and metric weights.
- `coordinator.py`: The production cluster daemon:
  - Inter-node gossip & mutual authentication (HMAC-SHA256).
  - Continuous benchmark engine (RPC, API, DB, System).
  - Speed hierarchy and consensus leader election.
  - Automatic Cloudflare DNS / Tunnel routing update.
  - Transparent mesh reverse-proxy failover.
  - Administrative CLI (`status`, `benchmark`, `simulate-failover`, `run`).
- `docker-compose.cluster.yml`: Docker Compose service configuration for each cluster node.
- `setup-node.sh`: Automated bootstrap script for onboarding new cluster machines.
- `test_coordinator.py`: Comprehensive test suite verifying ranking, failover, hysteresis, and quorum.
