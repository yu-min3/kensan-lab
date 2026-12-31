---
type: note
title: "Private canary operations"
tags: [sense, canary]
status: active
created: 2026-10-04
updated: 2026-10-04
---

# Private canary

Offline-generated FastAPI source for the existing kensan-lab repository. This generation does not establish an authenticated Backstage OIDC run.

The image owns `/api/release`; `/api/marker` stores a bounded marker in the retained canary-data PVC. Local tests use a temporary data directory.

Run `make test` or `make build` locally. Initial private image publication needs separate review of the exact source SHA, tag and new-package approval. Image publishing uses the independently gated image workflow. Generation performs no publication or deployment.

## Retained storage

The cluster keeps the app-canary namespace and its canary-data PVC. The Argo CD
Application tracks only those two objects. There is no live service or image
pull credential. The source, package and isolated CI remain available.

## Initial private-package review

1. Check package existence and visibility with an owner credential that has `read:packages`. A 404 from a credential without that scope is inconclusive.
2. Separately review the exact source commit SHA, initial immutable tag v1, private package creation, and rollback. No initial publication is authorized by generation.
3. The Canary CI in this source change builds and tests only. It has no image-publishing job or package token. A separate, reviewed workflow and credential setup are required before the first private-package publication; the source/CI change grants no publication authority.
4. Require the post-push private visibility/repository/digest record and a namespace-local pull Secret ready from the existing Vault reference before adopting the image or deploying.

Health and release checks use the selected Pod on port 8000 through the read-only Kubernetes pods/proxy API. The direct Pod network is not assumed reachable from the host. If authorized observation fails, deployment acceptance stays blocked. Do not enable HTTPRoute, NodePort, Gateway, auth routes, or a public hostname to bypass that prerequisite.
