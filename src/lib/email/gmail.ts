export type InviteEmailResult = {
  sent: boolean;
  error?: string;
};

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function getAccessToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string
): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    error_description?: string;
    error?: string;
  };
  if (!res.ok || !body.access_token) {
    throw new Error(
      body.error_description || body.error || `OAuth token exchange failed (${res.status})`
    );
  }
  return body.access_token;
}

export async function sendInviteEmail(params: {
  to: string;
  inviteUrl: string;
}): Promise<InviteEmailResult> {
  const clientId = process.env.GMAIL_CLIENT_ID?.trim();
  const clientSecret = process.env.GMAIL_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN?.trim();
  const fromEmail = process.env.GMAIL_FROM_EMAIL?.trim();

  if (!clientId || !clientSecret || !refreshToken) {
    return { sent: false, error: 'Gmail credentials are not configured' };
  }

  try {
    const accessToken = await getAccessToken(clientId, clientSecret, refreshToken);
    const boundary = `invite_${crypto.randomUUID().replace(/-/g, '')}`;
    const subject = 'You have been invited to Architech Labs WhatsApp Desk';
    const textBody = [
      'Hello,',
      '',
      'You have been invited to join Architech Labs WhatsApp Desk.',
      '',
      'Click the one-time link below to accept your invitation (expires in 7 days):',
      params.inviteUrl,
      '',
      'If you were not expecting this invitation, you can safely ignore this email.',
    ].join('\r\n');

    const safeUrl = escapeHtml(params.inviteUrl);
    const htmlBody = [
      '<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111827;">',
      '<h2 style="margin:0 0 12px;font-size:20px;">You&apos;re invited to Architech Labs WhatsApp Desk</h2>',
      '<p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#374151;">Click the button below to accept your one-time invitation. This link expires in 7 days.</p>',
      `<p style="margin:0 0 24px;"><a href="${safeUrl}" style="display:inline-block;background:#6d28d9;color:#ffffff;text-decoration:none;padding:10px 20px;border-radius:6px;font-size:14px;font-weight:600;">Accept Invitation</a></p>`,
      `<p style="margin:0 0 8px;font-size:12px;color:#6b7280;">Or copy and paste this link into your browser:</p>`,
      `<p style="margin:0 0 20px;font-size:12px;word-break:break-all;color:#4b5563;">${safeUrl}</p>`,
      '<p style="margin:0;font-size:12px;color:#9ca3af;">If you were not expecting this invitation, you can safely ignore this email.</p>',
      '</div>',
    ].join('');

    const headers = [
      ...(fromEmail ? [`From: ${fromEmail}`] : []),
      `To: ${params.to}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ];

    const mime = [
      ...headers,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      textBody,
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      '',
      htmlBody,
      `--${boundary}--`,
    ].join('\r\n');

    const sendRes = await fetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: toBase64Url(mime) }),
      }
    );

    if (!sendRes.ok) {
      const errText = await sendRes.text().catch(() => '');
      console.error('[sendInviteEmail] Gmail API error:', sendRes.status, errText);
      return { sent: false, error: `Gmail API error (${sendRes.status})` };
    }

    return { sent: true };
  } catch (err) {
    console.error('[sendInviteEmail] failed:', err);
    return {
      sent: false,
      error: err instanceof Error ? err.message : 'Failed to send invitation email',
    };
  }
}
