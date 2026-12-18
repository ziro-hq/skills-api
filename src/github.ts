// Minimal GitHub REST client for skill inputs. Uses GITHUB_TOKEN when set (5000 req/h vs 60).

const API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface RepoRef {
  owner: string;
  repo: string;
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;

/** Parses https://github.com/owner/repo[...] into owner/repo, or returns null. */
export function parseRepoUrl(input: unknown): RepoRef | null {
  if (typeof input !== "string" || input.length > 300) return null;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !["github.com", "www.github.com"].includes(url.hostname)) return null;
  const [owner, rawRepo] = url.pathname.split("/").filter(Boolean);
  const repo = rawRepo?.replace(/\.git$/, "");
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo)) return null;
  return { owner, repo };
}

async function gh<T>(path: string, accept = "application/vnd.github+json"): Promise<T> {
  const headers: Record<string, string> = {
    accept,
    "x-github-api-version": "2022-11-28",
    "user-agent": "ziro-skills-api",
  };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`${API}${path}`, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    const limited = (res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0";
    throw new GitHubError(`GitHub ${res.status} for ${path}`, limited ? 429 : res.status);
  }
  return (accept.endsWith("raw") ? await res.text() : await res.json()) as T;
}

// Files that say the most about stack, entry points, run commands and tests.
const KEY_FILE_PATTERNS: RegExp[] = [
  /^readme(\.(md|rst|txt))?$/i,
  /^package\.json$/,
  /^(pnpm-workspace\.yaml|turbo\.json|nx\.json|lerna\.json)$/,
  /^tsconfig\.json$/,
  /^(vite|next|nuxt|astro|svelte|webpack|rollup)\.config\.(js|ts|mjs|cjs)$/,
  /^(pyproject\.toml|setup\.py|setup\.cfg|requirements\.txt|Pipfile|tox\.ini|pytest\.ini|noxfile\.py)$/,
  /^(Cargo\.toml|go\.mod|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?|mix\.exs|deno\.json|bun\.lockb?)$/,
  /^(Makefile|justfile|Taskfile\.ya?ml|Dockerfile|docker-compose\.ya?ml|compose\.ya?ml|Procfile)$/,
  /^(jest|vitest|playwright|cypress)\.config\.(js|ts|mjs|cjs)$/,
  /^\.github\/workflows\/[^/]+\.ya?ml$/,
  /^(CONTRIBUTING|DEVELOPMENT|HACKING)\.md$/i,
  /^\.env\.example$/,
];

const MAX_FILES = 14;
const MAX_FILE_CHARS = 12_000;
const MAX_TREE_PATHS = 400;

export interface RepoSnapshot {
  fullName: string;
  description: string | null;
  defaultBranch: string;
  primaryLanguage: string | null;
  languages: Record<string, number>;
  topics: string[];
  stars: number;
  license: string | null;
  tree: string[];
  treeTruncated: boolean;
  files: { path: string; content: string; truncated: boolean }[];
}

interface RepoResponse {
  full_name: string;
  description: string | null;
  default_branch: string;
  language: string | null;
  topics?: string[];
  stargazers_count: number;
  license: { spdx_id: string } | null;
  private: boolean;
}

interface TreeResponse {
  truncated: boolean;
  tree: { path: string; type: "blob" | "tree" | "commit"; size?: number }[];
}

