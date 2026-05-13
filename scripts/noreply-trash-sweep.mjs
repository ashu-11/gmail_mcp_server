/**
 * One-off sweep: paginated search + safe-list + trash.
 * Uses the same OAuth as the MCP server (getGmailOrThrow).
 */
import fs from 'fs';
import '../src/load-env.js';
import { getGmailOrThrow } from '../src/gmail.js';

const REPORT_PATH =
  process.env.NOREPLY_REPORT_PATH || '/tmp/noreply-report.json';

/** Scoped to inbox so we do not walk tens of thousands of archived threads. */
const SEARCH_QUERIES = [
  'from:noreply in:inbox',
  'from:no-reply in:inbox',
  'from:donotreply in:inbox',
  'from:do-not-reply in:inbox',
  'from:notifications in:inbox',
];

const BANK_FINANCE = [
  'hdfc',
  'icici',
  'axis',
  'sbi',
  'kotak',
  'yesbank',
  'idfc',
  'indusind',
  'citibank',
  'americanexpress',
  'amex',
  'visa',
  'mastercard',
];

const PAYMENTS = [
  'paypal',
  'paytm',
  'phonepe',
  'gpay',
  'googlepay',
  'razorpay',
  'stripe',
  'payu',
  'cashfree',
  'billdesk',
];

const BROKERS = [
  'zerodha',
  'kite',
  'groww',
  'upstox',
  'indmoney',
  'indstocks',
  'mstock',
  'angelone',
  '5paisa',
  'fundsindia',
  'nse',
  'bse',
  'cdsl',
  'nsdl',
];

const GOV = ['gov.in', 'nic.in', 'incometax', 'gst', 'uidai', 'epfo'];

/** Short tokens use \\b to avoid false positives (e.g. "blogging" ⊃ "login"). */
function matchesSecurityNoise(blob) {
  const b = blob.toLowerCase();
  const checks = [
    /\botp\b/i,
    /\bverification\b/i,
    /security alert/i,
    /password reset/i,
    /two-factor/i,
    /\b2fa\b/i,
    /sign-in/i,
    /\blogin\b/i,
  ];
  return checks.some((re) => re.test(b));
}

const CLOUD_DEV = [
  'github.com',
  'gitlab.com',
  'bitbucket',
  'atlassian',
  'jira',
  'slack',
  'notion',
  'linear',
  'figma',
  'vercel',
  'netlify',
  'aws.amazon.com',
  'amazonaws',
  'google cloud',
  'gcp',
  'microsoft.com',
  'office365',
  'anthropic',
  'openai',
  'cursor.sh',
  'cursor.com',
];

const SUBJECT_TRIGGERS = [
  'otp',
  'verification code',
  'security alert',
  'sign-in attempt',
  'login alert',
  'password',
  'invoice',
  'receipt',
  'statement',
  'tax',
  'kyc',
];

function extractEmails(fromHeader) {
  if (!fromHeader) return [];
  const emails = [];
  const re = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
  let m;
  while ((m = re.exec(fromHeader))) emails.push(m[1].toLowerCase());
  return emails;
}

function headerMap(messages) {
  const last = messages?.[messages.length - 1];
  const headers = last?.payload?.headers || [];
  const map = {};
  for (const h of headers) {
    const name = h.name?.toLowerCase();
    if (name) map[name] = h.value || '';
  }
  return map;
}

function classifySkip(fromRaw, subjectRaw) {
  const from = (fromRaw || '').toLowerCase();
  const subject = (subjectRaw || '').toLowerCase();
  const blob = `${from} ${subject}`;

  for (const t of SUBJECT_TRIGGERS) {
    if (subject.includes(t)) {
      return { skip: true, reason: `subject:${t}`, bucket: 'subject_keyword' };
    }
  }

  if (matchesSecurityNoise(blob)) {
    return { skip: true, reason: 'security_keyword', bucket: 'security_keyword' };
  }

  if (
    from.includes('accounts.google.com') ||
    from.includes('no-reply@accounts.google.com')
  ) {
    return { skip: true, reason: 'google_accounts', bucket: 'accounts_google' };
  }
  if (from.includes('appleid') || from.includes('apple.com')) {
    return { skip: true, reason: 'apple_account', bucket: 'apple_google' };
  }

  const emails = extractEmails(fromRaw || '');
  for (const em of emails) {
    const domain = em.split('@')[1] || '';
    const dom = domain.toLowerCase();

    if (dom.endsWith('.google.com') || dom === 'google.com') {
      return { skip: true, reason: `domain:${dom}`, bucket: 'google_workspace' };
    }

    for (const x of [...BANK_FINANCE, ...PAYMENTS, ...BROKERS]) {
      if (dom.includes(x)) {
        return { skip: true, reason: `domain:${x}`, bucket: `fin:${x}` };
      }
    }
    for (const g of GOV) {
      if (dom.includes(g) || em.includes(g)) {
        return { skip: true, reason: `gov:${g}`, bucket: 'government_tax' };
      }
    }
    for (const c of CLOUD_DEV) {
      if (!c.includes(' ') && dom.includes(c)) {
        return { skip: true, reason: `domain_cloud:${c}`, bucket: 'cloud_dev' };
      }
    }
  }

  for (const g of GOV) {
    if (blob.includes(g)) {
      return { skip: true, reason: `gov_blob:${g}`, bucket: 'government_tax' };
    }
  }

  for (const c of CLOUD_DEV) {
    if (c.includes(' ')) {
      if (blob.includes(c)) {
        return { skip: true, reason: `cloud_phrase:${c}`, bucket: 'cloud_dev' };
      }
    } else if (from.includes(c) || subject.includes(c)) {
      return { skip: true, reason: `cloud_blob:${c}`, bucket: 'cloud_dev' };
    }
  }

  if (!emails.length) {
    return { skip: true, reason: 'ambiguous_no_email', bucket: 'ambiguous' };
  }

  return { skip: false };
}

