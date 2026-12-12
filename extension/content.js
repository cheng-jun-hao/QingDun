/**
 * Content Script - 内容脚本
 *
 * 职责：
 * 1. 页面加载后采集表单、文本、关键词数据
 * 2. 请求 background 截图
 * 3. 将采集数据发送给 background 做深度检测
 * 4. 根据检测结果注入拦截页/警告横幅
 */

// 与 background.js 保持一致：浏览器内部/基础设施页整体豁免采集与上报。
// Edge 新标签页 ntp.msn.*/edge.* 是外部 https 页，若不走此豁免，
// 访问中深度检测可能把超长 query/索取型 token 误判为钓鱼而整页拦掉。
const SYSTEM_URL =
  /^(chrome|edge|about|devtools):|\b(edgeassets\.|ntp\.)(microsoft|msn)\.|^(edge|ntp)\./i;

function isSystemUrl(url) {
  return !!url && SYSTEM_URL.test(url);
}

// 采集上限（与后端 form_analyzer 保持一致，防御异常页面拖慢采集）
const MAX_FORMS = 50;
const MAX_FIELDS_PER_FORM = 200;
const HIDDEN_VALUE_MAX = 200;
const LABEL_MAX = 100;
const MAX_JS_TARGETS = 50;
const SCRIPT_SCAN_MAX = 20000;

// M11 分级响应
const BLOCK_OVERLAY_ID = "qingdun-block-overlay";
const WARN_BANNER_ID = "qingdun-warn-banner";
const CONTINUE_COUNTDOWN = 10;
const MAX_Z_INDEX = "2147483647";

const ADVICE_DEFAULT = [
  "不要在此页面输入账号、密码、身份证号、银行卡号等任何信息",
  "如需访问该服务，请通过官方 App 或手动输入官网地址进入",
  "若已填写过信息，请立即修改相关账号密码并联系官方客服"
];

/**
 * M13 学生模式：校园高发骗局提醒，与拦截页 block.js 保持一致
 */
const CAMPUS_TIPS = [
  "学校/教务系统绝不会用短信或群消息发链接让你「重新验证学籍」",
  "奖学金、助学金、学费退费一律通过学校官方渠道办理，不会让你先转账或交手续费",
  "「刷单返利」「游戏代练」「兼职打字」几乎全是骗局，要求先垫付的一定是诈骗",
  "陌生人要求共享屏幕、装远程软件、报验证码的，立刻挂断并告知老师或家长",
  "已经转账或填过密码：立刻拨打 110，并联系银行冻结账户，别怕被批评"
];

/**
 * 接收 background 的分级响应指令
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "show_block") {
    try {
      showBlockOverlay(message.url || window.location.href, message.result);
      sendResponse({ success: true });
    } catch (e) {
      sendResponse({ success: false, error: e.message });
    }
    return false;
  }

  if (message.type === "show_warn") {
    try {
      showWarnBanner(message.url || window.location.href, message.result);
      sendResponse({ success: true });
    } catch (e) {
      sendResponse({ success: false, error: e.message });
    }
    return false;
  }
});

/**
 * 页面加载完成后执行采集
 */
window.addEventListener("load", () => {
  // 系统页（chrome://、edge://、Edge 新标签页 ntp.msn.*/edge.* 等）整体豁免，
  // 不拉取挂起警告、不做深度采集，避免被访问中检测误拦。
  if (isSystemUrl(window.location.href)) {
    console.log("[青盾] 系统页面，跳过采集:", window.location.href);
    return;
  }

  // 阶段1 若已判定为中风险，此时内容脚本才就绪，主动拉取挂起的警告
  pullPendingNotice();

  // 额外等待 1s 确保动态内容加载
  setTimeout(() => {
    collectAndReport();
  }, 1000);
});

/**
 * 拉取阶段1 挂起的警告（阶段1 时内容脚本尚未就绪，消息无法送达）
 */
async function pullPendingNotice() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: "get_pending_notice" });
    if (resp && resp.success && resp.notice) {
      showWarnBanner(resp.notice.url, resp.notice.result);
    }
  } catch (e) {
    // background 不可用时忽略
  }
}

