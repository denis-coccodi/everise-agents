// The guard hook's decisions on sample commands: run with `node --test`.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const GUARD = fileURLToPath(new URL('../plugins/everise/hooks/guard.ts', import.meta.url));

// A clean git repository with a folder in it, for the commands that look at the checkout.
const repo = mkdtempSync(join(tmpdir(), 'everise-guard-'));
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'chore: init']);
mkdirSync(join(repo, 'libs'));

function decide(command: string) {
  const r = spawnSync('node', [GUARD], { input: JSON.stringify({ tool_input: { command }, cwd: repo }), encoding: 'utf8' });
  if (r.status === 2) return 'block';
  if (r.status === 0) return r.stdout.includes('"ask"') ? 'ask' : 'allow';
  throw new Error(`guard exited ${r.status}: ${r.stderr}`);
}

const cases = {
  block: [
    'git add -A',
    'git add .',
    'git stash',
    'git stash pop',
    'git reset --hard',
    'git clean -fd',
    'git checkout .',
    'git push -f origin feature/x',
    'git push origin main',
    'git commit -m "feat: on main"',
    'git switch -c new-thing origin/main',
    'git checkout -b release/2026',
    'git worktree add ../wt -b wip origin/main',
    'git branch -m worktree-agent-1',
    'git tag -a prod-2026-11-19 -m x',
    'gh pr merge 1 --repo denis-coccodi/no-such-repository --squash',
    'gh api -X PUT repos/o/r/branches/main/protection',
    // Protection that exists already, a part of it, removing it, or one write hidden after another command.
    'gh api -X PUT repos/denis-coccodi/ffxiv-emote-intent/branches/main/protection --input p.json',
    'gh api -X PUT repos/octocat/Hello-World/branches/master/protection/required_status_checks -f strict=true',
    'gh api -X DELETE repos/octocat/Hello-World/branches/master/protection',
    'gh api repos/o/r && gh api -X DELETE repos/denis-coccodi/ffxiv-emote-intent/branches/main/protection',
    'gh api repos/o/r/rulesets -f name=x',
    'npx prettier --write libs',
    'npx prettier --write .',
    'npx prettier --write "libs/**/*.ts"',
  ],
  ask: [
    'curl -X POST https://apis.everise.dev/api/events -d "{}"',
    'curl -s -X DELETE https://everise.dev/api/x',
    'Invoke-RestMethod -Uri https://apis.everise.dev/api/events -Method Post -Body $b',
    'npx wrangler deploy',
    'npx wrangler deploy --env staging',
    'npm run deploy',
    'npm run deploy:staging',
    'gh workflow run deploy-production.yaml',
  ],
  allow: [
    'git add src/a.ts',
    'git stash push -u -m "wip-x"',
    'git push --force-with-lease origin feature/x',
    'git switch -c feature/new-thing origin/main',
    'git checkout -b bugfix/x',
    'git worktree add ../wt -b hotfix/broken origin/main',
    'git branch -m worktree-agent-1 feature/renamed',
    'git branch --show-current',
    'git tag prod-2026-11-19-1430',
    'gh api repos/o/r/branches/main/protection',
    // Protecting a branch that has none yet (a new repository's main).
    'gh api -X PUT repos/octocat/Hello-World/branches/master/protection --input p.json',
    'npx prettier --write src/a.ts docs/index.md',
    'npx prettier --check libs',
    'curl -s https://apis.everise.dev/api/tags',
    'curl -X POST https://staging.apis.everise.dev/api/events -d x',
    'Invoke-RestMethod -Uri https://apis.everise.dev/api/tags',
    'npx wrangler dev --port 8791 --ip 127.0.0.1',
    'npm test',
  ],
};

for (const [expected, commands] of Object.entries(cases)) {
  for (const command of commands) {
    test(`${expected}: ${command}`, () => assert.equal(decide(command), expected));
  }
}

