# Review: Changes Since Last Commit

Compared with `14550e1` (`Ready for Teams`). Findings are ordered by impact.

## Findings

### [P1] README quick start cannot run from this checkout

**Location:** `README.md` — Quick Start and manual Docker commands

The documented steps depend on `.env.example`, `scripts/start_mac.sh`, `scripts/start_windows.ps1`, and a root `Dockerfile`, none of which exist in the current tree. The README says the platform is still being built, but presents these as runnable instructions. Add the referenced files or label the quick start as pending and provide a working way to run the market data component in the meantime.

**For product managers:** A new user following the setup steps will hit missing-file errors before the app starts. This makes the current onboarding instructions unusable.

### [P2] Project settings allow arbitrary prompts to the external `agy` CLI

**Location:** `.claude/settings.json` — `permissions.allow` and `autoMode.allow`

`Bash(agy -p *)` approves any prompt passed to `agy`, while the accompanying auto-mode rule describes sending planning documents to an external LLM. This is broader than permission for a narrowly defined review command or directory. Restrict the allowed invocation and the files it may read/send, or remove the standing allow rule.

**For product managers:** The project configuration can send content through an external AI tool without asking each time. A broad rule could include material beyond the intended planning documents.

### [P2] Chat malformed-request status is unspecified and conflicts with the API error rule

**Location:** `planning/PLAN.md` — §8 “All errors” and §8 Chat response contract

The general API rule assigns validation errors HTTP 400, while the chat rule says `/api/chat` returns 200 unless the request is malformed without defining the malformed-request status or response shape. Specify whether malformed chat requests use the shared 400 `{"error": ...}` contract (and ensure the implementation follows it) or a different explicit contract.

**For product managers:** The frontend may receive different error formats for a bad chat request than for other bad inputs. A single stated rule makes it easier to show a useful error instead of failing unpredictably.