/**
 * 采集页面数据并发送给 background
 */
async function collectAndReport() {
  try {
    const pageData = {
      url: window.location.href,
      title: document.title,
      meta_description: getMetaDescription(),
      body_text: getBodyText(),
      forms: analyzeForms(),
      key_elements: getKeyElements()
    };

    // 请求截图
    const screenshotResponse = await chrome.runtime.sendMessage({
      type: "capture_screenshot"
    });

    if (screenshotResponse && screenshotResponse.success) {
      pageData.screenshot = screenshotResponse.dataUrl;
    }
    // 截图失败时不传 screenshot，后端降级处理

    // 发送采集数据给 background 做深度检测
    await chrome.runtime.sendMessage({
      type: "page_data",
      data: pageData
    });
  } catch (err) {
    console.error("[青盾] 页面采集失败:", err);
  }
}

/**
 * 获取 meta description
 */
function getMetaDescription() {
  const meta = document.querySelector('meta[name="description"]');
  return meta ? meta.content : "";
}

/**
 * 获取页面可见文本（前 2000 字符）
 */
function getBodyText() {
  const text = document.body ? document.body.innerText : "";
  return text.substring(0, 2000);
}

/**
 * 表单分析（M06 - 8 维度）
 *
 * 本函数只做**无判断的原料采集**，全部分类与计分在后端
 * backend/engine/form_analyzer.py 完成。理由：
 * 1. 后端可测试可回归，词表调整无需重新发布扩展
 * 2. 外部域判定必须按注册域（eTLD+1）比较，前端没有 PSL
 */
function analyzeForms() {
  const forms = document.querySelectorAll("form");
  const results = [];

  Array.from(forms).slice(0, MAX_FORMS).forEach((form, idx) => {
    const inputs = Array.from(
      form.querySelectorAll("input, select, textarea")
    ).slice(0, MAX_FIELDS_PER_FORM);
    const fields = [];
    const hiddenFields = [];

    inputs.forEach((input) => {
      // 原始属性照抄，不在前端做敏感判定
      fields.push({
        type: (input.type || "").toLowerCase(),
        name: input.name || "",
        id: input.id || "",
        placeholder: input.placeholder || "",
        label: getFieldLabel(input),
        aria_label: input.getAttribute("aria-label") || "",
        autocomplete: (input.getAttribute("autocomplete") || "").toLowerCase()
      });

      if ((input.type || "").toLowerCase() === "hidden") {
        hiddenFields.push({
          name: input.name || "",
          id: input.id || "",
          value: (input.value || "").substring(0, HIDDEN_VALUE_MAX)
        });
      }
    });

    // action：给后端完整绝对 URL（由后端按注册域比较）
    let actionUrl = "";
    let actionDomain = null;
    try {
      const parsed = new URL(
        form.getAttribute("action") || "",
        window.location.href
      );
      actionUrl = parsed.href;
      actionDomain = parsed.hostname;
    } catch (e) {
      // action 无效或为空，交由后端跳过该维度
    }

    results.push({
      index: idx,
      method: (form.method || "get").toLowerCase(),
      action: actionUrl,
      action_domain: actionDomain,
      field_count: inputs.length,
      fields: fields,
      hidden_fields: hiddenFields
    });
  });

  return {
    form_count: forms.length,
    forms: results,
    has_submit_hook: detectSubmitHook(),
    js_request_targets: collectJsRequestTargets()
  };
}

/**
 * 取字段关联的 label 文本（label[for] 优先，其次最近的祖先 label）
 */
function getFieldLabel(input) {
  try {
    if (input.id) {
      const explicit = document.querySelector(
        `label[for="${CSS.escape(input.id)}"]`
      );
      if (explicit) {
        return (explicit.textContent || "").trim().substring(0, LABEL_MAX);
      }
    }
    const wrapper = input.closest("label");
    if (wrapper) {
      return (wrapper.textContent || "").trim().substring(0, LABEL_MAX);
    }
  } catch (e) {
    // 忽略选择器异常
  }
  return "";
}

