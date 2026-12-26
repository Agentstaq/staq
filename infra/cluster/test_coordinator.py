#!/usr/bin/env python3
"""Unit tests for STAQ Decentralized Cluster Coordinator.

Verifies:
1. Benchmark composite scoring calculation
2. HMAC cryptographic signature generation & verification
3. Speed-based hierarchy ranking across 3 nodes (fareed-pc, kabeer-pc, cmg-pc)
4. Leader election choosing the fastest machine
5. Automatic failover when the primary leader dies
6. Hysteresis (anti-flapping) ensuring minor jitter doesn't cause spurious leader switching
"""

import contextlib
import io
import time
import unittest
from pathlib import Path
from unittest import mock

from coordinator import (
    BenchmarkEngine,
    ClusterDaemon,
    HierarchyEngine,
    LiveApiWatcher,
    NodeBenchmark,
    NodeState,
    sign_payload,
    verify_signature,
)

DUMMY_CONFIG = {
    "auth_secret": "test-secret-key-12345",
    "heartbeat_timeout_seconds": 15,
    "hysteresis_threshold_pct": 20.0,
    "hysteresis_min_cycles": 3,
    "weights": {
        "api_latency": 0.35,
        "rpc_latency": 0.35,
        "db_latency": 0.20,
        "cpu_load": 0.10,
    },
    "nodes": [
        {"name": "fareed-pc", "mesh_ip": "100.64.0.1", "priority_tiebreaker": 1},
        {"name": "kabeer-pc", "mesh_ip": "100.64.0.2", "priority_tiebreaker": 2},
        {"name": "cmg-pc", "mesh_ip": "100.64.0.3", "priority_tiebreaker": 3},
    ],
}


def make_dummy_benchmark(score: float, healthy: bool = True, has_docker: bool = True) -> NodeBenchmark:
    return NodeBenchmark(
        api_latency_ms=score * 0.35,
        rpc_latency_ms=score * 0.35,
        db_latency_ms=score * 0.20,
        cpu_load_factor=0.2,
        composite_score=score,
        block_number=62940000,
        timestamp=time.time(),
        healthy=healthy,
        has_docker=has_docker,
    )