async function fetchTree(base: string, branch: string) {
  const treeRes = await gh<TreeResponse>(`${base}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  const blobs = treeRes.tree.filter((e) => e.type === "blob");
  // Shallow paths first so the capped tree still shows the top-level layout of big repos.
  const depth = (p: string) => p.split("/").length;
  const paths = blobs.map((e) => e.path).sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  return { blobs, paths, truncated: treeRes.truncated };
}

export async function fetchRepoSnapshot({ owner, repo }: RepoRef): Promise<RepoSnapshot> {
  const base = `/repos/${owner}/${repo}`;
  const meta = await gh<RepoResponse>(base);
  if (meta.private) throw new GitHubError("Not found", 404);
  const [languages, treeRes] = await Promise.all([
    gh<Record<string, number>>(`${base}/languages`),
    fetchTree(base, meta.default_branch),
  ]);
  const { blobs, paths } = treeRes;

  // Prefer root files, then shallow ones, then workflows.
  const keyPaths = blobs
    .filter((e) => KEY_FILE_PATTERNS.some((re) => re.test(e.path)))
    .sort((a, b) => a.path.split("/").length - b.path.split("/").length)
    .slice(0, MAX_FILES)
    .map((e) => e.path);

  const files = await Promise.all(
    keyPaths.map(async (path) => {
      const raw = await gh<string>(
        `${base}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(meta.default_branch)}`,
        "application/vnd.github.raw",
      ).catch(() => "");
      const truncated = raw.length > MAX_FILE_CHARS;
      return { path, content: truncated ? raw.slice(0, MAX_FILE_CHARS) : raw, truncated };
    }),
  );

  return {
    fullName: meta.full_name,
    description: meta.description,
    defaultBranch: meta.default_branch,
    primaryLanguage: meta.language,
    languages,
    topics: meta.topics ?? [],
    stars: meta.stargazers_count,
    license: meta.license?.spdx_id ?? null,
    tree: paths.slice(0, MAX_TREE_PATHS),
    treeTruncated: treeRes.truncated || paths.length > MAX_TREE_PATHS,
    files: files.filter((f) => f.content.length > 0),
  };
}

// ---------- Issues (issue-triage) ----------

export interface IssueRef extends RepoRef {
  number: number;
}

/** Parses https://github.com/owner/repo/issues/123 into its parts, or returns null. */
export function parseIssueUrl(input: unknown): IssueRef | null {
  const repoRef = parseRepoUrl(input);
  if (!repoRef) return null;
  const parts = new URL(input as string).pathname.split("/").filter(Boolean);
  if (parts.length !== 4 || parts[2] !== "issues" || !/^\d{1,9}$/.test(parts[3])) return null;
  const number = Number(parts[3]);
  return number > 0 ? { ...repoRef, number } : null;
}

const MAX_ISSUE_BODY_CHARS = 8_000;
const MAX_COMMENTS = 10;
const MAX_COMMENT_CHARS = 1_500;
const MAX_ISSUE_TREE_PATHS = 600;

export class NotAnIssueError extends Error {}

export interface IssueSnapshot {
  repo: string;
  defaultBranch: string;
  primaryLanguage: string | null;
  number: number;
  title: string;
  state: string;
  labels: string[];
  author: string | null;
  createdAt: string;
  body: string;
  bodyTruncated: boolean;
  totalComments: number;
  comments: { author: string | null; body: string; truncated: boolean }[];
  tree: string[];
  treeTruncated: boolean;
}

interface IssueResponse {
  title: string;
  state: string;
  body: string | null;
  labels: (string | { name?: string })[];
  user: { login: string } | null;
  created_at: string;
  comments: number;
  pull_request?: unknown;
}

const cap = (text: string, max: number) =>
  text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: false };

export async function fetchIssueSnapshot({ owner, repo, number }: IssueRef): Promise<IssueSnapshot> {
  const base = `/repos/${owner}/${repo}`;
  const [meta, issue] = await Promise.all([
    gh<RepoResponse>(base),
    gh<IssueResponse>(`${base}/issues/${number}`),
  ]);
  if (meta.private) throw new GitHubError("Not found", 404);
  if (issue.pull_request) throw new NotAnIssueError("That number is a pull request, not an issue");

  // Most recent comments carry the most up-to-date diagnosis.
  const lastPage = Math.max(1, Math.ceil(issue.comments / MAX_COMMENTS));
  const [tree, comments] = await Promise.all([
    fetchTree(base, meta.default_branch),
    issue.comments > 0
      ? gh<{ user: { login: string } | null; body: string | null }[]>(
          `${base}/issues/${number}/comments?per_page=${MAX_COMMENTS}&page=${lastPage}`,
        )
      : Promise.resolve([]),
  ]);

  const body = cap(issue.body ?? "", MAX_ISSUE_BODY_CHARS);
  return {
    repo: meta.full_name,
    defaultBranch: meta.default_branch,
    primaryLanguage: meta.language,
    number,
    title: issue.title.slice(0, 300),
    state: issue.state,
    labels: issue.labels.map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean),
    author: issue.user?.login ?? null,
    createdAt: issue.created_at,
    body: body.text,
    bodyTruncated: body.truncated,
    totalComments: issue.comments,
    comments: comments.slice(-MAX_COMMENTS).map((c) => {
      const b = cap(c.body ?? "", MAX_COMMENT_CHARS);
      return { author: c.user?.login ?? null, body: b.text, truncated: b.truncated };
    }),
    tree: tree.paths.slice(0, MAX_ISSUE_TREE_PATHS),
    treeTruncated: tree.truncated || tree.paths.length > MAX_ISSUE_TREE_PATHS,
  };
}
