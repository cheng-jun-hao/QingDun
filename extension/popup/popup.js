/**
 * Popup 脚本
 */

// 当前标签页的检测快照，供上报按钮使用。
// 只在内存里持有，关闭 popup 即释放。
let currentUrl = "";
let currentResult = null;

document.addEventListener("DOMContentLoaded", async () => {
  await loadCurrentPageStatus();
  await loadStats();
  await loadSettings();
  bindEvents();
});

/**
 * 加载当前页面检测状态
 */
async function loadCurrentPageStatus() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) return;

  document.getElementById("page-url").textContent = tab.url;
  currentUrl = tab.url;

  // 从 storage 读取该标签页的检测结果
  // background.js 存入结构为 { url, result, timestamp }
  const key = `detection_${tab.id}`;
  const data = await chrome.storage.local.get(key);
  const record = data[key];
  const result = record && record.result;
  currentResult = result || null;

  const statusEl = document.getElementById("page-status");

  if (!result) {
    // 检查是否是系统页面（不需要检测）
    const SYSTEM_URL =
      /^(chrome|edge|about|devtools):|\b(edgeassets\.|ntp\.)(microsoft|msn)\.|^(edge|ntp)\./i;
    if (SYSTEM_URL.test(tab.url)) {
      statusEl.textContent = "系统页面";
      statusEl.className = "status status-unknown";
      return;
    }
    
    // 显示"未检测"状态，同时显示重新检测按钮
    statusEl.textContent = "未检测";
    statusEl.className = "status status-unknown";
    
    // 显示重新检测按钮
    const recheckBtn = document.getElementById("btn-recheck");
    if (recheckBtn) {
      recheckBtn.style.display = "block";
    }
    return;
  } else {
    // 隐藏重新检测按钮
    const recheckBtn = document.getElementById("btn-recheck");
    if (recheckBtn) {
      recheckBtn.style.display = "none";
    }
  }

  // 显示状态
  switch (result.decision) {
    case "block":
      statusEl.textContent = "高风险";
      statusEl.className = "status status-danger";
      break;
    case "warn":
      statusEl.textContent = "存在风险";
      statusEl.className = "status status-warn";
      break;
    case "allow":
      statusEl.textContent = "安全";
      statusEl.className = "status status-safe";
      break;
  }

  // 显示风险详情
  if (result.decision !== "allow" && result.evidence) {
    const detailsEl = document.getElementById("risk-details");
    detailsEl.classList.remove("hidden");

    // 与拦截页/横幅口径统一：后端已算好 risk_score，
    // 只在缺失时才用 p_final 折算，避免同一次检测三处显示不同分数。
    const score =
      typeof result.risk_score === "number"
        ? result.risk_score
        : Math.round((result.p_final || 0) * 100);
    document.getElementById("risk-score").textContent = `${score} / 100`;

    const evidenceEl = document.getElementById("risk-evidence");
    evidenceEl.innerHTML = "<ul>" +
      result.evidence.map(e => `<li>${escapeHtml(e)}</li>`).join("") +
      "</ul>";
  }

  // M12 数据闭环：有检测结果就给出上报入口。
  // 判安全时上报的是「漏报」，判风险时上报的是「误报」——
  // 两个方向的反馈对优化闭环价值不同（漏报补黑名单，误报调阈值），
  // 所以按钮文案与上报类型都跟着 decision 走。
  const reportBox = document.getElementById("report-box");
  reportBox.classList.remove("hidden");
  document.getElementById("btn-report").textContent =
    result.decision === "allow" ? "上报漏报（这是钓鱼网站）" : "上报误报（这是正常网站）";
}

/**
 * 加载统计数据
 */
async function loadStats() {
  const data = await chrome.storage.local.get(["today_blocks", "total_detections"]);
  document.getElementById("today-blocks").textContent = data.today_blocks || 0;
  document.getElementById("total-detections").textContent = data.total_detections || 0;
}

/**
 * 加载设置
 */
async function loadSettings() {
  const data = await chrome.storage.local.get("student_mode");
  document.getElementById("student-mode").checked = data.student_mode || false;
}

/**
 * 绑定事件
 */
function bindEvents() {
  // 学生模式开关
  document.getElementById("student-mode").addEventListener("change", async (e) => {
    await chrome.storage.local.set({ student_mode: e.target.checked });
  });

  // 设置页链接
  document.getElementById("options-link").addEventListener("click", (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  // 重新检测按钮
  document.getElementById("btn-recheck").addEventListener("click", async () => {
    const btn = document.getElementById("btn-recheck");
    const statusEl = document.getElementById("page-status");
    btn.disabled = true;
    btn.textContent = "检测中...";
    statusEl.textContent = "检测中";
    statusEl.className = "status status-unknown";
    
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return;
      
      // 发送消息给 background 触发重新检测
      const resp = await chrome.runtime.sendMessage({
        type: "manual_detect",
        url: tab.url,
        tabId: tab.id
      });
      
      if (resp && resp.success) {
        // 重新加载状态
        await loadCurrentPageStatus();
      }
    } catch (e) {
      statusEl.textContent = "检测失败";
      statusEl.className = "status status-danger";
    } finally {
      btn.disabled = false;
      btn.textContent = "🔄 重新检测";
    }
  });

  // 误报 / 漏报上报
  document.getElementById("btn-report").addEventListener("click", async () => {
    const btn = document.getElementById("btn-report");
    const hint = document.getElementById("report-hint");
    if (!currentResult) {
      hint.textContent = "当前页面还没有检测结果";
      return;
    }
    btn.disabled = true;
    hint.textContent = "正在提交...";
    try {
      const resp = await chrome.runtime.sendMessage({
        type:
          currentResult.decision === "allow"
            ? "report_false_negative"
            : "report_false_positive",
        url: currentUrl,
        result: currentResult,
        detection_id: currentResult.detection_id || null
      });
      if (resp && resp.success) {
        hint.textContent = "已提交，感谢反馈";
      } else {
        hint.textContent = "提交失败，请稍后重试";
        btn.disabled = false;
      }
    } catch (e) {
      hint.textContent = `提交失败：${e.message}`;
      btn.disabled = false;
    }
  });
}

/**
 * HTML 转义
 */
function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
