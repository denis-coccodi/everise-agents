// Claude Code PreToolUse hook (Bash and PowerShell), from the everise plugin: blocks the git commands that trample
// other sessions' work, and the ones the repos' skills rule out; asks the user first before a deploy or a write to
// production. Several Claude windows and agents share each repository's object store, stash and checkouts, so a
// command that is harmless alone can wipe or carry off someone else's changes. Exit code 2 blocks the command and
// shows the reason to Claude; an "ask" decision on stdout has the user confirm it.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { newPagesReminder } from './new-pages.ts';

// What Claude Code sends a PreToolUse hook: the tool's input, and the session's directory.
interface HookInput {
  tool_input?: { command?: unknown };
  cwd?: string;
}

// A check run's state, as `gh pr view --json statusCheckRollup` gives it: a check run or a commit status.
interface Check {
  name?: string;
  context?: string;
  conclusion?: string;
  state?: string;
}

const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput;
const command = String(input.tool_input?.command ?? '');
const cwd = input.cwd || process.cwd();

// `git [-C <dir>] <sub>`, anywhere in a chained command.
const git = (sub: string) => new RegExp(String.raw`\bgit(?:\s+-C\s+(?:"[^"]*"|'[^']*'|\S+))*\s+${sub}`);

// The directory a git command acts on: its -C, else the session's.
const dirOf = (sub: string) => {
  const m = command.match(new RegExp(String.raw`\bgit\s+-C\s+("[^"]*"|'[^']*'|\S+)\s+${sub}`));
  return m?.[1] ? m[1].replace(/^["']|["']$/g, '') : cwd;
};

const gitOut = (dir: string, ...args: string[]) => {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};

// A blocked command: the reason, for Claude.
class Blocked extends Error {}

const block = (reason: string): never => {
  throw new Blocked(reason);
};

// Arguments up to the end of this command, not into the next one after && or ;.
const ARGS = String.raw`(?:[^;&|\n]*\s)?`;

// Every check, in order: the first that blocks ends it (block throws), else a deploy or a write to production is
// asked about.
function check(): void {
  if (git(String.raw`add\s+${ARGS}(?:-A|--all|-u|--update|\.|\*)(?:\s|$)`).test(command)) {
    block(
      'stage files by name (git add <file> …). Other sessions share this repo, ' +
        'so -A, -u, "." or "*" can commit their work.',
    );
  }

  if (
    git(String.raw`stash(?:\s*$|\s*[;&|]|\s+pop\b)`).test(command) ||
    (git(String.raw`stash\s+push\b`).test(command) && !/\s-m\s/.test(command))
  ) {
    block(
      'the stash is shared by every worktree and session. Prefer a WIP commit; ' +
        'else `git stash push -u -m "<unique tag>"`, then `git stash apply <sha>` ' +
        'and drop your own entry (never pop).',
    );
  }

  if (
    git(String.raw`reset\s+${ARGS}--hard\b`).test(command) ||
    git(String.raw`clean\s+${ARGS}-\w*f`).test(command) ||
    git(String.raw`(?:checkout|restore)\s+(?:--\s+)?\.(?:\s|$)`).test(command)
  ) {
    block(
      'this discards every uncommitted change in the checkout, which may be ' +
        "another session's. Discard your own files by name instead, or ask the user.",
    );
  }

  const push = command.match(git(String.raw`push\s[^;&|\n]*`))?.[0];
  if (push) {
    if (/\s(?:--force|-f)(?:\s|$)/.test(push)) {
      block('force-push with --force-with-lease, and only to your own branch.');
    }
    if (/\s(?:\S+:)?(?:refs\/heads\/)?main(?:\s|$)/.test(push)) {
      block('main only changes through pull requests (feature-branch skill).');
    }
  }

  if (git(String.raw`commit\b`).test(command)) {
    const branch = gitOut(dirOf('commit'), 'branch', '--show-current');
    if (branch === 'main' || branch === '') {
      block(
        `this checkout is on ${branch || 'a detached HEAD'}. Commit on a ` +
          'bugfix/, hotfix/ or feature/ branch, in your own worktree.',
      );
    }
  }

  // Switching branches carries uncommitted changes along, and in a shared
  // checkout those may be another session's work in progress.
  const switching = git(String.raw`(?:switch|checkout)\s+(?!--\s|\.(?:\s|$))(?:-[cCbB]\s+)?[\w./-]+`);
  if (switching.test(command) && !/\s--\s/.test(command)) {
    const sub = String.raw`(?:switch|checkout)`;
    const status = gitOut(dirOf(sub), 'status', '--porcelain', '--untracked-files=no');
    if (status) {
      block(
        'this checkout has uncommitted changes, maybe from another session. ' +
          'Start a worktree instead (git worktree add ../<name> -b <branch> origin/main).',
      );
    }
  }

  // A new branch, or one renamed, is named feature/, bugfix/ or hotfix/<description> (feature-branch skill).
  const all = (re: RegExp) =>
    [...command.matchAll(new RegExp(re.source, 'g'))].map((m) => (m[1] ?? '').replace(/^["']|["']$/g, ''));
  const named = [
    ...all(git(String.raw`(?:switch\s+-[cC]|checkout\s+-[bB])\s+([^\s;&|]+)`)),
    ...all(git(String.raw`worktree\s+add\s+${ARGS}-[bB]\s+([^\s;&|]+)`)),
    ...all(git(String.raw`branch\s+-[mM]\s+(?:[^\s;&|]+\s+)?([^\s;&|]+)`)),
  ];
  for (const name of named) {
    if (!/^(?:feature|bugfix|hotfix)\/[\w.-]+$/.test(name)) {
      block(`name the branch feature/, bugfix/ or hotfix/<description> (feature-branch skill), not "${name}".`);
    }
  }

  // A production deploy's tag is prod-YYYY-MM-DD-HHMM (trunk-based skill).
  for (const tag of all(git(String.raw`tag\s+${ARGS}(prod-[^\s;&|]*)`))) {
    if (!/^prod-\d{4}-\d{2}-\d{2}-\d{4}$/.test(tag)) block(`tag a production deploy prod-YYYY-MM-DD-HHMM, not "${tag}".`);
  }

  // A pull request merges only once its `test` check has passed (feature-branch skill).
  const merge = command.match(/\bgh\s+pr\s+merge\b([^;&|\n]*)/);
  if (merge) {
    const args = (merge[1] ?? '').trim().split(/\s+/).filter(Boolean);
    const pr = args.find((a, i) => !a.startsWith('-') && !['-R', '--repo'].includes(args[i - 1] ?? ''));
    const at = args.findIndex((a) => a === '-R' || a === '--repo');
    const repo = at >= 0 ? args[at + 1] : undefined;
    let checks: Check[] = [];
    try {
      const view = ['pr', 'view', ...(pr ? [pr] : []), ...(repo ? ['--repo', repo] : []), '--json', 'statusCheckRollup'];
      checks = (JSON.parse(execFileSync('gh', view, { cwd, encoding: 'utf8' })) as { statusCheckRollup: Check[] })
        .statusCheckRollup;
    } catch {
      block("couldn't read the pull request's checks; merge once `gh pr checks` shows `test` passed.");
    }
    const test = checks.find((c) => (c.name ?? c.context) === 'test');
    if ((test?.conclusion ?? test?.state) !== 'SUCCESS') {
      block("the pull request's `test` check hasn't passed; merge only once it has.");
    }
  }

  // Branch protection and rulesets are the user's: never changed to get something merged (feature-branch skill). The
  // one write allowed is protecting a branch that has none yet (setting up a new repository): it only adds rules, so
  // it can't help a merge through. Changing or removing existing protection, and rulesets, stay blocked.
  const PROTECTION_PUT = /(?:^|\s)['"]?\/?repos\/([^/\s'"]+)\/([^/\s'"]+)\/branches\/([^\s'"]+)\/protection['"]?(?=\s|$)/;
  const unprotected = (owner: string, repo: string, branch: string) => {
    try {
      const out = execFileSync('gh', ['api', `repos/${owner}/${repo}/branches/${branch}`, '--jq', '.protected'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return out.trim() === 'false';
    } catch {
      return false;
    }
  };
  for (const [api] of command.matchAll(/\bgh\s+api\b[^;&|\n]*/g)) {
    if (
      !/\/(?:protection|rulesets)\b/.test(api) ||
      !/(?:-X|--method)\s*['"]?(?:PUT|PATCH|POST|DELETE)\b|\s(?:-f|-F|--field|--raw-field|--input)\s/i.test(api)
    ) {
      continue;
    }
    const target = api.match(PROTECTION_PUT);
    const isPut = /(?:-X|--method)\s*['"]?PUT\b/i.test(api);
    if (isPut && target?.[1] && target[2] && target[3] && unprotected(target[1], target[2], target[3])) {
      continue;
    }
    block(
      "branch protection and rulesets are the user's: only a branch with no protection yet may be protected " +
        '(gh api -X PUT repos/<owner>/<repo>/branches/<branch>/protection); to change existing rules, tell the user.',
    );
  }

  // Prettier on the files changed only, never a folder or a glob: a folder run rewrites untouched files' line endings.
  const prettier = command.match(/\bprettier\b[^;&|\n]*/)?.[0];
  if (prettier && /\s(?:--write|-w)\b/.test(prettier)) {
    const isDir = (p: string) => {
      try {
        return statSync(resolve(cwd, p)).isDirectory();
      } catch {
        return false;
      }
    };
    const targets = prettier
      .split(/\s+/)
      .slice(1)
      .map((a) => a.replace(/^["']|["']$/g, ''))
      .filter((a) => a && !a.startsWith('-'));
    if (targets.some((t) => t === '.' || t.endsWith('/') || t.includes('*') || isDir(t))) {
      block('run Prettier on the files you changed (npx prettier --write <file> …), not a folder or a glob.');
    }
  }

  // Writes to production (the API or the site) are the user's call: asked first. Reads and staging stay free.
  const PRODUCTION = /https?:\/\/(?:www\.|apis\.)?everise\.dev(?![\w.-])/i;
  const curl = command.match(/\bcurl\b[^;&|\n]*/)?.[0];
  const web = command.match(/\bInvoke-(?:WebRequest|RestMethod)\b[^;&|\n]*/i)?.[0];
  const writes =
    (curl &&
      PRODUCTION.test(curl) &&
      /(?:-X|--request)\s*['"]?(?:POST|PUT|PATCH|DELETE)\b|\s(?:-d|--data[\w-]*|-F|--form|-T|--upload-file|--json)\s/i.test(
        curl,
      )) ||
    (web && PRODUCTION.test(web) && /-Method\s+['"]?(?:Post|Put|Patch|Delete)\b|\s-Body\s/i.test(web));
  // A deploy by hand (Wrangler, the npm deploy scripts, the production workflow) is the user's call too: production is
  // deployed only when they ask, and staging comes from merging to main (deploy skill).
  const deploys =
    /\bwrangler(?:\.cmd)?\s+(?:[^;&|\n]*\s)?deploy\b/.test(command) ||
    /\bnpm\s+run\s+deploy\b/.test(command) ||
    /\bgh\s+workflow\s+run\s+['"]?deploy-production\b/.test(command);
  // A production deploy of the frontend that brings new pages stops once, so each is made crawlable from the Worker
  // first; '# crawlable-checked' at the end of the command says it was.
  if (/\bgh\s+workflow\s+run\s+['"]?deploy-production\b/.test(command) && !/#\s*crawlable-checked\b/.test(command)) {
    const reminder = newPagesReminder(command, cwd);
    if (reminder) block(reminder);
  }
  const asked = writes ? 'this writes to production (smoke-test skill).' : deploys ? 'this deploys (deploy skill).' : null;
  if (asked) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason: `everise guard: ${asked}`,
        },
      }),
    );
  }
}

// Exit code 2 blocks the command, its stderr telling Claude why. Set, not process.exit(2): on Windows, exiting at once
// while Node is still loading TypeScript as an ES module can crash it (0xC0000409), which doesn't block the command.
try {
  check();
} catch (error) {
  if (!(error instanceof Blocked)) throw error;
  process.stderr.write(`Blocked by the everise guard: ${error.message}\n`);
  process.exitCode = 2;
}
