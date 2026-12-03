import { NextResponse } from 'next/server';
import { createQuarryRock, rockTitle } from '@/lib/quarry';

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
    assetDueDate,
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
  const dueLine = formatAssetDue(assetDueDate);

  const sectionLines = [
    `*${conceptTitle}* · \`${displayId}\``,
    `*Type:* ${typeLabel}`,
    `*Requested by:* ${requesterLabel}`,
  ];
  if (dueLine) sectionLines.push(`*Asset due:* ${dueLine}`);

  const slackBody = {
    text: `New request from ${requesterLabel}: ${typeLabel} for "${conceptTitle}" (${displayId})`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: `New request from ${requesterLabel}`, emoji: false },
      },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: sectionLines.join('\n') },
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

  // Also drop the request into The Quarry as its own rock. Non-fatal:
  // the Slack ping above already went out, so a Quarry hiccup is logged
  // and reported but never fails the request.
  let quarry = { skipped: true };
  if (requestType === 'assets') {
    quarry = await createQuarryRock({
      title: rockTitle(conceptTitle),
      dueDate: assetDueDate,
      link: deepLink,
      linkLabel: `Open ${displayId} in Boneyard`,
    });
    if (quarry.error) console.error('[quarry]', quarry.error);
  }

  return NextResponse.json({ ok: true, quarry });
}

// Render a YYYY-MM-DD date (as stored on concept_details.asset_due_date)
// into "Mon, Aug 25" so Slack readers can scan urgency at a glance.
// Any parse failure returns null so the field is quietly omitted rather
// than shipping a broken date string to Slack.
function formatAssetDue(iso) {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
