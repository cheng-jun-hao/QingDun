# 青盾 Python SDK

零依赖，仅用标准库，支持 Python 3.7+。

> 服务状态：第一轮内测已结束，官方服务器当前已下线。SDK 与接口契约保持稳定，服务器开放后可直接使用。

## 安装

把 `qingdun.py` 复制到你的项目里，或直接把 `sdk/python` 当作包目录引用。无需 `pip install`。

## 快速开始

```python
from qingdun import QingDunClient

client = QingDunClient(base_url="http://127.0.0.1:5000")

result = client.detect("https://example.com/login")

print(result.decision)      # block / warn / allow
print(result.risk_score)    # 0-100
print(result.conclusion)    # 面向用户的结论
print(result.evidence)      # 判定依据列表

if result.is_blocked:
    print("已拦截：", result.conclusion)
```

## 带页面特征的检测

```python
result = client.detect_page(
    "https://example.com/login",
    title="账户登录",
    body_text="请输入您的银行卡号与密码",
    forms=[{"action": "/submit", "inputs": ["card_number", "password"]}],
    screenshot=base64_png_string,   # 可选，触发多模态视觉判定
)
```

## 上报误报

```python
client.report(
    "https://www.my-school.edu.cn",
    report_type="false_positive",
    detection_id=result.detection_id,
    user_note="这是我校官网",
)
```

## 接口一览

| 方法 | 说明 |
| --- | --- |
| `health()` | 健康检查 |
| `detect(url, ...)` | 检测 URL，返回 `DetectionResult` |
| `detect_page(url, ...)` | 带页面特征的检测 |
| `report(url, ...)` | 上报误报 / 漏报 |
| `stats()` | 聚合统计 |
| `hash_url(url)` | 计算 URL SHA256，与服务端口径一致 |

## DetectionResult

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `url` | str | 被检测的 URL |
| `decision` | str | `block` / `warn` / `allow` |
| `p_final` | float | 风险概率 0.0 ~ 1.0 |
| `risk_score` | int | 风险分 0 ~ 100 |
| `confidence` | float | 判定置信度 |
| `conclusion` | str | 结论描述 |
| `evidence` | list | 证据条目 |
| `advice` | list | 处置建议 |
| `detection_id` | str \| None | 开启匿名统计时返回 |
| `service_degraded` | bool | 服务端降级放行，结果不可信 |

便捷判断：`is_blocked` / `is_warned` / `is_allowed`。

## 异常

```python
from qingdun import QingDunConnectionError, QingDunAPIError

try:
    client.detect("https://example.com")
except QingDunConnectionError:
    print("连不上服务，服务器可能未开放")
except QingDunAPIError as exc:
    print("服务端错误", exc.status_code)
```

## 降级语义

检测管线异常时服务端返回 HTTP 500，但响应体是完整的放行兜底对象。SDK 不会抛异常，而是返回 `service_degraded=True` 的结果，`decision` 为 `allow`。

这是有意的可用性设计——检测不可用时不应让用户被全站拦截。如果你的业务不允许这种降级，请显式检查 `service_degraded`。

## 运行示例

```bash
python sdk/python/example.py
```
