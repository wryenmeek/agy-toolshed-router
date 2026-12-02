# Repository ownership and support policy

This document is the maintained policy for the `model-gateway` fork. It records decisions, not GitHub permissions, branch protections, release credentials, or implemented installation migration. See the [upstream-sync and compatibility plan](../plan.md) for proposed future engineering work; where that plan records an earlier open choice, this policy supersedes it.

## Repository and upstream

- **Canonical repository:** [`wryenmeek/agy-toolshed-router`](https://github.com/wryenmeek/agy-toolshed-router).
- **Maintained branch:** `main`.
- **Upstream provenance and recommended sync target:** [`Eigenwise/eigenwise-toolshed`](https://github.com/Eigenwise/eigenwise-toolshed), branch `main`, subtree `plugins/model-gateway/` mapped to this repository root.
- This mapping records provenance and a recommended source for reviewed synchronization. It does not adopt a particular upstream SHA as the current baseline, establish an automated sync, or imply branch protection.

## Distribution identity and runtime boundaries

This fork is the single replacement for the upstream Model Gateway distribution. It retains the shared plugin identity and resources; do not run the upstream copy concurrently with this fork. A `CODEX_GATEWAY_HOME` or other configuration-home override alone does not provide full installation isolation.

The policy does not claim that fork-specific marketplace publication, installation migration, or update lookup has been implemented. The repository's package metadata and historical setup links may still identify upstream. Until a reviewed distribution path is provided, they are not instructions to install this fork. Existing users should treat the two distributions as mutually exclusive, not as side-by-side installs.

Replacement ownership includes shared plugin identity, state, binary, discovery cache, registry and launcher, settings namespace, ports, and process supervision. Preserve existing safety behavior: leave foreign or unknown listeners alone and do not downgrade a newer serving instance. Project-local wiring remains the default; process `ANTHROPIC_BASE_URL` takes precedence over settings. A project/process has one effective base URL; gateways are not transparently chained. Remote Control compatibility uses shared host/port authority and does not provide isolation or permission to edit the hosts file.

## Antigravity CLI (AGY) source and version evidence

Google's first-party CLI documentation is the publisher authority. The verified source chain is:

1. [Google CLI getting-started documentation](https://antigravity.google/docs/getting-started?tab=cli) links the default installers: [`install.sh`](https://antigravity.google/cli/install.sh), [`install.ps1`](https://antigravity.google/cli/install.ps1), and [`install.cmd`](https://antigravity.google/cli/install.cmd).
2. The documented installer obtains the platform artifact URL and SHA-512 from Google's updater manifest. The manifest is a current platform target, not version history.
3. Google's [CLI releases page](https://antigravity.google/releases?tab=cli) links through its first-party release-page code to the [official CLI release repository](https://github.com/google-antigravity/antigravity-cli), its [human release listing](https://github.com/google-antigravity/antigravity-cli/releases), and the machine-readable [GitHub releases feed](https://api.github.com/repos/google-antigravity/antigravity-cli/releases?per_page=100).

The installer/manifest path and GitHub release-history path are both official but are distinct mechanisms. No separately named stable channel contract has been established. Do not infer the CLI publisher from a hostname, package name, editor release, or executable signature alone. The inspected official repository did not expose the CLI implementation/build source; this is a bounded finding, not a universal claim that public source does not exist.

Version labels must remain distinct:

- **Documented known-good reference:** `1.2.1`, retained from historical project documentation. It is not fresh compatibility evidence.
- **Minimum supported:** unset until historical-version and protocol/stream testing establishes a defensible floor.
- **Other versions:** untested until qualified by relevant compatibility/canary evidence; proven incompatibility is unsupported.
- **Latest available:** check the official releases feed or platform manifest at the time of use. Do not preserve a transient observed version as a lasting latest-version claim.

The [CLI troubleshooting documentation](https://antigravity.google/docs/cli/troubleshooting/) documents `AGY_CLI_DISABLE_AUTO_UPDATE=true` as an auto-update opt-out. Use it only in a separately approved, reproducible qualification procedure; this policy does not change runtime enforcement or probe provider/auth endpoints.

## Accountability and release authority

| Area | Accountable owner |
|---|---|
| Runtime and gateway behavior | `@wryenmeek` |
| AGY adapter and compatibility | `@wryenmeek` |
| Dependency manifests and lockfiles | `@wryenmeek` |
| GitHub workflows and release configuration | `@wryenmeek` |
| Release decision | `@wryenmeek` |

[`CODEOWNERS`](../.github/CODEOWNERS) applies the same accountable owner to every current and future repository path, including itself. CODEOWNERS routes review requests; it does not grant access, approve a pull request, or enforce merge policy. Releases require explicit manual approval; there is no auto-release policy. Naming an accountable workflow/release owner does not grant credentials or establish a security gate. No branch protection or ruleset is adopted by this document, and a sole owner cannot approve their own pull request.

## Discovery and dependent work

This policy is the source of truth for repository identity, branch, upstream mapping, distribution choice, AGY source, version evidence, and accountability. README and the Model Gateway skill link here. Work consuming these decisions must use the stated source and distinguish adopted policy from implementation, permissions, and test evidence. Protocol qualification, installation/update migration, and automation remain separate work; future test issues are not prerequisites to recording this policy.
