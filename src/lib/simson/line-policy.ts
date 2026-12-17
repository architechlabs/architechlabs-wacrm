// Optional server-managed pinning for shared developer credentials.
// Once configured, unmapped accounts/lines and omitted directions fail closed.
export function voiceLine(
  account: string,
  line: string,
  from: string | null,
  raw = process.env.SIMSON_VOICE_LINES
) {
  if (raw === undefined)
    return { outbound: true, inbound: true, source: undefined };
  const deny = { outbound: false, inbound: false, source: undefined };
  try {
    const entry = JSON.parse(raw)?.[account]?.[line];
    if (
      !from ||
      !entry ||
      typeof entry.from !== 'string' ||
      !/^\+[1-9]\d{5,14}$/.test(entry.from) ||
      entry.from.slice(1) !== from.replace(/\D/g, '')
    )
      return deny;
    const outbound =
      typeof entry.source === 'string' &&
      /^media:[a-f0-9-]{36}$/.test(entry.source);
    return {
      outbound,
      inbound: typeof entry.inbound === 'string' ? entry.inbound : false,
      source: outbound ? String(entry.source) : undefined,
    };
  } catch {
    return deny;
  }
}
