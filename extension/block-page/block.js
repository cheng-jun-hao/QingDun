/**
 * 青盾 - 拦截页逻辑
 *
 * 通过 URL 参数接收被拦截的地址与检测结果标识：
 *   block.html?url=<encodeURIComponent 原始URL>&tabId=<标签页ID>
 * 检测详情由 background.js 写入 chrome.storage.local 的 detection_<tabId>
 *
 * 说明：阶段2（页面已加载）时由 content.js 就地覆盖拦截层，保留原始 DOM；
 * 本页面只在阶段1（访问前拦截，页面从未加载）或 content.js 不可用时使用。
 */

const CONTINUE_COUNTDOWN = 10;

const ADVICE_DEFAULT = [
  "不要在此页面输入账号、密码、身份证号、银行卡号等任何信息",
  "如需访问该服务，请通过官方 App 或手动输入官网地址进入",
  "若已填写过信息，请立即修改相关账号密码并联系官方客服",
];

/**
 * M13 学生模式：校园高发骗局提醒
 * 仅在学生模式开启时展示，针对学生群体真实遭遇的几类套路。
 */
const CAMPUS_TIPS = [
  "学校/教务系统绝不会用短信或群消息发链接让你「重新验证学籍」",
  "奖学金、助学金、学费退费一律通过学校官方渠道办理，不会让你先转账或交手续费",
  "「刷单返利」「游戏代练」「兼职打字」几乎全是骗局，要求先垫付的一定是诈骗",
  "陌生人要求共享屏幕、装远程软件、报验证码的，立刻挂断并告知老师或家长",
  "已经转账或填过密码：立刻拨打 110，并联系银行冻结账户，别怕被批评",
];

document.addEventListener("DOMContentLoaded", async () => {
  const params = new URLSearchParams(location.search);
  const blockedUrl = params.get("url") || "";
  const tabId = params.get("tabId");

  document.getElementById("blocked-url").textContent = blockedUrl;

  const result = await loadResult(tabId);
  render(result);
  bindEvents(blockedUrl, result);
  startCountdown();
});

async function loadResult(tabId) {
  if (!tabId) return null;
  const key = `detection_${tabId}`;
  const data = await chrome.storage.local.get(key);
  return data[key]?.result || null;
}

function render(result) {
  const evidenceList = document.getElementById("evidence-list");
  const adviceList = document.getElementById("advice-list");

  if (result) {
    if (result.conclusion) {
      document.getElementById("conclusion").textContent = result.conclusion;
    }
    // risk_score 为后端归一后的 0-100 整数分；缺失时退回 p_final
    const riskScore =
      result.risk_score != null
        ? Math.round(result.risk_score)
        : Math.round((result.p_final || 0) * 100);
    document.getElementById("risk-score").textContent = riskScore;
    document.getElementById("confidence").textContent =
      result.confidence != null ? `${Math.round(result.confidence * 100)}%` : "--";

    const evidence = pickList(result.evidence, 5);
    evidenceList.innerHTML = evidence.length
      ? evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join("")
      : "<li>未获取到详细依据</li>";
  } else {
    evidenceList.innerHTML = "<li>未获取到检测详情，该页面已被安全策略拦截</li>";
  }

  const advice = pickList(result && result.advice, 5, ADVICE_DEFAULT);
  adviceList.innerHTML = advice.map((a) => `<li>${escapeHtml(a)}</li>`).join("");

  if (result && result.knowledge_card && (result.knowledge_card.title || result.knowledge_card.body)) {
    document.getElementById("knowledge-card").classList.remove("hidden");
    document.getElementById("knowledge-title").textContent = result.knowledge_card.title || "";
    document.getElementById("knowledge-body").textContent = result.knowledge_card.body || "";
  }

  // M13：学生模式下追加校园反诈内容。以响应里的 student_mode 为准，
  // 不再单独读 storage——避免展示的内容与本次检测实际使用的模式不一致。
  if (result && result.student_mode) {
    document.getElementById("campus-tips").classList.remove("hidden");
    document.getElementById("campus-list").innerHTML = CAMPUS_TIPS.map(
      (t) => `<li>${escapeHtml(t)}</li>`
    ).join("");
  }
}

/**
 * 归一化后端返回的列表字段
 * 后端 evidence/advice 均为字符串数组；兼容 {text: ...} 对象与字符串标量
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

function bindEvents(blockedUrl, result) {
  document.getElementById("btn-back").addEventListener("click", () => {
    if (history.length > 1) {
      history.back();
    } else {
      location.href = "about:blank";
    }
  });

  document.getElementById("btn-continue").addEventListener("click", async () => {
    // 加入会话级临时放行，避免再次拦截
    await chrome.runtime.sendMessage({ type: "session_allow", url: blockedUrl });
    location.href = blockedUrl;
  });

  const noteBox = document.getElementById("report-note-box");
  const hint = document.getElementById("report-hint");

  // 上报分两步：先展开补充说明框，再确认提交。
  // 一次点击就发出去的话，用户没有机会说明"为什么这是误报"，
  // 而这条说明正是后端调阈值时最有价值的信息。
  document.getElementById("btn-report").addEventListener("click", () => {
    noteBox.classList.remove("hidden");
    hint.textContent = "";
    document.getElementById("report-note").focus();
  });

  document.getElementById("btn-report-submit").addEventListener("click", async () => {
    const btn = document.getElementById("btn-report-submit");
    btn.disabled = true;
    hint.textContent = "正在提交...";
    try {
      const resp = await chrome.runtime.sendMessage({
        type: "report_false_positive",
        url: blockedUrl,
        result: result,
        detection_id: (result && result.detection_id) || null,
        user_note: document.getElementById("report-note").value.trim(),
      });
      if (resp && resp.success) {
        hint.textContent = "已提交，感谢反馈";
        noteBox.classList.add("hidden");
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

function startCountdown() {
  const btn = document.getElementById("btn-continue");
  let left = CONTINUE_COUNTDOWN;

  const timer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(timer);
      btn.disabled = false;
      btn.textContent = "我已了解风险，继续访问";
    } else {
      btn.textContent = `我已了解风险，继续访问（${left}s）`;
    }
  }, 1000);
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
