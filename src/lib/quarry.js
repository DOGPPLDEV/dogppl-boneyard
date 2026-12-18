// Server-only helper: turns a Boneyard asset request into a rock in
// The Quarry (DOG PPL's shared Slack List of action items).
//
// One request = one rock, so a week of "needs to be created" posts
// becomes separate, individually trackable items.
//
// Configure in Vercel (all scopes). If any required value is missing the
// helper quietly skips, so the existing Slack ping keeps working.
//
//   SLACK_LISTS_TOKEN      Slack token with lists:read and lists:write
//   QUARRY_LIST_ID         ID of The Quarry list (starts with F)
//   QUARRY_ASSIGNEE_ID     (optional) Slack user ID, defaults to Alex
//   QUARRY_COL_*           (optional) override the auto-detected column
//                          IDs: NAME, ASSIGNEE, DUE, LINK
//
// `node scripts/quarry-columns.mjs` prints the list's columns.

const SLACK_API = 'https://slack.com/api/slackLists.items.create';
const DEFAULT_ASSIGNEE = 'UE619CAEL'; // Alex

export function quarryConfigured() {
  return Boolean(process.env.SLACK_LISTS_TOKEN && process.env.QUARRY_LIST_ID);
}

// Column IDs come from env when set; otherwise they are read once from
// the list's own schema (via any existing item) and cached for the life
// of the server: primary text column = Name, first user column =
// Assignee, first date column = Due Date, first link column = Link.
let cachedColumns = null;

async function slack(method, payload) {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: `Bearer ${process.env.SLACK_LISTS_TOKEN}`,
    },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  if (!body.ok) throw new Error(`${method}: ${body.error || res.status}`);
  return body;
}

export async function readQuarrySchema() {
  const listId = process.env.QUARRY_LIST_ID;
  const list = await slack('slackLists.items.list', { list_id: listId, limit: 1 });
  const anyItem = list.items?.[0];
  if (!anyItem) throw new Error('The Quarry needs at least one item to read its columns');
  const info = await slack('slackLists.items.info', { list_id: listId, id: anyItem.id });
  return info.list?.list_metadata?.schema || [];
}

async function resolveColumns() {
  const env = process.env;
  if (env.QUARRY_COL_NAME) {
    return {
      name: env.QUARRY_COL_NAME,
      assignee: env.QUARRY_COL_ASSIGNEE,
      due: env.QUARRY_COL_DUE,
      link: env.QUARRY_COL_LINK,
    };
  }
  if (cachedColumns) return cachedColumns;

  const schema = await readQuarrySchema();
  // To-do style lists use special column types (todo_assignee,
  // todo_due_date) for their built-in Assignee and Due Date columns, so
  // match on type or key rather than only the plain "user"/"date" types.
  const find = (test) => schema.find(test)?.id;
  const name = find((c) => c.is_primary_column) || find((c) => c.type === 'text');
  if (!name) throw new Error('Could not find the Name column in The Quarry');
  const assignee = find((c) => /assignee/i.test(`${c.type} ${c.key}`)) || find((c) => c.type === 'user');
  const due = find((c) => /due/i.test(`${c.type} ${c.key}`)) || find((c) => c.type === 'date');
  const link = find((c) => c.type === 'link');
  cachedColumns = { name, assignee, due, link };
  console.log('[quarry] columns', JSON.stringify(schema.map((c) => [c.id, c.type, c.key])), JSON.stringify(cachedColumns));
  return cachedColumns;
}

// Rocks start with a verb. Asset requests are things Alex makes.
export function rockTitle(conceptTitle) {
  const t = String(conceptTitle || '').trim() || '(untitled)';
  return `Make ${t}`;
}

export async function createQuarryRock({ title, dueDate, link, linkLabel }) {
  if (!quarryConfigured()) return { skipped: true };

  const env = process.env;
  let cols;
  try {
    cols = await resolveColumns();
  } catch (err) {
    return { error: `Quarry setup: ${err?.message || String(err)}` };
  }

  const fields = [
    {
      column_id: cols.name,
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

  if (cols.assignee) {
    fields.push({
      column_id: cols.assignee,
      user: [env.QUARRY_ASSIGNEE_ID || DEFAULT_ASSIGNEE],
    });
  }

  const due = isoDate(dueDate);
  if (cols.due && due) {
    fields.push({ column_id: cols.due, date: [due] });
  }

  if (cols.link && link) {
    fields.push({
      column_id: cols.link,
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

// ---------------------------------------------------------------------
// One rock per Boneyard idea. Before creating, look through The Quarry
// for a rock that already links back to this idea (by its ID, or by the
// title-style link ?concept=<title>) so repeated saves never duplicate.
const knownRockConcepts = new Set();

async function findRockForConcept(conceptId, conceptTitle) {
  const listId = process.env.QUARRY_LIST_ID;
  const needles = [conceptId];
  if (conceptTitle) {
    needles.push(`concept=${encodeURIComponent(conceptTitle)}`.toLowerCase());
  }
  let cursor;
  for (let page = 0; page < 20; page++) {
    const body = await slack('slackLists.items.list', {
      list_id: listId,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    for (const item of body.items || []) {
      const text = JSON.stringify(item).toLowerCase();
      if (needles.some((n) => n && text.includes(n.toLowerCase()))) return item.id;
    }
    cursor = body.response_metadata?.next_cursor;
    if (!cursor) break;
  }
  return null;
}

// Creates the rock for an idea unless one already exists.
export async function ensureQuarryRock({ conceptId, conceptTitle, dueDate, link, linkLabel }) {
  if (!quarryConfigured()) return { skipped: true };
  if (!conceptId) return { error: 'conceptId required' };
  if (knownRockConcepts.has(conceptId)) return { exists: true };
  try {
    const existing = await findRockForConcept(conceptId, conceptTitle);
    if (existing) {
      knownRockConcepts.add(conceptId);
      return { exists: true, itemId: existing };
    }
  } catch (err) {
    return { error: `Quarry lookup: ${err?.message || String(err)}` };
  }
  const res = await createQuarryRock({ title: rockTitle(conceptTitle), dueDate, link, linkLabel });
  if (res.ok) knownRockConcepts.add(conceptId);
  return res;
}
