# 青盾 API 参考

青盾检测服务以 HTTP + JSON 形式提供，所有接口无状态、无需鉴权。

> **服务状态：第一轮内测已结束，官方服务器当前已下线。**
> 本文档描述的是稳定的接口契约，下一阶段服务器开放后可直接对接。自建部署请参考文末说明。

## Base URL

```text
http://<backend-host>:5000
```

官方地址由项目方在[配置指南](https://cheng-jun-hao.github.io/QingDun/setup.html)公布。本地自建默认为 `http://127.0.0.1:5000`。

## 通用约定

| 项 | 说明 |
| --- | --- |
| 内容类型 | 请求与响应均为 `application/json`，字符集 UTF-8 |
| 鉴权 | 当前版本无鉴权，部署到公网时建议在反向代理层自行加访问控制 |
| 跨域 | 服务端已开启 CORS，允许任意来源 |
| 时间格式 | ISO 8601 字符串 |
| 决策枚举 | `block` / `warn` / `allow`，均为小写 |

## 接口一览

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/health` | 健康检查 |
| `POST` | `/api/v1/detect` | 提交 URL 与页面特征进行检测 |
| `POST` | `/api/v1/report` | 上报误报 / 漏报 |
| `GET` | `/api/v1/stats` | 查询聚合统计 |

---

## GET /health

存活探测，不返回业务数据。

**响应 200**

```json
{
  "status": "ok",
  "service": "phishing-detector",
  "version": "1.0.0"
}
```

---

## POST /api/v1/detect

对一个 URL 执行检测。这是核心接口。

### 请求体

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | string | 是 | 待检测的完整 URL |
| `page_data` | object | 否 | 页面特征。不传表示仅做访问前判定（URL + 域名信号） |
| `student_mode` | boolean | 否 | 学生模式，默认 `false`。开启后对校园相关站点更保守 |
| `anonymous_stats` | boolean | 否 | 是否落库检测记录。开启后在响应中返回 `detection_id` |

`page_data` 子字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `title` | string | 页面标题 |
| `meta_description` | string | meta description |
| `body_text` | string | 正文文本，建议截断到 4000 字符以内 |
| `forms` | array | 表单元素列表，用于表单风险分析 |
| `screenshot` | string | 页面截图 base64，供多模态模型做视觉判定 |

### 响应 200

```json
{
  "url": "https://example.com/login",
  "decision": "block",
  "p_final": 0.87,
  "risk_score": 87,
  "confidence": 0.82,
  "veto": "",
  "llm_used": true,
  "student_mode": false,
  "conclusion": "页面冒充银行登录，要求填写银行卡信息",
  "evidence": [
    "域名年龄仅 3 天",
    "表单包含银行卡号输入项"
  ],
  "advice": [
    "请勿在此页面输入任何账号或支付信息",
    "如需访问请手动输入官方域名"
  ],
  "modules": {},
  "notes": [],
  "detection_id": "8f3c1e2a-..."
}
```

### 响应字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `url` | string | 回显请求中的 URL |
| `decision` | string | 最终决策：`block` / `warn` / `allow` |
| `p_final` | number | 最终风险概率，`0.0` ~ `1.0` |
| `risk_score` | integer | 风险评估分，`0` ~ `100`，等于 `p_final × 100` 取整 |
| `confidence` | number | 本次判定的置信度，`0.0` ~ `1.0` |
| `veto` | string | 一票否决原因；为空字符串表示未触发否决 |
| `llm_used` | boolean | 本次是否调用了大模型语义/视觉分析 |
| `student_mode` | boolean | 回显学生模式开关 |
| `conclusion` | string | 面向用户的结论描述 |
| `evidence` | array | 可解释证据条目，供前端展示判定依据 |
| `advice` | array | 处置建议 |
| `modules` | object | 各子模块原始输出，用于调试与证据展示。内部结构随算法迭代变化，业务逻辑不建议依赖其具体字段 |
| `notes` | array | 运行期提示，例如落库失败原因 |
| `detection_id` | string | 仅当 `anonymous_stats` 为 `true` 时返回 |

### 决策阈值

```text
p_final > 0.75        →  block
0.40 ≤ p_final ≤ 0.75 →  warn
p_final < 0.40        →  allow
```

### 错误响应

| 状态码 | 场景 | 响应体 |
| --- | --- | --- |
| `400` | 缺少 `url` 字段 | `{"error": "missing url"}` |
| `500` | 检测管线异常 | 返回结构与成功响应一致的兜底对象，`decision` 固定为 `allow` |

检测管线异常时**按放行处理（fails-open）**，而不是默认拦截。这是有意的可用性设计：检测服务不可用时，不应让用户被全站拦截。调用方可通过 `500` 状态码与 `notes`、`conclusion` 字段识别该情况。

---

## POST /api/v1/report

用户主动上报误报或漏报。不受匿名统计开关约束。

### 请求体

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | string | 是 | 被误判的 URL |
| `type` | string | 否 | `false_positive`（误报）或 `false_negative`（漏报），默认 `false_positive` |
| `detection_id` | string | 否 | 关联的检测记录 ID |
| `result` | object | 否 | 客户端缓存的检测结果快照 |
| `user_note` | string | 否 | 用户补充说明 |

### 响应 200

```json
{
  "status": "received",
  "type": "false_positive",
  "detection_id": "8f3c1e2a-...",
  "url_hash": "a1b2c3d4...",
  "stored": true,
  "report_id": "e5f6a7b8-..."
}
```

| 字段 | 说明 |
| --- | --- |
| `status` | 固定为 `received` |
| `url_hash` | 原始 URL 的 SHA256，落库只保存此值 |
| `stored` | 是否成功落库 |
| `report_id` | 上报记录 ID；落库失败时为 `null` |
| `message` | 仅落库失败时出现，说明失败原因 |

### 隐私说明

原始 URL 只在请求处理过程中用于当场计算 SHA256 与注册域名，**不落库**。`result` 快照会先裁剪掉证据文案再写入。

落库失败不会返回 5xx 给用户，而是通过 `stored: false` 与 `message` 字段暴露。

### 错误响应

| 状态码 | 场景 |
| --- | --- |
| `400` | 缺少 `url`，或 `type` 不在允许值内 |

---

## GET /api/v1/stats

返回聚合统计。数据来源为本地检测与上报记录；未开启匿名统计时检测表为空，此处返回全 0 —— 这是预期行为，不是故障。

### 响应 200

```json
{
  "total_detections": 1280,
  "blocked": 312,
  "warned": 208,
  "allowed": 760,
  "false_positive_rate": 0.021,
  "false_positive_reports": 27,
  "false_negative_reports": 4
}
```

统计查询失败时返回全 0 骨架，并在 `message` 字段说明原因，不使用 5xx。

---

## 调用示例

### cURL

```bash
curl -X POST http://127.0.0.1:5000/api/v1/detect \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com/login"}'
```

### Python

```python
import requests

resp = requests.post(
    "http://127.0.0.1:5000/api/v1/detect",
    json={"url": "https://example.com/login"},
    timeout=15,
)
result = resp.json()
print(result["decision"], result["p_final"])
```

也可直接使用仓库内的 [Python SDK](../sdk/python/README.md)：

```python
from qingdun import QingDunClient

client = QingDunClient(base_url="http://127.0.0.1:5000")
result = client.detect("https://example.com/login")
if result.is_blocked:
    print(result.conclusion)
```

### JavaScript

```js
const resp = await fetch("http://127.0.0.1:5000/api/v1/detect", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ url: "https://example.com/login" }),
});
const result = await resp.json();
```

或使用 [JavaScript SDK](../sdk/javascript/README.md)：

```js
import { QingDunClient } from "./qingdun.js";

const client = new QingDunClient({ baseUrl: "http://127.0.0.1:5000" });
const result = await client.detect("https://example.com/login");
if (result.isBlocked) console.warn(result.conclusion);
```

## 机器可读规范

完整 OpenAPI 3.0 规范见 [openapi.yaml](./openapi.yaml)，可导入 Postman、Apifox、Swagger UI，或用 `openapi-generator` 生成任意语言客户端。

## 自建部署

本仓库不包含后端服务源码，官方后端不开源。如果你需要在本地复现完整检测能力，可基于本文档的接口契约自行实现服务端，再让浏览器扩展指向你的服务地址。
