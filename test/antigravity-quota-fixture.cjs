// Synthetic shape verified against the installed official grouped-quota RPC.
module.exports = (now = Date.now()) => ({ response: { groups: [
  { displayName: 'Gemini Models', buckets: [
    { bucketId: 'synthetic-gemini-week', displayName: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: .75, resetTime: new Date(now + 3600000).toISOString() },
    { bucketId: 'synthetic-gemini-5h', displayName: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0 },
  ] },
  { displayName: 'Claude and GPT models', buckets: [
    { bucketId: 'synthetic-partner-week', displayName: 'Weekly Limit Remaining', window: 'weekly' },
    { bucketId: 'synthetic-partner-5h', displayName: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 1 },
  ] },
  { displayName: 'Gemini 4 Argon', buckets: [
    { bucketId: 'synthetic-argon-week', displayName: 'Gemini 4 Argon Weekly Limit', window: 'weekly', remainingFraction: 1 },
  ] },
] } });
