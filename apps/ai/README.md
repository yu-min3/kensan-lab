# AI Playground

This application runs the lab UI and the App Agent loop. The [application values](../../kubernetes/apps/app-ai/values.yaml) select the release, the [app-base chart](../../charts/app-base/README.md) generates both browser routes, and the [platform](../../kubernetes/llmops/README.md) owns model access and evaluation.

Run `python3 scripts/test_llmops_playground.py` from the repository root with Node 22 and PyYAML installed. Tests use inert adapters and synthetic content. The image excludes the note catalogue and architecture page. Supply those files at runtime. A missing catalogue blocks startup. After updating sealed content, confirm Reloader rolled the pods. Files mounted with subPath stay unchanged in existing pods.

Build from this directory for linux/amd64 and linux/arm64. Pin the published digest in the application values. Keep the release identifiers consistent with the source and gateway configuration. The test checks the local harness hashes and the release hashes. After deployment, check an authenticated turn and compare its trace ID in Langfuse and the archive. A successful health probe alone does not exercise gateway authorization.
