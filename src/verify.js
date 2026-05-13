/**
 * Sanity check: same OAuth + Gmail API path as the MCP server (no Cursor needed).
 * Run: npm run verify
 */
import './load-env.js';
import { getGmailOrThrow } from './gmail.js';

async function main() {
  const gmail = await getGmailOrThrow();
  const profile = await gmail.users.getProfile({ userId: 'me' });
  const labels = await gmail.users.labels.list({ userId: 'me' });
  console.log('OK — Gmail API works.');
  console.log('  Signed-in address:', profile.data.emailAddress);
  console.log('  Messages total (approx):', profile.data.messagesTotal);
  console.log('  Label count:', labels.data.labels?.length ?? 0);
  console.log('');
  console.log('If this succeeds, your tokens and .env are valid.');
  console.log('In Cursor, enable the gmail MCP server and use tools like gmail_auth_status.');
}

main().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
