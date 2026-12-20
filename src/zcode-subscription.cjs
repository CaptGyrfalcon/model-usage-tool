const { readCredential, credentialsFile, normalizeQuota } = require('./zcode.cjs');
const { sourceHeaders, normalizeBalance, poolDescriptors } = require('./zcode-buckets.cjs');
const safeError = e => e?.message?.startsWith('ZCode ') ? e.message : 'ZCode 官方额度查询失败，已保留最近成功数据';
function decorate(value, accountKey, cached, now, error = null) {
  return { ...value, accountKey, ok: !error, cached, error,
    quota: value.quota ? { windows: value.quota.windows.map(w => ({ ...w, pool: `${w.id}:${accountKey}`,
      cached: cached || !!w.cached, expired: w.expired || (w.resetsAt != null && w.resetsAt <= now),
      notStarted: w.notStarted || (w.startsAt != null && w.startsAt > now) })) } : undefined };
}
async function fetchSubscription(history, { now = Date.now(), fetchImpl = fetch, file = credentialsFile(), force = false, cachedOnly = false } = {}) {
  let c;
  try { c = readCredential(file); }
  catch (e) { history.saveCache('zcode-active-account', { accountKey: null }); return { ok: false, error: e.message }; }
  const accountKey = c?.accountKey || null;
  history.saveCache('zcode-active-account', { accountKey });
  if (!c) return { ok: false, error: '未找到 ZCode 登录态，请先登录本机 ZCode' };
  const key = `zcode-subscription:${accountKey}`, saved = history.loadCache(key)?.value;
  const old = Number.isFinite(saved?.sampledAt) && Array.isArray(saved?.quota?.windows) ? saved : null;
  const previous = old?.version === 2 && [old.coding, old.startPlan].every(b => !b || Array.isArray(b.windows)) ? old : null;
  const attempt = history.loadCache(`${key}:attempt`)?.value;
  const replay = error => decorate(old, accountKey, true, now, error);
  if (cachedOnly) return old ? { ...replay(null), pending: true } : { accountKey, ok: false, pending: true, error: '额度等待联网同步' };
  if (!force && previous && now >= previous.sampledAt && now - previous.sampledAt < 60000) return replay(null);
  if (!force && attempt?.error && attempt.clientVersion === (c.client?.version || null)
    && now >= attempt.at && now - attempt.at < 60000) return old ? replay(attempt.error) : { accountKey, ok: false, error: attempt.error };
  const request = async (url, authorization, extra = {}) => {
    const r = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { ...extra, Authorization: authorization } });
    if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'ZCode 登录已失效，请在官方客户端重新登录' : 'ZCode 官方用量查询暂不可用');
    const value = await r.json();
    if ([401, 403].includes(value?.code)) throw new Error('ZCode 当前凭据不能读取该额度接口，请在官方客户端确认登录状态');
    return value;
  };
  const origin = c.family === 'zai' ? 'https://api.z.ai' : 'https://bigmodel.cn';
  const coding = async () => {
    if (c.unsupportedScope) throw new Error('ZCode 团队套餐额度尚未接入；以下体验和 Token 卡属于个人账号');
    const [q, p] = await Promise.allSettled([request(origin + '/api/monitor/usage/quota/limit', c.secret).then(v => normalizeQuota(v, now)), request(origin + '/api/biz/subscription/list', c.secret)]);
    const planData = p.status === 'fulfilled' && p.value?.success !== false && [0, 200].includes(p.value?.code) && Array.isArray(p.value.data) ? p.value.data : null;
    const plan = planData?.find(v => v?.status === 'VALID' && v.inCurrentPeriod === true);
    const noPaidPlan = planData?.every(v => v?.inCurrentPeriod === false) === true;
    if (q.status === 'rejected') {
      // The paid list and the trial/card ledger are independent.
      if (noPaidPlan) return { planName: null, windows: [], noPaidPlan, sampledAt: now };
      throw q.reason;
    }
    return { planName: typeof plan?.productName === 'string' ? plan.productName.replace(/[\r\n]/g, ' ').slice(0, 100) : null,
      windows: q.value.windows, noPaidPlan, sampledAt: now };
  };
  const start = async () => {
    if (!c.startJwt) throw new Error(c.startError || 'ZCode 未找到同账号的体验套餐登录态');
    const headers = sourceHeaders(c.client);
    const url = `https://zcode.z.ai/api/v1/zcode-plan/billing/balance?app_version=${encodeURIComponent(c.client.version)}`;
    return normalizeBalance(await request(url, `Bearer ${c.startJwt}`, headers), now);
  };
  const [codingResult, startResult] = await Promise.allSettled([coding(), start()]);
  let current;
  try { current = readCredential(file); } catch {}
  if (current?.accountKey !== accountKey || current?.credentialFingerprint !== c.credentialFingerprint) {
    history.saveCache('zcode-active-account', { accountKey: current?.accountKey || null });
    return { ok: false, error: 'ZCode 账号或登录态已变化，等待重新同步' };
  }
  const warnings = [];
  const choose = (result, previousBranch, optional = false) => {
    if (result.status === 'fulfilled') return { ...result.value, cached: false };
    if (!optional || previousBranch) warnings.push(safeError(result.reason));
    return previousBranch ? { ...previousBranch, cached: true, windows: previousBranch.windows.map(w => ({ ...w, cached: true })) } : null;
  };
  const paid = choose(codingResult, previous?.coding);
  const startPlan = choose(startResult, previous?.startPlan, !c.startJwt && !c.startError);
  const fresh = codingResult.status === 'fulfilled' || startResult.status === 'fulfilled';
  const known = (paid?.noPaidPlan || paid?.windows?.length || startPlan?.windows?.length || (startPlan && startResult.status === 'fulfilled'));
  const error = !fresh || !known && warnings.length ? warnings[0] || 'ZCode 额度暂不可读，已保留最近成功数据' : null;
  if (!fresh || (!known && error)) {
    history.saveCache(`${key}:attempt`, { at: now, error, clientVersion: c.client?.version || null });
    return old ? replay(error) : { accountKey, ok: false, planName: paid?.noPaidPlan ? '付费套餐未开通 · 体验额度待同步' : 'ZCode（套餐未知）', error };
  }
  const windows = [...(paid?.windows || []), ...(startPlan?.windows || [])];
  const activePlans = startPlan?.plans.filter(p => p.status === 'active') || [];
  const planName = [...new Set([paid?.planName, ...activePlans.map(p => p.name)].filter(Boolean))].join(' / ') || 'ZCode（暂无有效套餐）';
  const value = { version: 2, planName, coding: paid, startPlan, warnings, quota: { windows }, sampledAt: now };
  history.saveCache(key, value);
  history.saveCache(`${key}:attempt`, { at: now, error: null, clientVersion: c.client?.version || null });
  const descriptorKey = `zcode-pools:${accountKey}`;
  const savedDescriptors = history.loadCache(descriptorKey)?.value;
  const descriptors = new Map((Array.isArray(savedDescriptors) ? savedDescriptors : []).filter(p => p?.source === 'zcode' && /^zcode-bucket-[a-f0-9]{24}$/.test(p.id)).map(p => [p.id, p]));
  for (const p of poolDescriptors(windows)) descriptors.set(p.id, p);
  history.saveCache(descriptorKey, [...descriptors.values()]);
  const result = decorate(value, accountKey, false, now);
  for (const w of result.quota.windows) if (!w.expired && !w.notStarted && !w.inactive && !w.cached && w.usedPercent != null) {
    history.saveQuotaSample({ source: 'zcode', ...w, timestamp: w.sampledAt });
  }
  return result;
}
module.exports = { fetchSubscription };
