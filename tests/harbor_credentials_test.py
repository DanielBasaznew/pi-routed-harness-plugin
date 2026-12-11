import json
import tempfile
import unittest
from pathlib import Path

from harbor_credentials import auth_document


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
