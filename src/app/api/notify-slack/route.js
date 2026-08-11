import { NextResponse } from 'next/server';

// Slack incoming webhook URL. Set in Vercel project settings as
// SLACK_WEBHOOK_URL (production, preview, and development scopes).
// Kept server-side only — never exposed to the client bundle.
const SLACK_WEBHOOK_URL = process.env.SLACK_WEBHOOK_URL;

const TYPE_LABELS = {
  assets:  'Assets requested',
  caption: 'Caption approval requested',
};

export async function POST(request) {
  if (!SLACK_WEBHOOK_URL) {
    return NextResponse.json(
      { error: 'SLACK_WEBHOOK_URL not configured' },
      { status: 500 },
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const {
    requestType,
    conceptId,
    conceptTitle,
    byId,
    requesterLabel,
    appOrigin,
  } = payload || {};

  if (!requestType || !conceptId || !conceptTitle || !appOrigin) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
  }

  const typeLabel = TYPE_LABELS[requestType] || requestType;
  const displayId = byId || conceptId;
  const deepLink = `${appOrigin.replace(/\/$/, '')}/?concept=${encodeURIComponent(conceptId)}&request=open`;

  const slackBody = {
    text: `New request from ${requesterLabel}: ${typeLabel} for "${conceptTitle}" (${displayId})`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: `New request from ${requesterLabel}`, emoji: false },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${conceptTitle}* · \`${displayId}\`\n*Type:* ${typeLabel}`,
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: 'Open in Boneyard' },
            url: deepLink,
            style: 'primary',
          },
        ],
      },
    ],
  };

  let slackRes;
  try {
    slackRes = await fetch(SLACK_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(slackBody),
    });
  } catch (err) {
    return NextResponse.json(
      { error: `Slack fetch failed: ${err?.message || String(err)}` },
      { status: 502 },
    );
  }

  if (!slackRes.ok) {
    const body = await slackRes.text();
    return NextResponse.json(
      { error: `Slack rejected the payload: ${slackRes.status} ${body}` },
      { status: 502 },
    );
  }

  return NextResponse.json({ ok: true });
}
