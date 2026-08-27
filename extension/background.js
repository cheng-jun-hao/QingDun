/**
 * Service Worker - 后台脚本
 *
 * 职责：
 * 1. 阶段1：监听导航事件，做访问前检测（URL 预处理 + 黑白名单 + URL 模型 + 不可伪造信号）
 * 2. 阶段2：接收 content.js 的页面采集数据，做访问中深度检测（关键词 + 表单 + LLM）
 * 3. M11 分级响应：高风险拦截页、中风险警告横幅、低风险静默记录
 */

const DEFAULT_BACKEND_URL = "http://127.0.0.1:5000";

// 配置引导页面 URL（部署到 GitHub Pages 后更新此处）
// 使用前请将仓库部署到 GitHub Pages，并替换为实际地址
const SETUP_GUIDE_URL = "https://cheng-jun-hao.github.io/QingDun/setup.html";

const STAGE_PRE = "pre";      // 访问前
const STAGE_DEEP = "deep";    // 访问中

// 扩展安装后跳转至配置引导页
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({
      url: SETUP_GUIDE_URL,
      active: true
    });
  }
});

/** 会话级临时放行集合（用户在拦截页选择继续访问），Service Worker 重启后自动清空 */
const sessionAllowList = new Set();

/**
 * 已计入拦截统计的 tab|url，避免同一页面两阶段重复计数
 * 注意：使用 Chrome.storage 持久化，避免 Service Worker 重启后丢失
 */
const countedBlocks = new Set();

/** 阶段1 得出 warn 但 content.js 尚未就绪时的待推送提示：tabId -> {url, result} */
const pendingNotices = new Map();

/**
 * 读取后端地址（用户可在设置页修改）
 */
async function getBackendUrl() {
  const data = await chrome.storage.local.get("backend_url");
  return (data.backend_url || DEFAULT_BACKEND_URL).replace(/\/+$/, "");
}

/**
 * 判定是否为浏览器内部/基础设施页，是则整体豁免检测。
 *
 * 覆盖(不区分大小写)：
 * - scheme 白名单：chrome:// / edge:// / about: / devtools:// / data:
 * - ntp.* 与 edge.* 基础设施主机：Edge 新标签页实际是外部 https 页
 *   (如 ntp.msn.cn / edgeassets.microsoft.com)，必须按 host 单独豁免
 */
const SYSTEM_URL =
  /^(chrome|edge|about|devtools):|\b(edgeassets\.|ntp\.)(microsoft|msn)\.|^(edge|ntp)\./i;

function isSystemUrl(url) {
  return SYSTEM_URL.test(url);
}

/**
 * 访问前检测：webNavigation.onBeforeNavigate
 * 在导航开始前触发，此时只有 URL 可用
 */
chrome.webNavigation.onBeforeNavigate.addListener(
  async (details) => {
    // 仅处理主框架导航
    if (details.frameId !== 0) return;

    const url = details.url;
    // 浏览器内部/基础设施页一律豁免：不做访问前检测。
    // 除 chrome:// 外，Edge 系 edge://、新标签页 ntp.msn.*/edge.* 也跳过，
    // 否则每开一次新标签页都会被 url 特征(超长 query/索取型 token)误拦。
    if (!url || isSystemUrl(url)) {
      return;
    }

    if (sessionAllowList.has(url)) {
      console.log("[青盾] 会话内已放行:", url);
      return;
    }

    // 新导航开始，清理上一次页面的残留状态
    pendingNotices.delete(details.tabId);

    console.log("[青盾] 访问前检测:", url);

    const result = await callDetectApi(url, null);
    await handleDetectionResult(details.tabId, url, result, STAGE_PRE);
  },
  { url: [{ schemes: ["http", "https"] }] }
);

/**
 * 调用后端检测 API
 *
 * 注意：后端在检测管线崩溃时返回 HTTP 500 + 兜底响应（body 里有完整 JSON），
 * 所以即使 response.ok 为 false，也要尝试读取 body 里的响应。
 * 只有在完全无法解析响应时才抛出异常。
 */
