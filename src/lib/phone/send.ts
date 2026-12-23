import { toast } from 'sonner';

/** Sends a change and shows why it failed, if it did. */
export async function send(url: string, method: string, body: unknown) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.ok) return true;
  const data = (await res.json().catch(() => null)) as {
    error?: string;
  } | null;
  toast.error(data?.error || 'That did not work. Please try again.');
  return false;
}
