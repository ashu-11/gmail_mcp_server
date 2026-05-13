/**
 * Mark every unread message in the mailbox as read (remove UNREAD label).
 * Run from gmail-mcp-server: node src/mark-all-read.js
 */
import './load-env.js';
import { getGmailOrThrow } from './gmail.js';

const BATCH = 1000; // Gmail batchModify max

async function main() {
  const gmail = await getGmailOrThrow();
  let total = 0;

  for (;;) {
    const res = await gmail.users.messages.list({
      userId: 'me',
      q: 'is:unread',
      maxResults: 500,
    });
    const messages = res.data.messages || [];
    if (!messages.length) break;

    const ids = messages.map((m) => m.id);
    for (let i = 0; i < ids.length; i += BATCH) {
      const chunk = ids.slice(i, i + BATCH);
      await gmail.users.messages.batchModify({
        userId: 'me',
        requestBody: {
          ids: chunk,
          removeLabelIds: ['UNREAD'],
        },
      });
      total += chunk.length;
      process.stdout.write(`\rMarked ${total} message(s) as read…`);
    }
  }

  console.log(`\nDone. Marked ${total} message(s) as read.`);
}

main().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
