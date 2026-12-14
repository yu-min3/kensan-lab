# Fixed evaluation inputs

Langfuse owns the dataset. This reader uses the [dataset items API](https://github.com/langfuse/langfuse/blob/v4.94.0/web/public/generated/api/openapi.yml) with a UTC version on every page. It never seeds a project. Supply LANGFUSE_BASE_URL (HTTPS or a loopback port forward), LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY through the environment.

From apps/agent-platform, run:

    python3 -m evaluation.dataset sample 2025-01-01T00:00:00Z
    python3 -m evaluation.dataset sample 2025-01-01T00:00:00Z --sha256 <baseline-digest>
    python3 -B -m unittest discover -s test -p test_dataset.py

Use the same dataset name, timestamp and returned digest for both experiments. Record only this summary and the active item count in reports. A missing page, an item updated after the timestamp, a mismatched hash or an empty selection stops the run. When historical versions are unavailable, an old snapshot may be impossible to reproduce. Keep the comparison blocked in that case.

The digest includes dataset and item IDs, input, reference answer and metadata in ID order. Only active text cases with reference answers are eligible. Archived rows count toward pagination but not evaluation. Pass only the input to the Agent.