/** Limits runtime; increase if you need deeper history (each page = up to 50 threads). */
const MAX_PAGES_PER_QUERY = Number(process.env.NOREPLY_MAX_PAGES_PER_QUERY || 20);

async function collectThreadIds(gmail) {
  const ids = new Set();
  const max = 50;
  for (const q of SEARCH_QUERIES) {
    let pageToken;
    let pages = 0;
    do {
      pages++;
      if (pages > MAX_PAGES_PER_QUERY) {
        console.error(
          `WARN: hit MAX_PAGES_PER_QUERY (${MAX_PAGES_PER_QUERY}) for "${q}"; stopping pagination for this query.`,
        );
        break;
      }
      const res = await gmail.users.threads.list({
        userId: 'me',
        q,
        maxResults: max,
        ...(pageToken ? { pageToken } : {}),
      });
      const threads = res.data.threads || [];
      for (const t of threads) ids.add(t.id);
      pageToken = res.data.nextPageToken;
      if (pages === 1 || pages % 25 === 0) {
        console.error(`… "${q}" page ${pages}, +${threads.length} threads (running total ${ids.size})`);
      }
    } while (pageToken);
    console.error(`Done query "${q}": ${pages} page(s), unique ids ${ids.size}`);
  }
  return ids;
}

const CONCURRENCY = 10;

async function mapPool(items, limit, worker) {
  let idx = 0;
  const results = new Array(items.length);
  async function run() {
    while (true) {
      const i = idx++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function main() {
  const gmail = await getGmailOrThrow();
  console.error('Collecting thread IDs (paginated, inbox only)...');
  const ids = await collectThreadIds(gmail);
  const idList = [...ids];
  console.error(`Unique threads: ${idList.length}`);

  let inspected = 0;
  let trashed = 0;
  const skipReasons = [];
  const skipBuckets = {};

  let done = 0;
  await mapPool(idList, CONCURRENCY, async (threadId) => {
    inspected++;
    let from = '';
    let subject = '';
    try {
      const res = await gmail.users.threads.get({
        userId: 'me',
        id: threadId,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject'],
      });
      const msgs = res.data.messages || [];
      const h = headerMap(msgs);
      from = h.from || '';
      subject = h.subject || '';
    } catch (e) {
      console.error(`Skip ${threadId}: fetch error ${e.message}`);
      skipBuckets['fetch_error'] = (skipBuckets['fetch_error'] || 0) + 1;
      done++;
      if (done % 50 === 0) console.error(`Progress ${done}/${idList.length}`);
      return;
    }

    const decision = classifySkip(from, subject);
    if (decision.skip) {
      skipReasons.push({
        threadId,
        from: from.slice(0, 120),
        subject: subject.slice(0, 120),
        reason: decision.reason,
        bucket: decision.bucket,
      });
      skipBuckets[decision.bucket] = (skipBuckets[decision.bucket] || 0) + 1;
      done++;
      if (done % 50 === 0) console.error(`Progress ${done}/${idList.length}`);
      return;
    }

    try {
      await gmail.users.threads.trash({ userId: 'me', id: threadId });
      trashed++;
    } catch (e) {
      console.error(`Trash failed ${threadId}: ${e.message}`);
      skipBuckets['trash_error'] = (skipBuckets['trash_error'] || 0) + 1;
    }
    done++;
    if (done % 50 === 0) console.error(`Progress ${done}/${idList.length}`);
  });

  const report = {
    scopeNote: `Searches used in:inbox. Each query paginates at most ${MAX_PAGES_PER_QUERY} pages (~${MAX_PAGES_PER_QUERY * 50} thread slots/query before dedupe). Set NOREPLY_MAX_PAGES_PER_QUERY to raise the cap. Full mailbox without inbox hit ~15k+ ids (mostly from:notifications).`,
    totalThreadsInspected: inspected,
    totalThreadsTrashed: trashed,
    totalSkipped: inspected - trashed,
    skipBucketCounts: skipBuckets,
    topSkippedSenders: summarizeSenders(skipReasons),
  };

  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
  console.error(`Wrote ${REPORT_PATH}`);
}

function summarizeSenders(skipReasons) {
  const byDomain = {};
  for (const row of skipReasons) {
    const emails = extractEmails(row.from);
    const key =
      emails[0]?.split('@')[1] ||
      row.from.slice(0, 40) ||
      'unknown';
    byDomain[key] = (byDomain[key] || 0) + 1;
  }
  return Object.entries(byDomain)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([sender, count]) => ({ sender, count }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
