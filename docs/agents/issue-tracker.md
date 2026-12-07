# Issue tracker: GitHub

Issues and specs live in GitHub Issues for
`wryenmeek/agy-toolshed-router`. Use the `gh` CLI.

## Operations

- Create: `gh issue create --title "..." --body-file <file>`
- Read: `gh issue view <number> --comments`
- List: `gh issue list --state open`; fetch labels, author,
  dates, and comments as needed for triage.
- Comment: `gh issue comment <number> --body-file <file>`
- Label: `gh issue edit <number> --add-label "..."`
  and `--remove-label "..."`
- Close: `gh issue close <number>`

When a skill says to publish a ticket, create a GitHub issue.
When it says to fetch a ticket, read the issue and its comments.
Use `--repo wryenmeek/agy-toolshed-router` outside this clone.

## Pull requests as a triage surface

**PRs as a request surface: no.**

An explicitly named PR may still be triaged. GitHub shares one
number space: resolve a bare number with `gh pr view <number>`,
falling back to `gh issue view <number>` when it is not a PR.

For PR checks and review threads, use `gh pr checks <number>` and
`gh pr view <number> --comments` (or `python3 -I ~/session-tracker/pr_status.py <number>`
if that local helper is present).

## Wayfinding

Use a `wayfinder:map` issue as the map and GitHub sub-issues
as child tickets, labeled `wayfinder:<type>`. If sub-issues
are unavailable, use a task list and `Part of #<map>` links.

Use native issue dependencies for blockers when available;
otherwise record `Blocked by: #<number>` links. Select open,
unassigned children without open blockers in map order.

Claim by assigning the ticket to the driving developer.
On resolution, comment, close the ticket, and link the outcome
from the map's Decisions-so-far section.
