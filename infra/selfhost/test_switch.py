#!/usr/bin/env python3
"""Tests for backups and recovery. Nothing here may reach Railway, Cloudflare or a real database."""

import contextlib
import gzip
import io
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import switch

HUB = "0x" + "ab" * 20
DUMP = (
    "SET client_encoding = 'UTF8';\n"
    "COPY public.rules (wallet, note) FROM stdin;\n"
    "0x1\tCOPY public.fake (x) FROM stdin;\n"
    "0x2\t\\N\n"
    "\\.\n\n"
    "COPY public.nonces (nonce) FROM stdin;\n"
    "\\.\n"
).encode()


class SwitchTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.backups = Path(folder.name) / "backups"
        self.replace("BACKUPS", self.backups)
        self.replace("REPO", Path(folder.name))
        self.replace("subprocess.run", mock.Mock(side_effect=AssertionError("ran a real command")))
        self.replace("http_json", mock.Mock(side_effect=AssertionError("made a real request")))
        self.replace("time.sleep", mock.Mock())
        output = contextlib.redirect_stdout(io.StringIO())
        output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)

    def replace(self, name, value):
        patch = mock.patch(f"switch.{name}", value)
        patch.start()
        self.addCleanup(patch.stop)
        return value

    def keep(self, stamp, dump):
        self.backups.mkdir(exist_ok=True)
        path = self.backups / f"{stamp}-railway.sql.gz"
        path.write_bytes(gzip.compress(dump))
        return path


class TestBackups(SwitchTest):
    def test_counts_rows_per_table(self):
        self.assertEqual(switch.dump_counts(DUMP), {"rules": 2, "nonces": 0})

    def test_a_cut_off_dump_is_refused(self):
        with self.assertRaises(switch.Fail):
            switch.dump_counts(DUMP[:120])

    def test_keeps_the_hub_and_only_the_newest_backups(self):
        self.replace("BACKUPS_KEPT", 2)
        self.replace("http_json", mock.Mock(return_value=({"hubAddress": HUB}, {})))
        self.replace("remote_dump", mock.Mock(return_value=DUMP))
        self.keep("20200101-000000", DUMP)
        self.keep("20200102-000000", DUMP)
        other = self.backups / "20190101-000000-selfhost.sql.gz"
        other.write_bytes(b"")
        switch.back_up_railway()
        names = [path.name for path in switch.railway_backups()]
        self.assertEqual(len(names), 2)
        self.assertNotIn("20200101-000000-railway.sql.gz", names)
        self.assertTrue(other.exists())
        path, dump, counts = switch.newest_backup()
        self.assertEqual(switch.dump_hub(dump), HUB)
        self.assertEqual(counts["rules"], 2)
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_an_empty_database_never_replaces_a_backup(self):
        self.replace("http_json", mock.Mock(return_value=({"hubAddress": HUB}, {})))
        self.replace("remote_dump", mock.Mock(return_value=b"SET x;\n"))
        kept = self.keep("20200101-000000", DUMP)
        with self.assertRaises(switch.Fail):
            switch.back_up_railway()
        self.assertEqual(switch.railway_backups(), [kept])

    def test_a_damaged_backup_is_refused(self):
        path = self.keep("20200101-000000", DUMP)
        path.write_bytes(path.read_bytes()[:20])
        with self.assertRaises(switch.Fail):
            switch.newest_backup()


class TestAnswering(SwitchTest):
    def error(self, body):
        return urllib.error.HTTPError("https://x.invalid", 503, "", {}, io.BytesIO(body))

    def test_an_unwell_api_still_counts_as_live(self):
        switch.http_json.side_effect = self.error(b'{"status":"degraded","hubAddress":"0x1"}')
        self.assertTrue(switch.answering("https://x.invalid"))

    def test_the_hosts_error_page_does_not(self):
        for body in (b"<html>", b'{"status":"error","code":502}'):
            switch.http_json.side_effect = self.error(body)
            self.assertFalse(switch.answering("https://x.invalid"))


class TestRecover(SwitchTest):
    def setUp(self):
        super().setUp()
        self.keep("20200101-000000", f"{switch.HUB_LINE}{HUB}\n".encode() + DUMP)
        self.replace("read_env", mock.Mock(return_value={"STAQ_HUB_ADDRESS": HUB, "BASE_RPC_PRIMARY": "x"}))
        self.side = self.replace("serving_side", mock.Mock(return_value="railway"))
        self.live = self.replace("answering", mock.Mock(return_value=False))
        patch = mock.patch("builtins.input", return_value="recover")
        self.answer = patch.start()
        self.addCleanup(patch.stop)
        self.calls = mock.Mock()
        self.replace("hub_has_code", mock.Mock(return_value=True))
        self.replace("local_counts", mock.Mock(return_value={"rules": 1}))
        self.replace("local_dump", mock.Mock(return_value=DUMP))
        for name in ("run", "wait_local_db", "local_psql", "restore_backup_into",
                     "wait_healthy", "point_dns_at_tunnel", "wait_public"):
            self.replace(name, getattr(self.calls, name))

    def refused(self, error=switch.Fail):
        with self.assertRaises(error):
            switch.recover()
        self.calls.restore_backup_into.assert_not_called()
        self.calls.point_dns_at_tunnel.assert_not_called()

    def test_restores_checks_then_moves_dns(self):
        switch.recover()
        order = [call[0] for call in self.calls.method_calls]
        self.assertLess(order.index("restore_backup_into"), order.index("wait_healthy"))
        self.assertLess(order.index("wait_healthy"), order.index("point_dns_at_tunnel"))
        self.assertEqual(len(list(self.backups.glob("*-selfhost-before-recovery.sql.gz"))), 1)

    def test_refuses_while_the_live_api_answers(self):
        self.live.return_value = True
        self.refused()

    def test_refuses_when_already_self_hosted(self):
        self.side.return_value = "selfhost"
        self.refused()

    def test_refuses_a_backup_for_another_hub(self):
        self.keep("20200102-000000", f"{switch.HUB_LINE}0x{'cd' * 20}\n".encode() + DUMP)
        self.refused()

    def test_refuses_without_the_typed_word(self):
        self.answer.return_value = "y"
        self.refused(KeyboardInterrupt)

    def test_leaves_dns_alone_when_railway_returns_midway(self):
        self.calls.wait_healthy.side_effect = lambda *_: setattr(self.live, "return_value", True)
        with self.assertRaises(switch.Fail):
            switch.recover()
        self.calls.point_dns_at_tunnel.assert_not_called()

    def test_leaves_dns_alone_when_the_local_api_is_unhealthy(self):
        self.calls.wait_healthy.side_effect = switch.Fail("unhealthy")
        with self.assertRaises(switch.Fail):
            switch.recover()
        self.calls.point_dns_at_tunnel.assert_not_called()


if __name__ == "__main__":
    unittest.main()
