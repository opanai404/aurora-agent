# ─────────────────────────────────────────────────────────────
# AURORA · Makefile
# SPDX-License-Identifier: MIT
# ─────────────────────────────────────────────────────────────

BUN      ?= bun
PACKAGE   = aurora-agent

.PHONY: install build typecheck test test-coverage lint lint-fix fmt fmt-check bench clean

install: ## Install dependencies (bun.lock is generated on first run)
	$(BUN) install

build: ## Bundle the library to dist/ (Bun.build + type declarations)
	$(BUN) run scripts/build.ts

typecheck: ## Type-check src, tests, examples and scripts
	$(BUN) run typecheck

test: ## Run the vitest suite
	$(BUN) run test

test-coverage: ## Run tests with v8 coverage and thresholds
	$(BUN) run test:coverage

lint: ## Lint with ESLint (flat config)
	$(BUN) run lint

lint-fix: ## Autofix lint violations
	$(BUN) run lint:fix

fmt: ## Format the tree with Prettier
	$(BUN) run fmt

fmt-check: ## Fail if anything is not Prettier-formatted
	$(BUN) run fmt:check

bench: ## Run the micro-benchmark harness
	$(BUN) run scripts/bench.ts

clean: ## Remove build artifacts and runtime state
	rm -rf dist .coverage .aurora
