# everise-agents

Everise's shared [Claude Code](https://code.claude.com) setup, as a plugin: what both of Everise's repositories,
[everise-backend](https://github.com/denis-coccodi/everise-backend) and
[everise-frontend](https://github.com/denis-coccodi/everise-frontend), use: the agents and the hooks. Each repository keeps its own
`CLAUDE.md` and skills (its code rules, deploys, docs), which the agents read from its files, so the rules change with
the code in the same pull request.

| Part | What it does |
| --- | --- |
| `everise:orchestrator` agent | Plans work across both repositories and keeps each feature's plan in a GitHub issue, hands each piece to an agent in its own worktree, keeps a work board, follows each change to a merged PR. Never edits code. |
| `everise:backend-dev`, `everise:frontend-dev` agents | Make one change in that repository (code, tests, the docs it affects) in their own worktree, and open its PR. |
| `everise:docs-writer` agent | A docs-only change in either repository (technical docs, or the frontend's site guide). |
| `everise:reviewer` agent | Reviews a PR of either repository before it merges, against that repository's rules. Read-only. |
| `everise:ci-doctor` agent | Finds out why an Actions run of either repository failed, and what would fix it. Read-only. |
| `everise:planner-bench` agent | Benchmarks a fight planner change (frontend) on 88 kills' logs, deaths added first. Read-only. |
| `everise:workspace` skill | How the two repositories and the sessions working on them fit together: one git worktree per change, ownership, ports, the board, the order of a change across both. |
| Guard hook | Runs before every shell command. Blocks the git commands that trample other sessions' work (`git add -A`, `git stash`, `reset --hard`, force pushes, commits or pushes to `main`), branches not named `feature/`, `bugfix/` or `hotfix/`, `gh pr merge` before `test` passed, writes to branch protection and rulesets (protecting a branch that has none yet is allowed), `prettier --write` on a folder. Asks first before a deploy or a write to production. Stops a production deploy of the frontend that brings new pages (routes, or a feature switched on, since the last `prod-*` tag) once, to make them crawlable from the Worker first. |
| Session-start hook | Tells each session its checkout, branch, uncommitted files and the repository's other worktrees. |

## Install

The hooks are TypeScript, which Node runs as it is: they need Node 22.18 or later on the `PATH`, and nothing installed.
Each repository turns the plugin on in its committed `.claude/settings.json`. On each machine, once per clone, from
the repository's folder:

```sh
claude plugin marketplace add denis-coccodi/everise-agents --scope project
claude plugin install everise@everise --scope project
```

After an update: `claude plugin update everise@everise` in each repository.

## Use

Claude Code works in either repository as usual; agents run only when asked. To coordinate work across both, run
`npm run orchestrator` from either repository's main checkout. It starts the orchestrator with the other repository
added (`--add-dir`), so it and its agents can reach both checkouts; a setting can't do that. It needs `claude`
on the `PATH`.

Changing the plugin: see [CLAUDE.md](CLAUDE.md).
