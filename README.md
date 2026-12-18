# DawnForge
Autonomous overnight UI testing, resilience analysis and verified code repair

## Milestone 1: live Omega smoke test

Requires Node.js 22.18+ and the Omega CLI (`@future-agi/omega`, tested with 1.5.0) on `PATH` with an OpenAI login. In PowerShell:

```powershell
npm.cmd ci
omega.cmd auth status
npm.cmd run typecheck
npm.cmd run smoke
```

If OpenAI is not connected, use `omega.cmd setup`. No `.env` is required. The optional model override is documented in `.env.example`; keep credentials in Omega, not this repository.

The smoke test uses the CLI's `omega mcp serve` over stdio for a live model request, which can consume quota. Omega's SDK interprets the model's tool selection and runs `node_version` locally. The test exits successfully only if exactly one call succeeds and its result matches `process.version`.
