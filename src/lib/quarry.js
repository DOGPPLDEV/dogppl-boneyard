// Server-only helper: turns a Boneyard asset request into a rock in
// The Quarry (DOG PPL's shared Slack List of action items).
//
// One request = one rock, so a week of "needs to be created" posts
// becomes separate, individually trackable items.
//
// Configure in Vercel (all scopes). If any required value is missing the
// helper quietly skips, so the existing Slack ping keeps working.
//
//   SLACK_LISTS_TOKEN      Slack token with the lists:write scope
//   QUARRY_LIST_ID         ID of The Quarry list (starts with F)
//   QUARRY_COL_NAME        column_id of the Name column
//   QUARRY_COL_ASSIGNEE    column_id of the Assignee column
//   QUARRY_COL_DUE         column_id of the Due Date column
//   QUARRY_COL_LINK        (optional) column_id of a Link column
//   QUARRY_ASSIGNEE_ID     (optional) Slack user ID, defaults to Alex
//
// Run `node scripts/quarry-columns.mjs` to print the column IDs.

const SLACK_API = 'https://slack.com/api/slackLists.items.create';
const DEFAULT_ASSIGNEE = 'UE619CAEL'; // Alex

export function quarryConfigured() {
  return Boolean(
    process.env.SLACK_LISTS_TOKEN &&
    process.env.QUARRY_LIST_ID &&
    process.env.QUARRY_COL_NAME,
  );
}

// Rocks start with a verb. Asset requests are things Alex makes.
export function rockTitle(conceptTitle) {
  const t = String(conceptTitle || '').trim() || '(untitled)';
  return `Make ${t}`;
}

export async function createQuarryRock({ title, dueDate, link, linkLabel }) {
  if (!quarryConfigured()) return { skipped: true };

  const env = process.env;
  const fields = [
    {
      column_id: env.QUARRY_COL_NAME,
      rich_text: [
        {
          type: 'rich_text',
          elements: [
            { type: 'rich_text_section', elements: [{ type: 'text', text: title }] },
          ],
        },
      ],
    },
  ];

  if (env.QUARRY_COL_ASSIGNEE) {
    fields.push({
      column_id: env.QUARRY_COL_ASSIGNEE,
      user: [env.QUARRY_ASSIGNEE_ID || DEFAULT_ASSIGNEE],
    });
  }

  const due = isoDate(dueDate);
  if (env.QUARRY_COL_DUE && due) {
    fields.push({ column_id: env.QUARRY_COL_DUE, date: [due] });
  }

  if (env.QUARRY_COL_LINK && link) {
    fields.push({
      column_id: env.QUARRY_COL_LINK,
      link: [{ original_url: link, display_as_url: false, display_name: linkLabel || 'Open in Boneyard' }],
    });
  }

  let res;
  try {
    res = await fetch(SLACK_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${env.SLACK_LISTS_TOKEN}`,
      },
      body: JSON.stringify({ list_id: env.QUARRY_LIST_ID, initial_fields: fields }),
    });
  } catch (err) {
    return { error: `Quarry fetch failed: ${err?.message || String(err)}` };
  }

  let body;
  try {
    body = await res.json();
  } catch {
    return { error: `Quarry returned ${res.status} with a non-JSON body` };
  }
  if (!body.ok) return { error: `Quarry rejected the item: ${body.error || res.status}` };
  return { ok: true, itemId: body.item?.id };
}

// Accepts YYYY-MM-DD (as stored on concept_details.asset_due_date) and
// returns it unchanged, or null if it doesn't look like a date.
function isoDate(value) {
  if (!value) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  return m ? m[1] : null;
}
