import { isMissingBuildFile, shouldReload } from '@/lib/stale-build';

const KEY = 'reloaded-for-release';

function recover(problem: unknown) {
  if (!isMissingBuildFile(problem)) return;
  try {
    if (!shouldReload(sessionStorage.getItem(KEY), Date.now())) return;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return; // without storage a reload could repeat forever
  }
  window.location.reload();
}

// Capture phase: a script tag that fails to load does not bubble.
window.addEventListener(
  'error',
  (event) =>
    recover(event.target instanceof HTMLScriptElement ? event.target.src : event.error),
  true
);
window.addEventListener('unhandledrejection', (event) => recover(event.reason));