async function callDetectApi(url, pageData) {
  const backendUrl = await getBackendUrl();
  const response = await fetch(`${backendUrl}/api/v1/detect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: url,
      page_data: pageData,
      student_mode: await getStudentMode(),
      // M12：默认关。开启后后端才会落检测记录并回传 detection_id，
      // 上报误报/漏报时才能精确关联到那一次检测。
      anonymous_stats: await getAnonymousStats()
    })
  });

  // 即使 HTTP 状态码不是 200，也尝试读取 body
  // 因为后端在异常时会返回 500 + 兜底响应（body 里有完整 JSON）
  const data = await response.json().catch(() => null);
  
  if (!data) {
    // 完全无法解析响应，才抛出异常
    throw new Error(`API 返回 ${response.status}，无法解析响应`);
  }

  // 如果后端返回的是兜底响应（检测服务暂时不可用），记录日志
  if (!response.ok && data.decision) {
    console.warn(`[青盾] API 返回 ${response.status}，使用兜底响应:`, data.conclusion || data.decision);
  }

  return data;
}

/**
 * M11 分级响应：处理检测结果
 *
 * - 高风险 block：阶段1 直接跳转拦截页；阶段2 由 content.js 就地覆盖（保留原页面）
 * - 中风险 warn：注入顶部警告横幅；content.js 未就绪时挂起，待其主动拉取
 * - 低风险 allow：静默记录
 */
async function handleDetectionResult(tabId, url, result, stage) {
  if (!result) return;

  // 结果落盘，供 popup 与拦截页读取
  await chrome.storage.local.set({
    [`detection_${tabId}`]: { url, result, stage, timestamp: Date.now() }
  });
  await bumpStats(tabId, url, result.decision, stage);

  switch (result.decision) {
    case "block":
      console.log("[青盾] 拦截:", url, result.p_final);
      pendingNotices.delete(tabId);
      if (stage === STAGE_DEEP) {
        // 页面已加载：就地覆盖，保留原始 DOM 供"继续访问"恢复
        const ok = await sendToTab(tabId, {
          type: "show_block",
          url,
          tabId,
          result
        });
        if (ok) break;
        // content.js 不可用（如被 CSP 阻断），回退为整页跳转
      }
      chrome.tabs.update(tabId, {
        url: chrome.runtime.getURL(
          `block-page/block.html?url=${encodeURIComponent(url)}&tabId=${tabId}`
        )
      });
      break;

    case "warn": {
      console.log("[青盾] 警告:", url, result.p_final);
      const ok = await sendToTab(tabId, {
        type: "show_warn",
        url,
        tabId,
        result
      });
      if (!ok) {
        // 阶段1 时页面尚未创建内容脚本，挂起等 content.js 启动后拉取
        pendingNotices.set(tabId, { url, result });
      }
      break;
    }

    case "allow":
      console.log("[青盾] 放行:", url);
      pendingNotices.delete(tabId);
      break;
  }
}

/**
 * 向指定标签页的 content.js 发送消息
 * @returns {Promise<boolean>} 是否送达
 */
async function sendToTab(tabId, message) {
  if (tabId == null || tabId < 0) return false;
  try {
    const resp = await chrome.tabs.sendMessage(tabId, message);
    return !!(resp && resp.success);
  } catch (e) {
    // 内容脚本未注入 / 页面未就绪
    return false;
  }
}

/**
 * 更新本地统计（今日拦截数 / 累计检测数）
 *
 * 修复：使用串行队列避免竞态条件导致的计数丢失
 * 同一次导航会经历阶段1、阶段2 两次检测：
 * - 累计检测数只在阶段1 计一次
 * - 拦截数按 tab|url 去重，避免两阶段都判 block 时重复累加
 */

// 统计更新队列：串行执行，避免竞态
const statsQueue = [];
let statsProcessing = false;

async function bumpStats(tabId, url, decision, stage) {
  // 将操作加入队列
  statsQueue.push({ tabId, url, decision, stage });
  
  if (statsProcessing) return;
  statsProcessing = true;
  
  try {
    while (statsQueue.length > 0) {
      const { tabId, url, decision, stage } = statsQueue.shift();
      
      const today = new Date().toISOString().slice(0, 10);
      const s = await chrome.storage.local.get(["stats_date", "today_blocks", "total_detections", "counted_blocks"]);
      
      const isNewDay = s.stats_date !== today;
      const baseBlocks = isNewDay ? 0 : s.today_blocks || 0;
      const baseTotal = s.total_detections || 0;
      
      // 从 storage 读取已计数的 blocks（持久化）
      const countedBlocksSet = new Set(s.counted_blocks || []);
      
      let addBlock = 0;
      if (decision === "block") {
        const key = `${tabId}|${url}`;
        if (!countedBlocksSet.has(key)) {
          countedBlocksSet.add(key);
          addBlock = 1;
        }
      }
      
      // 持久化 countedBlocks（最多保留500条）
      const countedBlocksArray = Array.from(countedBlocksSet).slice(-500);
      
      await chrome.storage.local.set({
        stats_date: today,
        today_blocks: baseBlocks + addBlock,
        total_detections: baseTotal + (stage === STAGE_PRE ? 1 : 0),
        counted_blocks: countedBlocksArray
      });
    }
  } finally {
    statsProcessing = false;
  }
}

/**
 * 获取学生模式设置
 */
async function getStudentMode() {
  const data = await chrome.storage.local.get("student_mode");
  return data.student_mode || false;
}

/**
 * 获取匿名统计设置
 *
 * 默认 false，与后端 Config.ANONYMOUS_STATS_DEFAULT 一致：
 * 用户没有明确同意之前，一条检测记录都不落库。
 */
async function getAnonymousStats() {
  const data = await chrome.storage.local.get("anonymous_stats");
  return data.anonymous_stats === true;
}

/**
 * 标签页关闭时清理会话状态
 */
chrome.tabs.onRemoved.addListener((tabId) => {
  pendingNotices.delete(tabId);
  chrome.storage.local.remove(`detection_${tabId}`);
});

/**
 * 监听来自 content.js / 拦截页 / popup 的消息
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // 手动检测请求（来自 popup 的重新检测按钮）
  if (message.type === "manual_detect") {
    const url = message.url;
    const tabId = message.tabId;
    
    if (!url || !tabId) {
      sendResponse({ success: false, error: "参数不完整" });
      return false;
    }
    
    if (isSystemUrl(url)) {
      sendResponse({ success: false, error: "系统页面无需检测" });
      return false;
    }
    
    // 执行访问前检测
    callDetectApi(url, null)
      .then(result => handleDetectionResult(tabId, url, result, STAGE_PRE))
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true; // 保持消息通道开放（异步响应）
  }

  if (message.type === "page_data") {
    // content.js 发来页面采集数据，调用阶段2 深度检测
    handlePageData(sender.tab.id, sender.tab.url, message.data)
      .then(result => sendResponse({ success: true, result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true; // 保持消息通道开放（异步响应）
  }

  if (message.type === "get_pending_notice") {
    // content.js 就绪后拉取阶段1 挂起的警告
    const tabId = sender.tab ? sender.tab.id : null;
    const notice = tabId != null ? pendingNotices.get(tabId) : null;
    if (notice) pendingNotices.delete(tabId);
    sendResponse({ success: true, notice: notice || null, tabId });
    return false;
  }

  if (message.type === "capture_screenshot") {
    // content.js 请求截图。
    // 用 JPEG 而非 PNG：LLM 侧 image_tokens 只与像素数有关、与格式无关，
    // 但 1920x1080 的 PNG base64 约 857KB、JPEG(80) 仅约 235KB，
    // 省掉 70%+ 上传体积，判别质量实测无差异。
    chrome.tabs.captureVisibleTab(
      sender.tab.windowId,
      { format: "jpeg", quality: 80 },
      (dataUrl) => {
        if (chrome.runtime.lastError) {
          sendResponse({ success: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse({ success: true, dataUrl: dataUrl });
        }
      }
    );
    return true;
  }

  if (message.type === "session_allow") {
    // 用户在拦截页确认继续访问，本次会话内不再拦截该 URL
    sessionAllowList.add(message.url);
    sendResponse({ success: true });
    return false;
  }

  if (message.type === "report_false_positive" || message.type === "report_false_negative") {
    const reportType =
      message.type === "report_false_negative" ? "false_negative" : "false_positive";
    submitReport({
      url: message.url,
      reportType: reportType,
      result: message.result,
      detectionId: message.detection_id,
      userNote: message.user_note
    })
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

/**
 * 误报 / 漏报上报（M12 数据闭环）
 *
 * detection_id 从检测结果里取——只有开启匿名统计时后端才会返回它。
 * 没有也照样上报：后端此时只能拿到 url_hash + 结果快照，
 * 仍够支撑"误报调阈值、漏报补黑名单"的优化闭环。
 */
async function submitReport({ url, reportType, result, detectionId, userNote }) {
  const backendUrl = await getBackendUrl();
  const body = {
    url: url,
    type: reportType,
    result: result || null
  };
  const id = detectionId || (result && result.detection_id);
  if (id) body.detection_id = id;
  if (userNote) body.user_note = String(userNote).slice(0, 500);

  const response = await fetch(`${backendUrl}/api/v1/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    throw new Error(`API 返回 ${response.status}`);
  }
  return await response.json();
}

/**
 * 处理页面采集数据（阶段2 访问中检测）
 */
async function handlePageData(tabId, url, pageData) {
  // 兜底防护：即使 content.js 因版本旧/未重载而在系统页上报了采集数据，
  // 这里也整体豁免，绝不触发访问中深度检测或拦截。
  if (!url || isSystemUrl(url)) {
    console.log("[青盾] 系统页面，跳过访问中检测:", url);
    return null;
  }

  console.log("[青盾] 访问中检测:", url);
  const result = await callDetectApi(url, pageData);
  await handleDetectionResult(tabId, url, result, STAGE_DEEP);
  return result;
}
