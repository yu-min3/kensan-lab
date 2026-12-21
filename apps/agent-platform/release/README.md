# Pin a runtime release

F02 and F04 separate prompt editing from promotion. Use Python 3.11+ in the deployment environment. Only that environment receives LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY. Use HTTPS or a loopback port forward.

1. Resolve a candidate label once with `python -m release.pin resolve research/answer candidate`. Review and use the numeric reference in the registry. Moving a label does not change an existing deployment.
2. Compile the registry to a JSON values file as described in [registration](../registry/README.md). From apps/agent-platform, run `python -m release.pin pin values.json research /private-volume/bundle.json`. The parent must be a private directory. Record the returned SHA-256 in the deployment configuration. The file contains private prompts. Never put it in Git, a public image or a build log.
3. For promotion or recovery, repeat with `--expected <approved-sha256>`. The file is replaced only after a successful fetch and hash check. Mount it read-only and check the expected SHA-256 of the exact bytes and the agent identity at startup. Python consumers can use `release.pin.load`. Reject a mismatch. The runtime does not need a Langfuse project key.
4. Keep the configured tool and model allowlists authoritative. Prompt config may select existing capabilities. It cannot authorize new ones. Only use stages actually executed for Generation links.

The digest covers the selected agent, image, prompts and their configs, optional separate config prompt, tools and registered model settings. Volatile labels, other agents, unrelated routes and credentials are excluded. Test locally with `uv run --with-requirements registry/requirements.txt python -B -m unittest discover -s test -p test_pin.py`.
