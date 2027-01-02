# 按需逐日统计

只在用户要逐日趋势或历史回溯时做，日常不下载导出。优先官方导出，月报和 28 天概览不能代替日明细，缺的日子不补 0，七日总数不拆成单日。

```bash
python3 templates/media/crawl/scripts/collect_activity.py <导出或观察.json> .local/crawl/<当次>/daily.jsonl \
  --format tiktok-export|douyin-export|bilibili-export|youtube-export|json \
  --start YYYY-MM-DD --end YYYY-MM-DD --observed-at <带时区时间>
python3 templates/media/crawl/scripts/interaction_store.py ingest --input .local/crawl/<当次>/daily.jsonl
```

前者校验日期完整、时区和精确计数，出每天一行的指标记录（同一区间重复导入不多出行），后者入库。时区没有官方依据就写 `platform-local`；导出的实际行日期和所选日期不同时以文件为准；浏览器下载先挂监听再点 Download。
