// Publishing is synchronous: the cached/local view is delivered before any
// network task starts. Errors never replace a good local view with an empty one.
async function localFirstRefresh({ load, local, remote, publish, save, context, invalidate = () => {}, retryOnAccountChange = 0, retryDelayMs = 150 }) {
  const persist = (data, account) => { try { save(data, account); } catch { /* Optional cache; keep usable results. */ } };
  const attempt = async () => {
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
  };
  for (let retries = 0; ; retries++) {
    try { return await attempt(); }
    catch (error) {
      if (error?.code !== 'ACCOUNT_CHANGED' || retries >= retryOnAccountChange) throw error;
      if (retryDelayMs > 0) await new Promise(resolve => setTimeout(resolve, retryDelayMs));
    }
  }
}
module.exports = { localFirstRefresh };
