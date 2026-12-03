// Prints The Quarry's column IDs so they can be pasted into Vercel.
//
// Usage:
//   SLACK_LISTS_TOKEN=xoxp-... QUARRY_LIST_ID=F0... node scripts/quarry-columns.mjs
//
// The list needs at least one item (each item lists every field it has).

const token = process.env.SLACK_LISTS_TOKEN;
const listId = process.env.QUARRY_LIST_ID;
if (!token || !listId) {
  console.error('Set SLACK_LISTS_TOKEN and QUARRY_LIST_ID first.');
  process.exit(1);
}

const res = await fetch('https://slack.com/api/slackLists.items.list', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    Authorization: `Bearer ${token}`,
  },
  body: JSON.stringify({ list_id: listId, limit: 20 }),
});
const body = await res.json();
if (!body.ok) {
  console.error('Slack said:', body.error);
  process.exit(1);
}

const columns = new Map();
for (const item of body.items || []) {
  for (const f of item.fields || []) {
    if (columns.has(f.column_id)) continue;
    const kind = ['rich_text', 'user', 'date', 'link', 'checkbox', 'select']
      .find((k) => k in f) || 'other';
    columns.set(f.column_id, { key: f.key, kind, sample: JSON.stringify(f.value ?? f[kind] ?? '').slice(0, 60) });
  }
}

console.log('column_id\tkey\ttype\tsample');
for (const [id, c] of columns) console.log(`${id}\t${c.key}\t${c.kind}\t${c.sample}`);
console.log('\nName column -> QUARRY_COL_NAME, Assignee -> QUARRY_COL_ASSIGNEE,');
console.log('Due Date -> QUARRY_COL_DUE, Link -> QUARRY_COL_LINK');
