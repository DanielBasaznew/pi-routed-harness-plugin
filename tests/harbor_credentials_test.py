import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from harbor_credentials import auth_document, staged_private_auth


class CredentialsTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "auth.json"
        self.data = auth_document(None)

    def write_auth(self):
        self.path.write_text(json.dumps(self.data))
        self.path.chmod(0o600)

    def test_only_requested_providers_and_fields_are_copied(self):
        self.data["unrelated"] = {"type": "api_key", "key": "discarded"}
        self.data["google"]["env"] = {"UNRELATED": "discarded"}
        self.write_auth()
        selected = auth_document(self.path)
        self.assertEqual(set(selected), {"google", "openai-codex"})
        self.assertEqual(set(selected["google"]), {"key", "type"})

    def test_token_must_outlive_the_configured_task_window(self):
        # Synthetic document: expires one hour from now. The refresh host is not allowlisted, so a token that
        # would expire mid-task must be refused up front rather than failing inside the sandbox.
        self.write_auth()
        auth_document(self.path)
        with patch.dict(os.environ, {"ROUTED_HARNESS_MIN_TOKEN_VALIDITY_MS": str(2 * 3_600_000)}):
            with self.assertRaises(ValueError):
                auth_document(self.path)
        with patch.dict(os.environ, {"ROUTED_HARNESS_MIN_TOKEN_VALIDITY_MS": "garbage"}):
            auth_document(self.path)

    def test_insecure_source_and_nonliteral_keys_are_rejected_without_values(self):
        self.write_auth()
        symlink = self.path.with_name("link.json")
        symlink.symlink_to(self.path)
        with self.assertRaises(ValueError):
            auth_document(symlink)
        self.path.chmod(0o644)
        with self.assertRaises(ValueError):
            auth_document(self.path)
        for key in ("!do-not-execute", "${PRIVATE_SENTINEL}"):
            self.data["google"]["key"] = key
            self.write_auth()
            with self.assertRaises(ValueError) as error:
                auth_document(self.path)
            self.assertNotIn(key, str(error.exception))
        self.data["google"]["key"] = "synthetic"
        self.data["openai-codex"]["expires"] = 0
        self.write_auth()
        with self.assertRaises(ValueError):
            auth_document(self.path)

    def test_staged_private_auth_extracts_codex_and_gemini_to_tmpfs_and_cleans_up(self):
        self.data["unrelated"] = {"type": "api_key", "key": "discarded"}
        self.write_auth()
        with patch("harbor_credentials.sys.stdin.isatty", return_value=True), \
             patch.dict(os.environ, {"PI_CODING_AGENT_DIR": str(self.path.parent)}, clear=False):
            with staged_private_auth(prefix="test-staged-auth-") as staged:
                self.assertTrue(staged.is_file())
                self.assertEqual(staged.stat().st_mode & 0o777, 0o600)
                self.assertEqual(set(json.loads(staged.read_text())), {"google", "openai-codex"})
            self.assertFalse(staged.exists())

    def test_optional_classifier_provider_is_isolated_and_validated(self):
        self.data["opencode"] = {"type": "api_key", "key": "oc-test-key-123"}
        self.data["typesafe"] = {"type": "api_key", "key": "ts-discarded"}
        self.data["openrouter"] = {"type": "api_key", "key": "!forbidden-shell"}
        self.write_auth()

        default_doc = auth_document(self.path)
        self.assertEqual(set(default_doc), {"google", "openai-codex"})

        opencode_doc = auth_document(self.path, classifier_provider="opencode")
        self.assertEqual(set(opencode_doc), {"google", "openai-codex", "opencode"})
        self.assertEqual(opencode_doc["opencode"], {"type": "api_key", "key": "oc-test-key-123"})

        with self.assertRaises(ValueError) as err:
            auth_document(self.path, classifier_provider="openrouter")
        self.assertNotIn("!forbidden-shell", str(err.exception))

        with patch("harbor_credentials.sys.stdin.isatty", return_value=True), \
             patch.dict(os.environ, {"PI_CODING_AGENT_DIR": str(self.path.parent), "TYPESAFE_API_KEY": "jev-env-key"}, clear=False):
            with staged_private_auth(prefix="test-cls-auth-", classifier_provider="typesafe") as staged:
                loaded = json.loads(staged.read_text())
                self.assertEqual(set(loaded), {"google", "openai-codex", "typesafe"})
                self.assertEqual(loaded["typesafe"]["key"], "jev-env-key")
            self.assertFalse(staged.exists())
