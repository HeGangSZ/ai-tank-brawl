# Security Policy

## Supported versions

Only the latest `main` branch is supported with security fixes.

## Reporting a vulnerability

Please report security issues privately to the repository maintainers
(for example via GitHub's private vulnerability reporting) rather than opening
a public issue. Include reproduction steps and the affected version.

## Scope note

AI Tank Arena is a local-first sandbox. Bot processes are isolated by protocol
(JSONL) but **not** by an operating-system sandbox. The web server has no
authentication by default; do not expose it to untrusted networks without an
authenticating reverse proxy.

Validation and benchmarking endpoints are restricted to loopback by default.
