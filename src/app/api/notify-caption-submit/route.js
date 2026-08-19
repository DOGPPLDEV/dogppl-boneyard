import { NextResponse } from 'next/server';

// Slack incoming webhook, shared with /api/notify-slack. Kept
// server-side; never exposed to the client bundle.
const SLACK_WEBHOOK_URL = process.env.SLACK_WEBHOOK_URL;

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
    conceptId,
    conceptTitle,
    byId,
    submitterLabel,
    assetDueDate,
    appOrigin,
  } = payload || {};

  if (!conceptId || !conceptTitle || !appOrigin) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
  }

  const displayId = byId || conceptId;
  const deepLink = `${appOrigin.replace(/\/$/, '')}/?concept=${encodeURIComponent(conceptId)}`;
  const dueLine = formatAssetDue(assetDueDate);
  const who = submitterLabel || 'someone';

  const sectionLines = [
    `*${conceptTitle}* · \`${displayId}\``,
    `*Submitted by:* ${who}`,
  ];
  if (dueLine) sectionLines.push(`*Asset due:* ${dueLine}`);

  const slackBody = {
    text: `Caption ready for approval: "${conceptTitle}" (${displayId})`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: 'Caption ready for approval', emoji: false },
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
            text: { type: 'plain_text', text: 'Review in Boneyard' },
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

// Same date formatter as /api/notify-slack; kept in-file to avoid a
// shared helper module for a two-line function.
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
