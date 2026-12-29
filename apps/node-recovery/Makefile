# node-recovery — test / multi-arch build + GHCR push (same flow as apps/kensan)
-include ../../.env    # repo root .env (WRITE_GHCR_PAT / GITHUB_USER)
CONTAINER_RUNTIME ?= docker
IMAGE ?= ghcr.io/yu-min3/kensan-node-recovery
TAG ?= dev
PLATFORMS ?= linux/amd64,linux/arm64
WRITE_GHCR_PAT ?= $(GITHUB_GHCR_PAT)

.PHONY: test login k8s-build

test:
	uv run --group dev ruff check .
	uv run --group dev pytest -q

login:
	@echo "$(WRITE_GHCR_PAT)" | $(CONTAINER_RUNTIME) login ghcr.io -u $${GITHUB_USER:-yu-min3} --password-stdin

k8s-build:
	$(CONTAINER_RUNTIME) buildx build --platform=$(PLATFORMS) -t $(IMAGE):$(TAG) --push .
