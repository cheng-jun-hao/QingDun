/**
 * 青盾 - 设置页逻辑
 */

const DEFAULTS = {
  student_mode: false,
  enable_llm: true,
  enable_screenshot: true,
  backend_url: "http://127.0.0.1:5000",
  // 默认关闭，与后端 Config.ANONYMOUS_STATS_DEFAULT 一致：
  // 匿名统计属于用户主动 opt-in，不默认替用户勾选。
  anonymous_stats: false,
  user_whitelist: [],
};

document.addEventListener("DOMContentLoaded", async () => {
  await loadSettings();
  bindEvents();
});

async function loadSettings() {
  const s = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const cfg = { ...DEFAULTS, ...s };

  document.getElementById("student-mode").checked = cfg.student_mode;
  document.getElementById("enable-llm").checked = cfg.enable_llm;
  document.getElementById("enable-screenshot").checked = cfg.enable_screenshot;
  document.getElementById("anonymous-stats").checked = cfg.anonymous_stats;
  document.getElementById("backend-url").value = cfg.backend_url;
  document.getElementById("user-whitelist").value = (cfg.user_whitelist || []).join("\n");
}

function bindEvents() {
  // 保存按钮
  document.getElementById("save").addEventListener("click", saveSettings);
  
  // 测试连接按钮
  document.getElementById("test-connection").addEventListener("click", testConnection);
  
  // 自动保存：当用户修改任何设置时自动保存（无需手动点按钮）
  const inputs = document.querySelectorAll(
    "input[type='checkbox'], input[type='text'], textarea"
  );
  inputs.forEach((input) => {
    input.addEventListener("change", autoSave);
    input.addEventListener("blur", autoSave);
  });
  
  document.getElementById("clear-data").addEventListener("click", clearData);
}

/**
 * 自动保存（修改后立即保存，无需点击按钮）
 */
async function autoSave() {
  const whitelist = document
    .getElementById("user-whitelist")
    .value.split("\n")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const settings = {
    student_mode: document.getElementById("student-mode").checked,
    enable_llm: document.getElementById("enable-llm").checked,
    enable_screenshot: document.getElementById("enable-screenshot").checked,
    anonymous_stats: document.getElementById("anonymous-stats").checked,
    backend_url:
      document.getElementById("backend-url").value.trim().replace(/\/+$/, "") ||
      DEFAULTS.backend_url,
    user_whitelist: whitelist,
  };

  await chrome.storage.local.set(settings);
  // 短暂显示保存提示（2秒后自动消失）
  showSaveHint("✓ 已自动保存");
}

async function saveSettings() {
  const whitelist = document
    .getElementById("user-whitelist")
    .value.split("\n")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const settings = {
    student_mode: document.getElementById("student-mode").checked,
    enable_llm: document.getElementById("enable-llm").checked,
    enable_screenshot: document.getElementById("enable-screenshot").checked,
    anonymous_stats: document.getElementById("anonymous-stats").checked,
    backend_url: document.getElementById("backend-url").value.trim().replace(/\/+$/, "") || DEFAULTS.backend_url,
    user_whitelist: whitelist,
  };

  await chrome.storage.local.set(settings);
  showSaveHint("设置已保存");
}

async function testConnection() {
  const url = document.getElementById("backend-url").value.trim().replace(/\/+$/, "");
  const status = document.getElementById("connection-status");
  status.className = "hint";
  status.textContent = "正在测试...";

  try {
    const resp = await fetch(`${url}/health`, { method: "GET" });
    const data = await resp.json();
    if (resp.ok && data.status === "ok") {
      status.className = "hint ok";
      status.textContent = `连接成功（版本 ${data.version || "未知"}）`;
    } else {
      status.className = "hint fail";
      status.textContent = `服务响应异常：HTTP ${resp.status}`;
    }
  } catch (e) {
    status.className = "hint fail";
    status.textContent = `连接失败：${e.message}，请确认后端服务已启动`;
  }
}

async function clearData() {
  const keys = await chrome.storage.local.get(null);
  const toRemove = Object.keys(keys).filter(
    (k) => k.startsWith("detection_") || k === "today_blocks" || k === "total_detections" || k === "stats_date"
  );
  await chrome.storage.local.remove(toRemove);
  showSaveHint(`已清除 ${toRemove.length} 条记录`);
}

function showSaveHint(text) {
  const hint = document.getElementById("save-hint");
  hint.textContent = text;
  setTimeout(() => (hint.textContent = ""), 2500);
}
