# 青盾 QingDun

> 浏览器级 AI 反钓鱼检测系统 —— 多模态融合 · 双阶段拦截

青盾把 URL 字符特征 CNN、结构化特征 LightGBM、不可伪造的域名/备案/证书信号，与 LLM 的语义和视觉理解，融合进一条检测管线，在页面加载前与加载中两个阶段完成拦截。

官网：<https://cheng-jun-hao.github.io/QingDun/>
配置指南：<https://cheng-jun-hao.github.io/QingDun/setup.html>

---

## 当前状态

**第一轮内测已结束，敬请期待下一阶段服务器开放。**

官方后端服务已下线，浏览器扩展暂时无法连接官方服务器。下一阶段开放后，新的后端地址将在[配置指南](https://cheng-jun-hao.github.io/QingDun/setup.html)公布。

## 本仓库包含什么

| 目录 | 内容 |
| --- | --- |
| `extension/` | Chrome / Edge 浏览器扩展（Manifest V3） |
| `index.html` `setup.html` `privacy.html` | 官网页面（GitHub Pages 源目录） |
| `website/` | GitHub Pages 发布的同名副本 |
| `assets/` | 官网样式与交互脚本 |
| `docs/` | API 参考文档与 OpenAPI 规范 |
| `sdk/` | Python 与 JavaScript 客户端 SDK |

**不包含**后端服务、机器学习模型权重与训练代码，这些部分不开源。

## 开发者资源

| 资源 | 位置 | 说明 |
| --- | --- | --- |
| 浏览器扩展 | [`extension/`](./extension) | 完整源码，可直接加载为已解压扩展 |
| API 参考 | [docs/API.md](./docs/API.md) | 端点、请求响应字段、阈值、错误语义 |
| OpenAPI 规范 | [docs/openapi.yaml](./docs/openapi.yaml) | 可导入 Postman / Apifox / Swagger UI，或生成任意语言客户端 |
| Python SDK | [sdk/python](./sdk/python/README.md) | 零依赖，仅标准库，Python 3.7+ |
| JavaScript SDK | [sdk/javascript](./sdk/javascript/README.md) | 零依赖，标准 fetch，浏览器与 Node 18+ 通用 |

下载方式：点击仓库页面右上角 **Code → Download ZIP**，解压后 `extension/` 目录即为可直接加载的扩展。

### 快速调用示例

```python
from qingdun import QingDunClient

client = QingDunClient(base_url="http://127.0.0.1:5000")
result = client.detect("https://example.com/login")

if result.is_blocked:
    print(result.conclusion, result.risk_score)
```

```js
import { QingDunClient } from "./qingdun.js";

const client = new QingDunClient({ baseUrl: "http://127.0.0.1:5000" });
const result = await client.detect("https://example.com/login");
if (result.isBlocked) console.warn(result.conclusion);
```

## 功能特性

- **双阶段检测**：访问前完成 URL 与域名信号判定，访问中对灰区结果补充页面内容与截图分析
- **五维加权融合**：URL 风险、不可伪造信号、关键词、表单风险、LLM 语义，加权得到最终风险分
- **三级响应**：`BLOCK` / `WARN` / `ALLOW`，分别对应拦截页、警告横幅、正常放行
- **不可伪造信号**：WHOIS 域名年龄、ICP 备案、SSL 证书三要素并行查询，结果带本地缓存
- **本地黑白名单**：用户自定义白名单直通放行，黑名单命中即刻拦截
- **隐私优先**：检测在本地引擎完成，页面内容不会上传至任何第三方服务器

## 检测架构

```text
URL 输入
  ├─ 01 预处理与黑白名单    短链展开 / IP 归一化 / 黑白名单命中即决
  ├─ 02 双模型 URL 融合     CNN(ONNX) 字符嵌入 + LightGBM 结构化特征
  ├─ 03 不可伪造信号        WHOIS 域名年龄 · ICP 备案 · SSL 证书
  ├─ 04 页面内容分析        关键词类别 · 表单风险 · 品牌上下文一致性
  ├─ 05 LLM 语义与视觉      仅在灰区触发，文本话术 + 页面截图
  └─ 06 五维加权决策        → P_final
```

融合权重：

```text
P_final = 0.25 × URL + 0.20 × 信号 + 0.10 × 关键词 + 0.15 × 表单 + 0.30 × LLM
```

判定阈值：

```text
P_final > 0.75        →  BLOCK   拦截页
0.40 ≤ P_final ≤ 0.75 →  WARN    警告横幅
P_final < 0.40        →  ALLOW   正常放行
```

其中 URL 分支内部采用 CNN 与 LightGBM 的加权融合：

```text
P_url = 0.15 × P_cnn + 0.85 × P_lgbm
```

## 检测指标

基于 PhiUSIIL 与 dataset_phishing 双数据集评估：

| 指标 | 数值 |
| --- | --- |
| 检测准确率 Accuracy | 95.1% |
| 精确率 Precision | 99.4% |
| 召回率 Recall | 62.8% |
| ROC-AUC | 0.951 |
| 融合信号维度 | 5-Dim |
| 检测管线阶段 | 2-Stage |

## 安装扩展

1. 下载或克隆本仓库，找到 `extension/` 目录
2. 浏览器地址栏输入 `edge://extensions`（Edge）或 `chrome://extensions`（Chrome）
3. 打开右上角「开发人员模式」
4. 点击「加载解压缩的扩展」，选择 `extension/` 目录
5. 扩展安装完成，图标出现在工具栏

后端地址配置方式见[配置指南](https://cheng-jun-hao.github.io/QingDun/setup.html)。

## 目录结构

```text
.
├── extension/                 # 浏览器扩展
│   ├── manifest.json          # Manifest V3 配置
│   ├── background.js          # Service Worker：检测调度与统计
│   ├── content.js             # 内容脚本：页面采集与警告横幅
│   ├── block-page/            # 拦截页面
│   ├── popup/                 # 工具栏弹窗
│   ├── options/               # 设置页：后端地址、黑白名单
│   └── icons/                 # 扩展图标
├── index.html                 # 官网首页
├── setup.html                 # 配置指南
├── privacy.html               # 隐私政策
├── website/                   # GitHub Pages 同名副本
├── assets/                    # 样式与交互脚本
├── docs/                      # API 文档
│   ├── API.md                 # 接口参考
│   └── openapi.yaml           # OpenAPI 3.0 规范
├── sdk/                       # 客户端 SDK
│   ├── python/                # Python SDK（零依赖）
│   └── javascript/            # JavaScript SDK（零依赖）
└── .gitignore                 # 白名单策略：仅放行前端、扩展、文档与 SDK
```

## 技术栈

**前端与扩展**：原生 HTML / CSS / JavaScript · Manifest V3 · 无框架依赖

**检测侧**（不开源）：Python · Flask · PyTorch · ONNX Runtime · LightGBM · 多模态 LLM

## 隐私

青盾遵循最小权限原则，仅收集完成反钓鱼检测所必需的数据，检测完成后原始 URL 数据立即从内存中清除。详细说明见[隐私政策](https://cheng-jun-hao.github.io/QingDun/privacy.html)。

## 许可与使用

本仓库内容供学习与技术交流使用。如需商业使用或二次分发，请先联系作者。

青盾为公益性质的校园网络安全项目，检测结果仅供参考，不能替代专业安全审计。
