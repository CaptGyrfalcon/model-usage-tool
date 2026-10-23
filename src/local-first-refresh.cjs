// Publishing is synchronous: the cached/local view is delivered before any
// network task starts. Errors never replace a good local view with an empty one.
async function localFirstRefresh({ load, local, remote, publish, save, context, invalidate = () => {} }) {
  const persist = (data, account) => { try { save(data, account); } catch { /* Optional cache; keep usable results. */ } };
  const account = context();
  const unchanged = () => {
    if (context() === account) return;
    invalidate();
    const error = new Error('登录账号已切换，等待重新同步');
    error.code = 'ACCOUNT_CHANGED';
    throw error;
  };
  const cached = load(account);
  if (cached) publish(cached, 'cache');
  let localData;
  try {
    localData = await local();
    unchanged();
    publish(localData, 'local');
    persist(localData, account);
  } catch (error) {
    if (error.code === 'ACCOUNT_CHANGED') throw error;
    // An unavailable local source must not prevent network recovery.
  }
  let data;
  try { data = await remote(); }
  catch (error) { unchanged(); throw error; }
  unchanged();
  persist(data, account);
  return data;
}
module.exports = { localFirstRefresh };