test('blocks switching branches in a checkout with uncommitted changes', () => {
  const dirty = mkdtempSync(join(tmpdir(), 'everise-guard-'));
  execFileSync('git', ['init', '-q', '-b', 'main', dirty]);
  execFileSync('git', ['-C', dirty, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'chore: init']);
  execFileSync('git', ['-C', dirty, 'checkout', '-q', '-b', 'feature/a']);
  execFileSync('git', ['-C', dirty, 'commit', '-q', '--allow-empty', '-m', 'feat: a'], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  // A tracked file, then changed.
  const file = join(dirty, 'a.txt');
  spawnSync('node', ['-e', `require('fs').writeFileSync(${JSON.stringify(file)}, 'a')`]);
  execFileSync('git', ['-C', dirty, 'add', 'a.txt']);
  const r = spawnSync('node', [GUARD], {
    input: JSON.stringify({ tool_input: { command: 'git switch main' }, cwd: dirty }),
    encoding: 'utf8',
  });
  assert.equal(r.status, 2);
});

// An everise-frontend checkout deployed to production at a prod-* tag, then given a new route and the planner's
// flag switched on in production; `fresh` has none since its tag.
const author = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
function frontend(fresh = false) {
  const dir = join(mkdtempSync(join(tmpdir(), 'everise-guard-')), 'everise-frontend');
  mkdirSync(join(dir, 'apps/everise/src/app'), { recursive: true });
  mkdirSync(join(dir, 'apps/everise/src/environments'), { recursive: true });
  mkdirSync(join(dir, 'libs/home/feature-home/src'), { recursive: true });
  const write = (path: string, text: string) => writeFileSync(join(dir, path), text);
  const commit = (message: string) => {
    execFileSync('git', ['-C', dir, 'add', '-A'], { env: author });
    execFileSync('git', ['-C', dir, 'commit', '-q', '-m', message], { env: author });
  };
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  write('apps/everise/src/app/app.routes.ts', "export const R = [{ path: 'roulette' }, { path: '**' }];\n");
  write('apps/everise/src/environments/environment.prod.ts', 'export const e = { features: { planner: false } };\n');
  commit('feat: start');
  execFileSync('git', ['-C', dir, 'tag', 'prod-2026-01-01-0000']);
  if (!fresh) {
    write('libs/home/feature-home/src/home.routes.ts', "export const A = [{ path: '', title: 'About' }];\n");
    write('apps/everise/src/app/app.routes.ts', "export const R = [{ path: 'roulette' }, { path: 'about' }, { path: '**' }];\n");
    write('apps/everise/src/environments/environment.prod.ts', 'export const e = { features: { planner: true } };\n');
    commit('feat: about');
  }
  return dir;
}

function deploy(command: string, cwd: string) {
  return spawnSync('node', [GUARD], { input: JSON.stringify({ tool_input: { command }, cwd }), encoding: 'utf8' });
}

test('stops a production deploy of the frontend that brings new pages, naming them', () => {
  const r = deploy('gh workflow run deploy-production.yaml --ref main', frontend());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /since prod-2026-01-01-0000/);
  assert.match(r.stderr, /route 'about' in apps\/everise\/src\/app\/app\.routes\.ts/);
  assert.match(r.stderr, /route '' in libs\/home\/feature-home\/src\/home\.routes\.ts/);
  assert.match(r.stderr, /the planner feature switched on/);
  assert.doesNotMatch(r.stderr, /'roulette'|'\*\*'/);
});

test('asks as for any deploy once the new pages are checked, or when there are none', () => {
  const checked = deploy('gh workflow run deploy-production.yaml --ref main # crawlable-checked', frontend());
  assert.equal(checked.status, 0);
  assert.match(checked.stdout, /"ask"/);
  const none = deploy('gh workflow run deploy-production.yaml --ref main', frontend(true));
  assert.equal(none.status, 0);
  assert.match(none.stdout, /"ask"/);
});

test("leaves the backend's production deploy to the usual ask", () => {
  const r = deploy('gh workflow run deploy-production.yaml -R denis-coccodi/everise-backend --ref main', frontend());
  assert.equal(r.status, 0);
  assert.match(r.stdout, /"ask"/);
});
