// Prints The Quarry's columns (to check setup, or to pin column IDs
// with the optional QUARRY_COL_* env vars).
//
// Usage:
//   SLACK_LISTS_TOKEN=xoxp-... QUARRY_LIST_ID=F0... node scripts/quarry-columns.mjs

const token = process.env.SLACK_LISTS_TOKEN;
const listId = process.env.QUARRY_LIST_ID;
if (!token || !listId) {
  console.error('Set SLACK_LISTS_TOKEN and QUARRY_LIST_ID first.');
  process.exit(1);
}

async function slack(method, payload) {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  if (!body.ok) throw new Error(`${method}: ${body.error}`);
  return body;
}

const list = await slack('slackLists.items.list', { list_id: listId, limit: 1 });
const item = list.items?.[0];
if (!item) { console.error('Add one item to the list first.'); process.exit(1); }
const info = await slack('slackLists.items.info', { list_id: listId, id: item.id });
console.log('column_id\ttype\tname');
for (const c of info.list?.list_metadata?.schema || []) {
  console.log(`${c.id}\t${c.type}\t${c.name}${c.is_primary_column ? ' (primary)' : ''}`);
}
