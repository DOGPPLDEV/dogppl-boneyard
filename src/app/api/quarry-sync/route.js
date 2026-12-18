import { NextResponse } from 'next/server';
import { ensureQuarryRock } from '@/lib/quarry';

// Called after a Boneyard idea is saved with an Asset due date. Makes
// one rock in The Quarry (owner Alex, due = asset due date, Source =
// link back to the idea). Safe to call repeatedly: existing rocks are
// detected and left alone.
export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const { conceptId, conceptTitle, assetDueDate, appOrigin } = body || {};
  if (!conceptId || !conceptTitle || !assetDueDate || !appOrigin) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
  }
  const quarry = await ensureQuarryRock({
    conceptId,
    conceptTitle,
    dueDate: assetDueDate,
    link: `${appOrigin}/?concept=${conceptId}`,
    linkLabel: `Open "${conceptTitle}" in Boneyard`,
  });
  if (quarry.error) console.error('[quarry-sync]', quarry.error);
  return NextResponse.json({ ok: !quarry.error, quarry });
}