class TestClusterCoordinator(unittest.TestCase):

    def test_hmac_signing_and_verification(self):
        secret = "super-secure-shared-key"
        payload = b'{"node_name": "fareed-pc", "status": "ok"}'
        sig = sign_payload(secret, payload)

        self.assertTrue(verify_signature(secret, payload, sig))
        self.assertFalse(verify_signature("wrong-secret", payload, sig))
        self.assertFalse(verify_signature(secret, b'tampered payload', sig))

    def test_composite_score_calculation(self):
        engine = BenchmarkEngine(DUMMY_CONFIG, env_vars={})
        score = engine.compute_composite_score(
            api_ms=10.0, rpc_ms=50.0, db_ms=5.0, cpu_load=0.5
        )
        self.assertEqual(score, 27.0)

    def test_speed_hierarchy_election_fastest_wins(self):
        hierarchy = HierarchyEngine(DUMMY_CONFIG)
        now = time.time()

        nodes = {
            "fareed-pc": NodeState("fareed-pc", "100.64.0.1", 3101, 3000, 1, ""),
            "kabeer-pc": NodeState("kabeer-pc", "100.64.0.2", 3101, 3000, 2, ""),
            "cmg-pc": NodeState("cmg-pc", "100.64.0.3", 3101, 3000, 3, ""),
        }

        nodes["fareed-pc"].last_heartbeat = now
        nodes["fareed-pc"].latest_benchmark = make_dummy_benchmark(25.0)

        nodes["kabeer-pc"].last_heartbeat = now
        nodes["kabeer-pc"].latest_benchmark = make_dummy_benchmark(45.0)

        nodes["cmg-pc"].last_heartbeat = now
        nodes["cmg-pc"].latest_benchmark = make_dummy_benchmark(80.0)

        ranked, leader = hierarchy.evaluate(nodes, now=now)

        self.assertEqual(ranked, ["fareed-pc", "kabeer-pc", "cmg-pc"])
        self.assertEqual(leader, "fareed-pc")
        self.assertEqual(nodes["fareed-pc"].role, "primary")
        self.assertEqual(nodes["fareed-pc"].rank, 1)
        self.assertEqual(nodes["kabeer-pc"].role, "standby")
        self.assertEqual(nodes["kabeer-pc"].rank, 2)
        self.assertEqual(nodes["cmg-pc"].role, "standby")
        self.assertEqual(nodes["cmg-pc"].rank, 3)

    def test_automatic_failover_when_primary_dies(self):
        hierarchy = HierarchyEngine(DUMMY_CONFIG)
        now = time.time()

        nodes = {
            "fareed-pc": NodeState("fareed-pc", "100.64.0.1", 3101, 3000, 1, ""),
            "kabeer-pc": NodeState("kabeer-pc", "100.64.0.2", 3101, 3000, 2, ""),
            "cmg-pc": NodeState("cmg-pc", "100.64.0.3", 3101, 3000, 3, ""),
        }

        nodes["fareed-pc"].last_heartbeat = now
        nodes["fareed-pc"].latest_benchmark = make_dummy_benchmark(25.0)
        nodes["kabeer-pc"].last_heartbeat = now
        nodes["kabeer-pc"].latest_benchmark = make_dummy_benchmark(40.0)
        nodes["cmg-pc"].last_heartbeat = now
        nodes["cmg-pc"].latest_benchmark = make_dummy_benchmark(60.0)

        ranked, leader = hierarchy.evaluate(nodes, now=now)
        self.assertEqual(leader, "fareed-pc")

        now += 20.0
        nodes["kabeer-pc"].last_heartbeat = now
        nodes["kabeer-pc"].latest_benchmark = make_dummy_benchmark(40.0)
        nodes["cmg-pc"].last_heartbeat = now
        nodes["cmg-pc"].latest_benchmark = make_dummy_benchmark(60.0)

        ranked, leader = hierarchy.evaluate(nodes, now=now)

        self.assertEqual(ranked, ["kabeer-pc", "cmg-pc"])
        self.assertEqual(leader, "kabeer-pc")
        self.assertEqual(nodes["fareed-pc"].is_alive, False)
        self.assertEqual(nodes["fareed-pc"].role, "down")
        self.assertEqual(nodes["kabeer-pc"].role, "primary")
        self.assertEqual(nodes["cmg-pc"].role, "standby")

    def test_hysteresis_anti_flapping(self):
        hierarchy = HierarchyEngine(DUMMY_CONFIG)
        now = time.time()

        nodes = {
            "fareed-pc": NodeState("fareed-pc", "100.64.0.1", 3101, 3000, 1, ""),
            "kabeer-pc": NodeState("kabeer-pc", "100.64.0.2", 3101, 3000, 2, ""),
        }

        nodes["fareed-pc"].last_heartbeat = now
        nodes["fareed-pc"].latest_benchmark = make_dummy_benchmark(50.0)
        nodes["kabeer-pc"].last_heartbeat = now
        nodes["kabeer-pc"].latest_benchmark = make_dummy_benchmark(60.0)

        _, leader = hierarchy.evaluate(nodes, now=now)
        self.assertEqual(leader, "fareed-pc")

        now += 5.0
        nodes["fareed-pc"].last_heartbeat = now
        nodes["fareed-pc"].latest_benchmark = make_dummy_benchmark(50.0)
        nodes["kabeer-pc"].last_heartbeat = now
        nodes["kabeer-pc"].latest_benchmark = make_dummy_benchmark(48.0)

        _, leader = hierarchy.evaluate(nodes, now=now)
        self.assertEqual(leader, "fareed-pc")

        now += 5.0
        nodes["fareed-pc"].last_heartbeat = now
        nodes["kabeer-pc"].last_heartbeat = now
        nodes["kabeer-pc"].latest_benchmark = make_dummy_benchmark(30.0)
        _, leader = hierarchy.evaluate(nodes, now=now)
        self.assertEqual(leader, "fareed-pc")  # Cycle 1: not switched yet

        now += 5.0
        nodes["fareed-pc"].last_heartbeat = now
        nodes["kabeer-pc"].last_heartbeat = now
        _, leader = hierarchy.evaluate(nodes, now=now)
        self.assertEqual(leader, "fareed-pc")  # Cycle 2: not switched yet

        now += 5.0
        nodes["fareed-pc"].last_heartbeat = now
        nodes["kabeer-pc"].last_heartbeat = now
        _, leader = hierarchy.evaluate(nodes, now=now)
        self.assertEqual(leader, "kabeer-pc")

    def test_node_without_docker_becomes_monitor(self):
        from coordinator import compute_speed_tag
        hierarchy = HierarchyEngine(DUMMY_CONFIG)
        now = time.time()

        nodes = {
            "fareed-pc": NodeState("fareed-pc", "100.64.0.1", 3101, 3000, 1, ""),
            "kabeer-pc": NodeState("kabeer-pc", "100.64.0.2", 3101, 3000, 2, ""),
        }

        nodes["fareed-pc"].last_heartbeat = now
        nodes["fareed-pc"].latest_benchmark = NodeBenchmark(
            api_latency_ms=25.0, rpc_latency_ms=40.0, db_latency_ms=5.0,
            cpu_load_factor=0.1, composite_score=35.0, block_number=62940000,
            timestamp=now, healthy=True
        )

        nodes["kabeer-pc"].last_heartbeat = now
        nodes["kabeer-pc"].latest_benchmark = NodeBenchmark(
            api_latency_ms=999.0, rpc_latency_ms=20.0, db_latency_ms=500.0,
            cpu_load_factor=0.1, composite_score=450.0, block_number=62940000,
            timestamp=now, healthy=True, has_docker=False
        )

        hierarchy.evaluate(nodes, now=now)
        self.assertEqual(nodes["fareed-pc"].role, "primary")
        self.assertEqual(nodes["kabeer-pc"].role, "monitor")

        speed_tag_kabeer = compute_speed_tag(450.0, is_alive=True, has_docker=False)
        self.assertEqual(speed_tag_kabeer, "NO DOCKER ⚠️")

    def test_only_docker_nodes_can_be_elected_leader(self):
        hierarchy = HierarchyEngine(DUMMY_CONFIG)
        now = time.time()
        nodes = {
            "kabeer-pc": NodeState("kabeer-pc", "100.64.0.2", 3101, 3000, 2, ""),
        }
        nodes["kabeer-pc"].last_heartbeat = now
        nodes["kabeer-pc"].latest_benchmark = NodeBenchmark(
            api_latency_ms=999.0, rpc_latency_ms=20.0, db_latency_ms=500.0,
            cpu_load_factor=0.1, composite_score=400.0, block_number=62940000,
            timestamp=now, healthy=True, has_docker=False
        )
        ranked, leader = hierarchy.evaluate(nodes, now=now)
        self.assertIsNone(leader)
        self.assertEqual(nodes["kabeer-pc"].role, "monitor")

        nodes["fareed-pc"] = NodeState("fareed-pc", "100.64.0.1", 3101, 3000, 1, "")
        nodes["fareed-pc"].last_heartbeat = now
        nodes["fareed-pc"].latest_benchmark = NodeBenchmark(
            api_latency_ms=50.0, rpc_latency_ms=60.0, db_latency_ms=10.0,
            cpu_load_factor=0.1, composite_score=60.0, block_number=62940000,
            timestamp=now, healthy=True, has_docker=True
        )
        ranked, leader = hierarchy.evaluate(nodes, now=now)
        self.assertEqual(leader, "fareed-pc")
        self.assertEqual(nodes["fareed-pc"].role, "primary")
        self.assertEqual(nodes["kabeer-pc"].role, "monitor")

    def test_telegram_notifier_unconfigured_safety(self):
        from telegram_notifier import TelegramNotifier
        notifier = TelegramNotifier("", "")
        self.assertFalse(notifier.is_configured)
        notifier.notify_leader_switch("fareed-pc", "cmg-pc", "Speed test")
        notifier.notify_node_down("kabeer-pc")
        notifier.notify_node_recovered("kabeer-pc", 35.0)

    def test_telegram_wat_time_formatting(self):
        from telegram_notifier import TelegramNotifier
        notifier = TelegramNotifier("fake_token", "fake_chat")
        formatted = notifier._format_time(1700000000)
        self.assertIn("WAT", formatted)


