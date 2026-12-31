# AI Playground

This application runs the lab UI and the App Agent loop. The [application values](deploy/values.yaml) select the release, the [app-base chart](../../charts/app-base/README.md) generates both browser routes, and the [platform](../../kubernetes/llmops/README.md) owns model access and evaluation.

Run `python3 scripts/test_llmops_playground.py` from the repository root with Node 22 and PyYAML installed. Tests use inert adapters and synthetic content. Run `bash apps/ai/check-images.sh` from the repository root to build and probe all three images offline after the build. The images share a synthetic catalogue. Rebuild all three after changing it.

Use Buildx from the repository root with `--build-context tokens=packages/design-tokens apps/ai` (workers use `--build-context samples=apps/ai/samples` with apps/agno or apps/codex on linux/amd64). Build the UI for linux/amd64 and linux/arm64. Pin the published digest in the application values. Keep the release identifiers consistent with the source and gateway configuration. The test checks the local harness hashes and the release hashes. After deployment, check an authenticated turn and compare its trace ID in Langfuse and the archive. A successful health probe alone does not exercise gateway authorization.

## Deployment

Use the [standard registration](../../kubernetes/argocd/applications/apps/README.md). The chart creates the namespace. Remove legacy content mounts when switching to the self-contained images. Keep the sealed files until rollback is no longer required. The SDK route sends the catalogue in developer instructions on every request. Only package material intended for model access.

The chart allows traffic from the production gateway and outbound DNS, agentgateway (inference and agents) and trace-archive (OTLP). The app agent and evaluation exporter share `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`. Without this endpoint neither exports traces. Platform owners also approve the receiving policy and the workload identity. The browser login does not authorize model access.
