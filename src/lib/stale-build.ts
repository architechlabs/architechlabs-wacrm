// A release replaces the hashed script files. A page opened before it then asks
// for files that are gone and renders nothing until it is loaded again.

const RETRY_AFTER_MS = 60_000;

export function isMissingBuildFile(problem: unknown): boolean {
  if (typeof problem === 'string')
    return new URL(problem, 'http://local').pathname.startsWith('/_next/static/');
  if (!(problem instanceof Error)) return false;
  return (
    problem.name === 'ChunkLoadError' ||
    /Loading chunk .+ failed|Failed to load chunk/.test(problem.message)
  );
}

/** `previous` is when this tab last reloaded itself for this reason. */
export function shouldReload(previous: string | null, now: number): boolean {
  return !previous || now - Number(previous) > RETRY_AFTER_MS;
}