class TestLiveApiWatcher(unittest.TestCase):
    def watcher(self, *answers):
        watcher = LiveApiWatcher("https://api.invalid/v1/health")
        watcher.answers = mock.Mock(side_effect=answers)
        return watcher

    def test_one_alert_after_three_failures_and_one_on_recovery(self):
        watcher = self.watcher(False, False, False, False, True, True)
        changes = [watcher.check(own_connection_works=True) for _ in range(6)]
        self.assertEqual(changes, [None, None, "down", None, "recovered", None])

    def test_a_short_blip_is_not_an_outage(self):
        watcher = self.watcher(False, False, True, False, False)
        self.assertEqual([watcher.check(True) for _ in range(5)], [None] * 5)

    def test_this_pc_being_offline_is_not_an_outage(self):
        watcher = self.watcher(*[False] * 5)
        self.assertEqual([watcher.check(False) for _ in range(5)], [None] * 5)


class TestDaemonNeverSwitches(unittest.TestCase):
    def setUp(self):
        run_patch = mock.patch("coordinator.subprocess.run", side_effect=AssertionError("ran a real command"))
        self.run_command = run_patch.start()
        self.addCleanup(run_patch.stop)
        with mock.patch("coordinator.load_config", return_value=DUMMY_CONFIG):
            self.daemon = ClusterDaemon(explicit_node_name="fareed-pc")
        self.daemon.notifier = mock.Mock()
        self.daemon.send_heartbeat_to_peer = mock.Mock()
        self.daemon.live_api.answers = mock.Mock(return_value=True)
        self.daemon.benchmark_engine.run_benchmark = mock.Mock(return_value=NodeBenchmark(
            api_latency_ms=20.0, rpc_latency_ms=20.0, db_latency_ms=5.0, cpu_load_factor=0.1,
            composite_score=20.0, block_number=1, timestamp=time.time(), healthy=True, has_docker=True))

    def cycles(self, count):
        with contextlib.redirect_stdout(io.StringIO()):
            for _ in range(count):
                self.daemon.run_cycle()

    def test_becoming_leader_runs_no_command(self):
        self.cycles(1)
        self.assertEqual(self.daemon.last_known_leader, "fareed-pc")
        self.daemon.notifier.notify_leader_switch.assert_called_once()
        self.run_command.assert_not_called()

    def test_an_outage_alerts_once_and_runs_no_command(self):
        self.daemon.live_api.answers.return_value = False
        self.cycles(5)
        self.daemon.notifier.notify_live_api_down.assert_called_once_with()
        self.run_command.assert_not_called()

    def test_only_one_pc_announces_an_outage(self):
        self.daemon.node_name = "cmg-pc"
        self.daemon.nodes["fareed-pc"].is_alive = True
        self.daemon.nodes["cmg-pc"].is_alive = True
        self.assertFalse(self.daemon.sends_shared_alerts())
        self.daemon.nodes["fareed-pc"].is_alive = False
        self.assertTrue(self.daemon.sends_shared_alerts())

    def test_stopped_backups_alert_once(self):
        with mock.patch("coordinator.newest_backup_age_hours", side_effect=[None, 1.0, 7.0, 8.0, 1.0, 7.0]):
            for _ in range(6):
                self.daemon.watch_backups()
        self.assertEqual(self.daemon.notifier.notify_backup_stale.call_count, 2)


if __name__ == "__main__":
    unittest.main()