/**
 * 是否存在 submit 钩子
 *
 * 内容脚本运行在隔离世界，拿不到页面注册的监听器，
 * 因此采集两类可见证据：onsubmit 内联属性、内联脚本里的 submit 监听写法。
 * 这里只报告"有没有钩子"，是否计分由后端结合 js_request_targets 判定。
 */
function detectSubmitHook() {
  try {
    if (document.querySelector("form[onsubmit], [onclick*='submit']")) {
      return true;
    }
    for (const script of getInlineScripts()) {
      if (
        /addEventListener\s*\(\s*["']submit["']/.test(script) ||
        /\.onsubmit\s*=/.test(script) ||
        /on(?:Submit|submit)\s*[:=]\s*(?:function|\()/.test(script)
      ) {
        return true;
      }
    }
  } catch (e) {
    // 忽略错误
  }
  return false;
}

/**
 * 采集内联脚本中 fetch / XHR.open / sendBeacon 的绝对 URL 目标
 *
 * 只抽取 URL 字面量，不判断是否外部域（注册域比较在后端做）。
 */
function collectJsRequestTargets() {
  const targets = [];
  const seen = new Set();
  const patterns = [
    /fetch\s*\(\s*["'`]([^"'`]+)["'`]/g,
    /\.open\s*\(\s*["'`][A-Za-z]+["'`]\s*,\s*["'`]([^"'`]+)["'`]/g,
    /sendBeacon\s*\(\s*["'`]([^"'`]+)["'`]/g,
    /\$\.(?:post|get|ajax)\s*\(\s*["'`]([^"'`]+)["'`]/g,
    /axios\s*\.\s*(?:post|get)\s*\(\s*["'`]([^"'`]+)["'`]/g
  ];

  try {
    for (const script of getInlineScripts()) {
      for (const pattern of patterns) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(script)) !== null) {
          const raw = (match[1] || "").trim();
          // 只关心可能跨域的绝对地址；相对路径必然同源
          if (!/^(?:https?:)?\/\//i.test(raw)) continue;
          let absolute;
          try {
            absolute = new URL(raw, window.location.href).href;
          } catch (e) {
            continue;
          }
          if (!seen.has(absolute)) {
            seen.add(absolute);
            targets.push(absolute);
            if (targets.length >= MAX_JS_TARGETS) return targets;
          }
        }
      }
    }
  } catch (e) {
    // 忽略错误
  }
  return targets;
}

/**
 * 取页面内联脚本文本（截断，避免超大脚本拖慢采集）
 */
function getInlineScripts() {
  const scripts = [];
  document.querySelectorAll("script:not([src])").forEach((script) => {
    const content = script.textContent || "";
    if (content) scripts.push(content.substring(0, SCRIPT_SCAN_MAX));
  });
  return scripts;
}

/**
 * 获取关键元素文本（h1, button, a）
 */
function getKeyElements() {
  const elements = {};
  const h1 = document.querySelector("h1");
  if (h1) elements.h1 = h1.innerText.substring(0, 200);

  const buttons = document.querySelectorAll("button");
  elements.buttons = Array.from(buttons)
    .map((b) => b.innerText.substring(0, 50))
    .filter((t) => t.length > 0)
    .slice(0, 10);

  return elements;
}

/* ==========================================================================
 * M11 分级响应渲染
 *
 * 拦截层用全屏 overlay + 隐藏原页面滚动，而不是 document.write()：
 * document.write() 在 load 之后调用会清空整个文档，原始 DOM 无法恢复，
 * "继续访问"就只能整页重新加载（并再次触发阶段1 拦截）。
 * overlay 方案保留原始 DOM，移除 overlay 即可原地恢复。
 * ========================================================================== */

/**
 * 高风险：全屏拦截层
 */
function showBlockOverlay(url, result) {
  removeNode(WARN_BANNER_ID);
  if (document.getElementById(BLOCK_OVERLAY_ID)) return;
  if (!document.body) return;

  const evidence = pickList(result && result.evidence, 5);
  const advice = pickList(result && result.advice, 5, ADVICE_DEFAULT);
  const card = (result && result.knowledge_card) || null;
  const riskScore =
    result && result.risk_score != null
      ? Math.round(result.risk_score)
      : Math.round(((result && result.p_final) || 0) * 100);
  const confidence =
    result && result.confidence != null
      ? `${Math.round(result.confidence * 100)}%`
      : "--";

  const overlay = document.createElement("div");
  overlay.id = BLOCK_OVERLAY_ID;
  setStyle(overlay, {
    position: "fixed",
    inset: "0",
    zIndex: MAX_Z_INDEX,
    background: "#1b1010",
    color: "#f5f5f5",
    overflow: "auto",
    font: "14px/1.7 'Microsoft YaHei', system-ui, sans-serif",
    padding: "40px 20px"
  });

  const panel = document.createElement("div");
  setStyle(panel, {
    maxWidth: "680px",
    margin: "0 auto",
    background: "#241616",
    border: "1px solid #52302f",
    borderRadius: "12px",
    padding: "32px"
  });

  panel.appendChild(makeEl("div", "!", {
    width: "56px",
    height: "56px",
    lineHeight: "56px",
    textAlign: "center",
    borderRadius: "50%",
    background: "#c0392b",
    color: "#fff",
    fontSize: "32px",
    fontWeight: "700",
    margin: "0 auto 20px"
  }));

  panel.appendChild(makeEl(
    "h1",
    (result && result.conclusion) || "已拦截疑似钓鱼网站",
    { fontSize: "22px", textAlign: "center", margin: "0 0 12px", color: "#ff8a80" }
  ));

  panel.appendChild(makeEl("div", url, {
    textAlign: "center",
    wordBreak: "break-all",
    color: "#c9b6b6",
    fontSize: "13px",
    margin: "0 0 24px"
  }));

  const scoreBar = makeEl("div", "", {
    display: "flex",
    gap: "16px",
    margin: "0 0 24px"
  });
  scoreBar.appendChild(makeScoreBlock("风险评分", String(riskScore)));
  scoreBar.appendChild(makeScoreBlock("判定置信度", confidence));
  panel.appendChild(scoreBar);

  panel.appendChild(makeSection("判定依据", evidence.length ? evidence : ["未获取到详细依据"]));
  panel.appendChild(makeSection("防护建议", advice));

  // M13：学生模式下追加校园反诈内容，判定依据取本次响应的 student_mode
  if (result && result.student_mode) {
    panel.appendChild(makeSection("校园反诈提醒", CAMPUS_TIPS));
  }

  if (card && (card.title || card.body)) {
    const cardBox = makeEl("div", "", {
      background: "#2e1d1d",
      border: "1px solid #52302f",
      borderRadius: "8px",
      padding: "16px",
      margin: "0 0 24px"
    });
    cardBox.appendChild(makeEl("div", "反诈知识卡片", {
      fontSize: "13px",
      color: "#e0a800",
      margin: "0 0 8px"
    }));
    if (card.title) {
      cardBox.appendChild(makeEl("div", card.title, {
        fontWeight: "700",
        margin: "0 0 6px"
      }));
    }
    if (card.body) {
      cardBox.appendChild(makeEl("div", card.body, { color: "#cbbcbc" }));
    }
    panel.appendChild(cardBox);
  }

  const actions = makeEl("div", "", {
    display: "flex",
    flexWrap: "wrap",
    gap: "12px",
    justifyContent: "center"
  });

  const btnBack = makeButton("返回安全页面", "#2e7d32");
  btnBack.addEventListener("click", () => {
    if (history.length > 1) {
      history.back();
    } else {
      location.href = "about:blank";
    }
  });

  const btnContinue = makeButton(
    `我已了解风险，继续访问（${CONTINUE_COUNTDOWN}s）`,
    "#5d4037"
  );
  btnContinue.disabled = true;
  btnContinue.style.opacity = "0.5";
  btnContinue.style.cursor = "not-allowed";
  btnContinue.addEventListener("click", async () => {
    if (btnContinue.disabled) return;
    try {
      await chrome.runtime.sendMessage({ type: "session_allow", url });
    } catch (e) {
      // background 不可用时仍允许本地恢复
    }
    restorePage();
  });

  const btnReport = makeButton("这是误报？上报", "transparent");
  btnReport.style.border = "1px solid #6d4c4c";
  const hint = makeEl("div", "", {
    textAlign: "center",
    color: "#a8dba8",
    fontSize: "13px",
    minHeight: "20px",
    marginTop: "12px"
  });
  btnReport.addEventListener("click", async () => {
    try {
      const resp = await chrome.runtime.sendMessage({
        type: "report_false_positive",
        url,
        result,
        // M12：带上 detection_id，让后端能把这条误报挂到具体那次检测上。
        // 未开启匿名统计时它为 null，后端退化为按 url_hash 记录。
        detection_id: (result && result.detection_id) || null
      });
      hint.textContent = resp && resp.success ? "已提交，感谢反馈" : "提交失败，请稍后重试";
    } catch (e) {
      hint.textContent = `提交失败：${e.message}`;
    }
  });

  actions.appendChild(btnBack);
  actions.appendChild(btnContinue);
  actions.appendChild(btnReport);
  panel.appendChild(actions);
  panel.appendChild(hint);

  panel.appendChild(makeEl(
    "div",
    "本页由青盾本地检测引擎生成，页面内容未上传至任何第三方服务器",
    { textAlign: "center", color: "#8c7676", fontSize: "12px", marginTop: "20px" }
  ));

  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  // 冻结原页面滚动与交互（原 DOM 仍完整保留在 overlay 之下）
  document.documentElement.dataset.qingdunPrevOverflow =
    document.documentElement.style.overflow || "";
  document.documentElement.style.overflow = "hidden";

  startContinueCountdown(btnContinue);
}

/**
 * 移除拦截层，恢复原页面
 */
function restorePage() {
  removeNode(BLOCK_OVERLAY_ID);
  const prev = document.documentElement.dataset.qingdunPrevOverflow;
  document.documentElement.style.overflow = prev || "";
  delete document.documentElement.dataset.qingdunPrevOverflow;
}

/**
 * "继续访问"按钮 10s 倒计时
 */
function startContinueCountdown(btn) {
  let left = CONTINUE_COUNTDOWN;
  const timer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(timer);
      btn.disabled = false;
      btn.style.opacity = "1";
      btn.style.cursor = "pointer";
      btn.textContent = "我已了解风险，继续访问";
    } else {
      btn.textContent = `我已了解风险，继续访问（${left}s）`;
    }
  }, 1000);
}

/**
 * 中风险：顶部警告横幅
 */
function showWarnBanner(url, result) {
  // 已被拦截层覆盖时不再叠加横幅
  if (document.getElementById(BLOCK_OVERLAY_ID)) return;
  removeNode(WARN_BANNER_ID);
  if (!document.body) return;

  const reasons = pickList(result && result.evidence, 3);
  const advice = pickList(result && result.advice, 2, ADVICE_DEFAULT);

  const banner = document.createElement("div");
  banner.id = WARN_BANNER_ID;
  setStyle(banner, {
    position: "fixed",
    top: "0",
    left: "0",
    right: "0",
    zIndex: MAX_Z_INDEX,
    background: "#fff8e1",
    borderBottom: "2px solid #f0ad4e",
    color: "#5c4813",
    font: "13px/1.6 'Microsoft YaHei', system-ui, sans-serif",
    padding: "12px 16px",
    boxSizing: "border-box",
    boxShadow: "0 2px 8px rgba(0,0,0,0.15)"
  });

  const inner = makeEl("div", "", {
    maxWidth: "980px",
    width: "100%",
    margin: "0 auto",
    display: "flex",
    alignItems: "flex-start",
    gap: "12px"
  });

  inner.appendChild(makeEl("div", "⚠", {
    fontSize: "20px",
    lineHeight: "1.2",
    color: "#d9822b"
  }));

  const body = makeEl("div", "", { flex: "1 1 auto", minWidth: "0" });
  const score = result && result.risk_score != null
    ? Math.round(result.risk_score)
    : Math.round(((result && result.p_final) || 0) * 100);
  body.appendChild(makeEl(
    "div",
    `${(result && result.conclusion) || "该页面存在可疑特征"}（风险评分 ${score}）`,
    { fontWeight: "700", margin: "0 0 4px" }
  ));

  if (reasons.length) {
    body.appendChild(makeEl("div", `可疑原因：${reasons.join("；")}`, {
      margin: "0 0 4px"
    }));
  }
  if (advice.length) {
    body.appendChild(makeEl("div", `建议：${advice.join("；")}`, {
      color: "#7a6224"
    }));
  }

  inner.appendChild(body);

  const btnClose = makeButton("我知道了", "#f0ad4e");
  btnClose.style.color = "#4a3a0d";
  btnClose.style.padding = "6px 14px";
  btnClose.style.fontSize = "13px";
  // 宿主页面常带全局 button{width:100%} 等样式，注入元素必须显式复位
  btnClose.style.width = "auto";
  btnClose.style.flex = "0 0 auto";
  btnClose.style.whiteSpace = "nowrap";
  btnClose.style.boxSizing = "border-box";
  btnClose.style.lineHeight = "1.4";
  btnClose.style.height = "auto";
  btnClose.addEventListener("click", () => {
    removeNode(WARN_BANNER_ID);
    document.body.style.paddingTop =
      document.body.dataset.qingdunPrevPaddingTop || "";
    delete document.body.dataset.qingdunPrevPaddingTop;
  });
  inner.appendChild(btnClose);

  banner.appendChild(inner);
  document.body.appendChild(banner);

  // 下推页面内容，避免遮挡原页面顶部导航
  if (document.body.dataset.qingdunPrevPaddingTop === undefined) {
    document.body.dataset.qingdunPrevPaddingTop = document.body.style.paddingTop || "";
  }
  document.body.style.paddingTop = `${banner.offsetHeight}px`;
}

/* ---------------------------- DOM 小工具 ---------------------------- */

function removeNode(id) {
  const node = document.getElementById(id);
  if (node && node.parentNode) node.parentNode.removeChild(node);
}

function setStyle(el, styles) {
  Object.keys(styles).forEach((k) => {
    el.style[k] = styles[k];
  });
}

/** 用 textContent 赋值，天然免疫 XSS（不拼 innerHTML） */
function makeEl(tag, text, styles) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (styles) setStyle(el, styles);
  return el;
}

function makeButton(text, background) {
  const btn = makeEl("button", text, {
    background: background,
    color: "#fff",
    border: "none",
    borderRadius: "6px",
    padding: "10px 18px",
    fontSize: "14px",
    cursor: "pointer",
    fontFamily: "inherit"
  });
  btn.type = "button";
  return btn;
}

function makeScoreBlock(label, value) {
  const box = makeEl("div", "", {
    flex: "1",
    background: "#2e1d1d",
    borderRadius: "8px",
    padding: "12px",
    textAlign: "center"
  });
  box.appendChild(makeEl("div", label, { fontSize: "12px", color: "#a89292" }));
  box.appendChild(makeEl("div", value, {
    fontSize: "24px",
    fontWeight: "700",
    color: "#ff8a80"
  }));
  return box;
}

function makeSection(title, items) {
  const box = makeEl("div", "", { margin: "0 0 24px" });
  box.appendChild(makeEl("div", title, {
    fontSize: "13px",
    color: "#e0a800",
    margin: "0 0 8px"
  }));
  const ul = makeEl("ul", "", { margin: "0", paddingLeft: "20px" });
  items.forEach((item) => {
    ul.appendChild(makeEl("li", String(item), { margin: "0 0 4px" }));
  });
  box.appendChild(ul);
  return box;
}

/**
 * 归一化后端返回的列表字段
 * 后端 advice/evidence 均为字符串数组；兼容 {text: ...} 对象与字符串标量
 */
function pickList(value, limit, fallback) {
  let list = [];
  if (Array.isArray(value)) {
    list = value;
  } else if (typeof value === "string" && value) {
    list = [value];
  }
  const out = list
    .map((v) => (typeof v === "string" ? v : (v && v.text) || ""))
    .filter((v) => v)
    .slice(0, limit);
  if (!out.length && fallback) return fallback.slice(0, limit);
  return out;
}

