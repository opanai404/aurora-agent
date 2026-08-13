# Security Policy

Aurora orchestrates LLM agents and executes tools on your behalf. That makes
input-validation and the tool boundary security-sensitive: a model that is
prompt-injected can ask for a tool call the developer never intended.

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes — active |
| < 0.1   | No — unsupported |

## Reporting a vulnerability

Please do **not** open a public issue. Report privately:

- Open a [private vulnerability report](https://github.com/hrniu/aurora-agent/security/advisories/new)
  on the repository, or
- Email the maintainers at `security@aurora-agent.dev` with a subject prefixed
  `[aurora-agent]`.

Please include:

1. The affected module and version (e.g. `src/mcp/registry.ts`, 0.1.0).
2. A minimal reproduction: DAG shape, agent instructions, tool schema.
3. The impact you believe is reachable (tool spoofing, prompt injection,
   checkpoint tampering, OTel span attribute injection, ...).

You will receive an acknowledgement within 3 business days, and a remediation
timeline within 10. We credit reporters in `CHANGELOG.md` unless they prefer to
stay anonymous.

## Security-relevant design notes

- **Tool arguments are validated** against the MCP `inputSchema` (required
  fields and scalar types) before a local handler runs. Server-side tools rely
  on the MCP server's own validation.
- **Checkpoint files are JSON under the caller's control.** Treat the
  checkpoint directory as trusted storage; do not load snapshots from an
  untrusted location (they can inject `output` values back into a resumed run).
- **OTel attributes** are set from task metadata verbatim; keep `metadata`
  free of newlines and control characters if you export to a log collector.
- **DeterministicLLM** is for offline demos and tests only. It never calls out
  to a model provider and is not a stand-in for a production LLM gateway.
