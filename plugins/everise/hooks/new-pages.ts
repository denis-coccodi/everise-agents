// For the guard: the pages a production deploy of everise-frontend brings to production for the first time, so each
// is made crawlable from its Worker before it ships (its tags and words in worker/seo, run_worker_first, the
// sitemap). New since the last production deploy (its prod-* tag): a route added to the app or a library's routes,
// or a feature switched on in the production environment (the planner, when its flag comes off).
import { execFileSync } from 'node:child_process';
import { basename, dirname, resolve } from 'node:path';

const FRONTEND = 'everise-frontend';
const ROUTES = ['apps/everise/src/app/app.routes.ts', ':(glob)libs/**/*.routes.ts'];
const PROD_ENV = 'apps/everise/src/environments/environment.prod.ts';

const git = (dir: string, ...args: string[]) => {
  try {
    return execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15_000,
    }).trim();
  } catch {
    return null;
  }
};

// The everise-frontend checkout a production deploy command is for, or null when it deploys another repository:
// its -R/--repo, else the session's repository; from the backend, the frontend checkout next to it.
function frontendCheckout(command: string, cwd: string): string | null {
  const repo = command.match(/(?:-R|--repo)[\s=]+['"]?([\w.-]+\/[\w.-]+)/)?.[1];
  const common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const root = common ? dirname(common) : null;
  if (root && basename(root) === FRONTEND) return !repo || repo.endsWith(`/${FRONTEND}`) ? root : null;
  if (!repo?.endsWith(`/${FRONTEND}`)) return null;
  const sibling = resolve(root ?? cwd, '..', FRONTEND);
  return git(sibling, 'rev-parse', '--git-dir') ? sibling : null;
}

// What a diff adds, by file: the names `pattern` finds in its added lines and not in its removed ones (a line
// changed or moved around them isn't new).
function added(diff: string, pattern: RegExp): Map<string, string[]> {
  const files = new Map<string, { plus: string[]; minus: Set<string> }>();
  let file = '';
  const names = (line: string) => [...line.matchAll(pattern)].map((m) => m[1] ?? '');
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.replace(/^\+\+\+ (?:b\/)?/, '');
      files.set(file, { plus: [], minus: new Set() });
    } else if (line.startsWith('+')) files.get(file)?.plus.push(...names(line));
    else if (line.startsWith('-') && !line.startsWith('---')) names(line).forEach((n) => files.get(file)?.minus.add(n));
  }
  return new Map([...files].map(([name, { plus, minus }]) => [name, plus.filter((n) => !minus.has(n))]));
}

// The new pages, described for the guard's message ("a route 'about' in libs/home/…"), or none.
function newPages(dir: string): string[] {
  git(dir, 'fetch', '-q', '--tags', 'origin');
  const target = git(dir, 'rev-parse', '--verify', '-q', 'origin/main') ? 'origin/main' : 'HEAD';
  const tag = git(dir, 'describe', '--tags', '--abbrev=0', '--match', 'prod-*', target);
  if (!tag) return [];
  const pages: string[] = [];
  const routes = added(git(dir, 'diff', '-U0', tag, target, '--', ...ROUTES) ?? '', /\bpath:\s*'([^']*)'/g);
  for (const [file, paths] of routes) {
    for (const path of paths) if (path !== '**') pages.push(`a route '${path}' in ${file}`);
  }
  const flags = added(git(dir, 'diff', '-U0', tag, target, '--', PROD_ENV) ?? '', /\b(\w+):\s*true\b/g);
  for (const flag of flags.get(PROD_ENV) ?? []) pages.push(`the ${flag} feature switched on`);
  return pages.length ? [`since ${tag}: ${pages.join('; ')}`] : [];
}

// The reminder for a production deploy of the frontend that brings new pages, or null.
function newPagesReminder(command: string, cwd: string): string | null {
  const dir = frontendCheckout(command, cwd);
  const pages = dir ? newPages(dir) : [];
  if (!pages.length) return null;
  return (
    `this production deploy brings new pages to production (${pages.join('')}). Make each crawlable from the ` +
    "Worker before it ships: in assets.run_worker_first (wrangler.jsonc); its own title, description and words in " +
    "worker/seo (static-pages.ts or a page file of its own), or noindex if it's private; in the sitemap " +
    "(worker/seo/crawling.ts) if it's public; and on the About page if visitors should find it. Check it on a " +
    "local wrangler dev of the production build (curl -A Googlebot), then run the deploy again with " +
    "'# crawlable-checked' at its end."
  );
}

export { newPagesReminder };
