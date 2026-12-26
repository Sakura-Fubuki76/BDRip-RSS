# BDRip-RSS

基于 Cloudflare Workers + D1 + Workers AI 的自用动画蓝光 RSS 聚合与 Telegram 推送服务。

## 功能

- **抓取**：定时拉取多压制组 RSS / `nyaa.si` 源，输出 Atom。
- **刮削**：自动匹配 Bangumi 元数据（封面、评分、标签、简介）。
- **总结**：通过 Workers AI + 可选 Tavily 联网口碑生成精炼中文简介与锐评。
- **详情**：自动生成带压制组标识与 `.torrent` 链接的 Telegraph 页面。
- **推送**：带封面、标签与 Telegraph 详情按钮推送至 Telegram。

## 部署

需要 Node.js 22.13+ 与 Cloudflare 账号。

```bash
npm ci
cp wrangler.jsonc.example wrangler.jsonc

npx wrangler login
npx wrangler d1 create rss
npm run db:init:remote
```

配置 Secrets：

```bash
npx wrangler secret put ADMIN_TOKEN      # 管理接口口令（必填）
npx wrangler secret put TG_TOKEN         # Telegram Bot Token（必填）
npx wrangler secret put PUSH_CHAT_ID     # 推送目标 ID（必填）
npx wrangler secret put TELEGRAPH_TOKEN  # Telegraph Token（可选）
npx wrangler secret put TAVILY_API_KEY   # Tavily 搜索 Key（可选）
```

部署并添加订阅源：

```bash
npm run deploy

curl -X POST "https://<your-worker>.workers.dev/api/feeds" \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://nyaa.si/?page=rss&u=ReinForce","title":"ReinForce"}'
```
