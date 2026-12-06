import { ExtractError, SUBMISSION_LIMITS } from './extract.js';

/** Where GitHub serves a repository snapshot as a ZIP. Overridable so tests never touch the network. */
export const GITHUB_ZIP_BASE = 'https://codeload.github.com';

export type FetchLike = (url: string, init?: { signal?: AbortSignal; redirect?: 'follow' | 'error' }) => Promise<Response>;

let fetchImpl: FetchLike = (url, init) => fetch(url, init);
/** Tests swap in a fake downloader. */
export function setGithubFetch(f: FetchLike | null) {
  fetchImpl = f ?? ((url, init) => fetch(url, init));
}

const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** Accepts https://github.com/owner/repo, with an optional .git, trailing slash, or /tree/<branch>. Public repos only. */
export function parseGithubUrl(raw: string): { owner: string; repo: string; ref: string } | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || (u.hostname !== 'github.com' && u.hostname !== 'www.github.com')) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/, '');
  if (!NAME.test(owner) || !NAME.test(repo) || repo === '.' || repo === '..') return null;
  let ref = 'HEAD';
  if (parts[2] === 'tree' && parts[3]) {
    ref = parts.slice(3).join('/');
    if (!/^[A-Za-z0-9._/-]{1,200}$/.test(ref) || ref.includes('..')) return null;
  }
  return { owner, repo, ref };
}

/**
 * Reads the body piece by piece and stops as soon as it passes `maxBytes`. GitHub often sends no
 * Content-Length, so the cap has to hold while downloading, not after the whole file is in memory.
 */
async function readCapped(res: Response, maxBytes: number, ctl: AbortController): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      ctl.abort();
      throw new ExtractError('The repository is too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

/** Downloads the repository as a ZIP (size-capped, with a timeout). Throws ExtractError with a user-facing message. */
export async function fetchRepoZip(raw: string): Promise<{ fileName: string; data: Buffer }> {
  const p = parseGithubUrl(raw);
  if (!p) throw new ExtractError('Enter a link to a public GitHub repository');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30_000);
  try {
    const res = await fetchImpl(`${GITHUB_ZIP_BASE}/${p.owner}/${p.repo}/zip/${p.ref}`, { signal: ctl.signal });
    if (res.status === 404) throw new ExtractError('Repository not found. It must be public');
    if (!res.ok) throw new ExtractError('Could not download the repository');
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > SUBMISSION_LIMITS.uploadBytes) throw new ExtractError('The repository is too large');
    const data = await readCapped(res, SUBMISSION_LIMITS.uploadBytes, ctl);
    if (!data.length) throw new ExtractError('The repository is empty');
    return { fileName: `${p.repo}.zip`, data };
  } catch (e) {
    if (e instanceof ExtractError) throw e;
    throw new ExtractError('Could not download the repository');
  } finally {
    clearTimeout(timer);
  }
}
