/**
 * Compose the contact display name once the WhatsApp profile name has
 * synced: "Profile Name (manual name)". The optional name typed in the
 * New Message dialog (contacts.manual_name) is kept in brackets so it
 * is not lost when the webhook replaces the contact name with the
 * profile name.
 */
export function composeSyncedContactName(
  profileName: string,
  manualName?: string | null,
): string {
  const profile = profileName.trim();
  const manual = manualName?.trim() ?? '';
  if (!manual) return profile;
  if (!profile) return manual;
  if (profile.toLowerCase() === manual.toLowerCase()) return profile;
  return `${profile} (${manual})`;
}
