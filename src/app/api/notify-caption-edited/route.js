import { NextResponse } from 'next/server';

// Resend API key. Set in Vercel project settings as RESEND_API_KEY
// across production + preview + development. Kept server-side only.
const RESEND_API_KEY = process.env.RESEND_API_KEY;

// Sandbox sender until dogppl.co is verified in Resend. Swap to
// alerts@dogppl.co (or similar) once the domain is set up.
const FROM_ADDRESS = 'DOG PPL Boneyard <onboarding@resend.dev>';

export async function POST(request) {
  if (!RESEND_API_KEY) {
    return NextResponse.json(
      { error: 'RESEND_API_KEY not configured' },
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
    toEmail,
    submitterName,
    editorName,
    conceptId,
    conceptTitle,
    byId,
    captionOriginal,
    captionEdited,
    appOrigin,
  } = payload || {};

  if (!toEmail || !conceptId || !conceptTitle || !appOrigin) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
  }

  const displayId = byId || conceptId;
  const editor = editorName || 'Alex';
  const submitter = submitterName || 'you';
  const deepLink = `${appOrigin.replace(/\/$/, '')}/?concept=${encodeURIComponent(conceptId)}`;

  const subject = `${editor} edited your caption on "${conceptTitle}"`;
  const html = buildHtml({
    editor,
    submitter,
    conceptTitle,
    displayId,
    captionOriginal: captionOriginal || '(no caption on file)',
    captionEdited: captionEdited || '(caption cleared)',
    deepLink,
  });
  const text = buildText({
    editor,
    submitter,
    conceptTitle,
    displayId,
    captionOriginal: captionOriginal || '(no caption on file)',
    captionEdited: captionEdited || '(caption cleared)',
    deepLink,
  });

  let res;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: FROM_ADDRESS,
        to: [toEmail],
        subject,
        html,
        text,
      }),
    });
  } catch (err) {
    return NextResponse.json(
      { error: `Resend fetch failed: ${err?.message || String(err)}` },
      { status: 502 },
    );
  }

  if (!res.ok) {
    const body = await res.text();
    return NextResponse.json(
      { error: `Resend rejected the payload: ${res.status} ${body}` },
      { status: 502 },
    );
  }

  return NextResponse.json({ ok: true });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildHtml({ editor, submitter, conceptTitle, displayId, captionOriginal, captionEdited, deepLink }) {
  return `<!doctype html>
<html>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #181818; background: #f3f1ee; padding: 24px;">
    <div style="max-width: 560px; margin: 0 auto; background: #ffffff; border: 1px solid #d8d3cc; padding: 32px;">
      <p style="font-size: 14px; color: #6d6558; margin: 0 0 8px 0; letter-spacing: 0.08em; text-transform: uppercase;">Boneyard</p>
      <h1 style="font-size: 22px; font-weight: 500; margin: 0 0 16px 0;">${escapeHtml(editor)} edited your caption</h1>
      <p style="font-size: 14px; line-height: 1.5; margin: 0 0 24px 0;">
        On concept <strong>${escapeHtml(conceptTitle)}</strong> (${escapeHtml(displayId)}).
      </p>

      <div style="border-left: 3px solid #b5532a; padding: 8px 12px; margin-bottom: 16px; background: #faf7f4;">
        <p style="font-size: 11px; color: #6d6558; letter-spacing: 0.14em; text-transform: uppercase; margin: 0 0 6px 0;">Your original</p>
        <p style="font-size: 14px; line-height: 1.45; white-space: pre-wrap; margin: 0;">${escapeHtml(captionOriginal)}</p>
      </div>

      <div style="border-left: 3px solid #4a7a2f; padding: 8px 12px; margin-bottom: 24px; background: #f5f7f0;">
        <p style="font-size: 11px; color: #6d6558; letter-spacing: 0.14em; text-transform: uppercase; margin: 0 0 6px 0;">${escapeHtml(editor)}'s edit</p>
        <p style="font-size: 14px; line-height: 1.45; white-space: pre-wrap; margin: 0;">${escapeHtml(captionEdited)}</p>
      </div>

      <p style="font-size: 14px; line-height: 1.5; margin: 0 0 24px 0;">
        <a href="${escapeHtml(deepLink)}" style="color: #181818; text-decoration: underline;">Open the concept in Boneyard →</a>
      </p>

      <p style="font-size: 12px; color: #8f8677; margin: 24px 0 0 0;">
        You're receiving this because ${escapeHtml(submitter)} submitted this caption for approval.
      </p>
    </div>
  </body>
</html>`;
}

function buildText({ editor, submitter, conceptTitle, displayId, captionOriginal, captionEdited, deepLink }) {
  return `${editor} edited your caption on "${conceptTitle}" (${displayId}).

YOUR ORIGINAL
${captionOriginal}

${editor.toUpperCase()}'S EDIT
${captionEdited}

Open in Boneyard: ${deepLink}

You're receiving this because ${submitter} submitted this caption for approval.
`;
}
