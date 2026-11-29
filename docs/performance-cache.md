# 历史缓存与检查点

参数采样保持每 500 ms 执行，采样断档上限和请求证据规则不变。已完成区间的相同结束时间不再重复 UPDATE；真实流式区间继续延长，显式完成时间仍可收缩之前的观察区间。

`HistoryReadCache` 使用持久 SQL 触发器维护事件、额度、价格的来源修订。触发器不调用 JavaScript，其他连接写入也能更新修订；参数证据和无关 app_cache 写入不淘汰这些缓存。修订随数据事务回滚，事务中的读取不进入缓存，也不记录未提交修订。增加影响读取的新列时，需要更新对应触发器版本，让旧数据库也安装包含新列的 UPDATE 条件。

事件缓存只读取所需范围，扩展时读取缺少的区间。每个来源复用当前范围的不可变行，全部来源视图复用这些对象；同时间按 SQL rowid 保留稳定顺序。多段读取前后若发现事件修订变化，回退到一次 SQL 查询，避免合并不同版本。普通缓存受条目和行数预算限制，另保留最多 8 个当前大范围，避免大历史热查询每次重新解码。这不是严格的内存字节上限，显式查询超大历史仍需对应内存。

聚合缓存用 WeakMap 为不可变行分配精确数字身份，以最多 200,000 个身份位置和 32 个条目比较输入，不强引用旧代行。返回结果仍复制隔离；行修正、选项变化和滚动范围变化会重新计算。超出身份预算的输入正常计算，不缓存聚合结果。

Codex scanner 在持久状态变化时增加 checkpointRevision。未变化提交不生成完整检查点；其他 scanner 继续比较序列化结果。提交状态只保留一份规范 envelope，SQLite 写入复用该 JSON。事件和额度导入成功后才提交检查点；失败恢复最后成功状态。增加新的 Codex 持久状态变更路径时，必须同时递增该 revision。完整历史观察保留，未做按 TTL 裁剪。

JSONL 读取循环处理合法短读，只在完整检查过尾部时跳过未变化文件；未完成行不推进游标。旧检查点缺少尾部标记时会安全重查。文件替换、截断、改写和 UTF-8 部分行继续由原边界检查处理。

验证：

```powershell
npm test
node --expose-gc scripts/benchmark-history-cache.cjs invalidation
node --expose-gc scripts/benchmark-history-cache.cjs corrections
node --expose-gc scripts/benchmark-history-cache.cjs range
node --expose-gc scripts/benchmark-history-cache.cjs large-range
node --expose-gc scripts/benchmark-history-cache.cjs checkpoint
```

基准只使用受控临时目录中的合成数据，不读取真实历史、账号或凭据。第三个参数可指定基线源码目录，使用相同脚本、运行时和负载比较。应同时记录 CPU 时间、耗时、GC 后堆、ArrayBuffer、RSS 和结果摘要；Windows 的短区间 CPU 计时可能记录为 0，不能解释为没有 CPU 消耗。完整历史更正和大范围冷读不保证耗时下降，首要收益是避免无关重建、旧代保留和重复全历史解码。
