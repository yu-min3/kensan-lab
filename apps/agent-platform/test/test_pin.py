import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import yaml

from registry.compile_registry import compile_registry
from release.pin import build, digest, fetch, install, load


def fake(name, *, version):
    return dict(name=name, version=version, type="text", prompt="synthetic", config={})


class PinTest(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[1] / "registry/example.yaml"
        self.values = compile_registry(yaml.safe_load(path.read_text()))
        self.inputs = self.values["agentPlatform"]["releaseInputs"]

    def bundle(self, read=fake):
        return build(self.values, "research", read)

    def test_scope(self):
        v3 = self.bundle()
        self.inputs["unrelated"] = {}
        self.values["agentPlatform"]["routes"] = {}
        self.assertEqual(v3, self.bundle())
        self.inputs["research"]["prompts"]["answer"]["version"] = 4
        v4 = self.bundle()
        self.assertNotEqual(digest(v3), digest(v4))
        self.assertEqual(json.loads(v4)["prompts"]["plan"], json.loads(v3)["prompts"]["plan"])

    def test_config_content_and_policy(self):
        def with_config(config):
            return self.bundle(lambda *a, **kw: {**fake(*a, **kw), "config": config})
        self.assertNotEqual(self.bundle(), with_config({"temperature": 0}))
        with_config({"model": "lab-small", "tools": [{"function": {"name": "note-search"}}]})
        for config in [{"model": "other"}, {"tools": ["other"]}]:
            with self.assertRaises(ValueError):
                with_config(config)

    def test_bad_fetch(self):
        with self.assertRaises(ValueError):
            self.bundle(lambda *a, **kw: {**fake(*a, **kw), "version": 99})
        with self.assertRaises(TimeoutError):
            def offline(*a, **kw):
                raise TimeoutError
            self.bundle(offline)

    def test_check_before_replacing_or_loading(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "release.json"
            first = install(self.bundle(), path)
            self.assertEqual(path.stat().st_mode & 0o077, 0)
            with self.assertRaises(ValueError):
                install(b"changed", path, first)
            self.assertEqual(load(path, "research", first)["prompts"]["answer"]["version"], 3)
            with self.assertRaises(ValueError):
                load(path, "another", first)
            path.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                load(path, "research", first)

    def test_label(self):
        env = dict(LANGFUSE_BASE_URL="https://example.invalid",
                   LANGFUSE_PUBLIC_KEY="public", LANGFUSE_SECRET_KEY="test")
        with patch.dict(os.environ, env), patch("release.pin.build_opener") as client:
            response = client.return_value.open.return_value.__enter__.return_value
            response.read.return_value = b'{"name":"a/b","version":3}'
            self.assertEqual(fetch("a/b", label="candidate")["version"], 3)
            request = client.return_value.open.call_args.args[0]
            self.assertTrue(request.full_url.endswith("/v2/prompts/a%2Fb?label=candidate"))
