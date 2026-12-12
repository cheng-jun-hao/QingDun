# 青盾 JavaScript SDK

零依赖，使用标准 `fetch`，浏览器与 Node.js 18+ 通用。ES Module 格式。

> 服务状态：第一轮内测已结束，官方服务器当前已下线。SDK 与接口契约保持稳定，服务器开放后可直接使用。

## 引入

```js
import { QingDunClient } from "./qingdun.js";
```

浏览器里也可以直接当模块加载：

```html
<script type="module">
  import { QingDunClient } from "./qingdun.js";
</script>
```

## 快速开始

```js
const client = new QingDunClient({ baseUrl: "http://127.0.0.1:5000" });

const result = await client.detect("https://example.com/login");

console.log(result.decision);    // block / warn / allow
console.log(result.riskScore);   // 0-100
console.log(result.conclusion);  // 面向用户的结论
console.log(result.evidence);    // 判定依据

if (result.isBlocked) {
  console.warn("已拦截：", result.conclusion);
}
```

## 带页面特征的检测

```js
const result = await client.detectPage("https://example.com/login", {
  title: "账户登录",
  bodyText: "请输入您的银行卡号与密码",
  forms: [{ action: "/submit", inputs: ["card_number", "password"] }],
  screenshot: base64Png,   // 可选，触发多模态视觉判定
});
```

## 上报误报

```js
await client.report("https://www.my-school.edu.cn", {
  type: "false_positive",
  detectionId: result.detectionId,
  userNote: "这是我校官网",
});
```

## API

| 方法 | 说明 |
| --- | --- |
| `health()` | 健康检查 |
| `detect(url, options)` | 检测 URL，返回 `DetectionResult` |
| `detectPage(url, page)` | 带页面特征的检测 |
| `report(url, options)` | 上报误报 / 漏报 |
| `stats()` | 聚合统计 |
| `hashUrl(url)` | 计算 URL SHA256（Node 18+） |

## DetectionResult

| 属性 | 说明 |
| --- | --- |
| `url` | 被检测的 URL |
| `decision` | `block` / `warn` / `allow` |
| `pFinal` | 风险概率 0.0 ~ 1.0 |
| `riskScore` | 风险分 0 ~ 100 |
| `confidence` | 判定置信度 |
| `conclusion` | 结论描述 |
| `evidence` | 证据数组 |
| `advice` | 建议数组 |
| `detectionId` | 开启匿名统计时返回 |
| `serviceDegraded` | 服务端降级放行，结果不可信 |

便捷判断：`isBlocked` / `isWarned` / `isAllowed`。

## 异常

```js
import { QingDunConnectionError, QingDunAPIError } from "./qingdun.js";

try {
  await client.detect("https://example.com");
} catch (err) {
  if (err instanceof QingDunConnectionError) {
    console.log("连不上服务，服务器可能未开放");
  } else if (err instanceof QingDunAPIError) {
    console.log("服务端错误", err.status);
  }
}
```

## 降级语义

检测管线异常时服务端返回 HTTP 500，但响应体是完整的放行兜底对象。SDK 不抛异常，而是返回 `serviceDegraded: true` 的结果，`decision` 为 `allow`。

内网穿透或反向代理环境建议显式设置超时：

```js
const client = new QingDunClient({ baseUrl: "...", timeoutMs: 20000 });
```

## 运行示例

```bash
node sdk/javascript/example.mjs
node sdk/javascript/example.mjs http://127.0.0.1:5000
```
