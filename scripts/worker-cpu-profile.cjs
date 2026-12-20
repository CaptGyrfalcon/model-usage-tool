// Opt-in diagnostics: V8 code locations only; never capture heap or request data.
const fs = require('node:fs');
const path = require('node:path');
const { Session } = require('node:inspector');
const { threadId } = require('node:worker_threads');
const session = new Session();
const post = (method, params = {}) => new Promise((resolve, reject) => session.post(method, params, (err, result) => err ? reject(err) : resolve(result)));
async function profile() {
  session.connect();
  try {
    await post('Profiler.enable');
    await post('Profiler.setSamplingInterval', { interval: 1000 });
    await post('Profiler.start');
    await new Promise(resolve => setTimeout(resolve, 45000));
    const { profile } = await post('Profiler.stop');
    const dir = process.env.WIDGET_CPU_PROFILE_DIR;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `worker-${process.pid}-${threadId}.cpuprofile`), JSON.stringify(profile));
  } finally { session.disconnect(); }
}
profile().catch(() => {});
