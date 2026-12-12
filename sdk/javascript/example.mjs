/**
 * 青盾 JavaScript SDK 示例
 *
 * 运行（需要 Node.js 18+）：
 *   node sdk/javascript/example.mjs
 *   node sdk/javascript/example.mjs http://127.0.0.1:5000
 */

import { QingDunClient, QingDunConnectionError, QingDunAPIError } from "./qingdun.js";

const baseUrl = process.argv[2] || "http://127.0.0.1:5000";
const client = new QingDunClient({ baseUrl, timeoutMs: 20000 });

console.log("服务地址：", baseUrl);

// 1. 健康检查
try {
  console.log("健康检查：", await client.health());
} catch (err) {
  if (err instanceof QingDunConnectionError) {
    console.log("无法连接服务。官方服务器当前未开放，可自建后端后重试。");
    process.exit(0);
  }
  throw err;
}

// 2. 访问前检测
const url = "https://example.com/login";
console.log("\n正在检测：", url);

try {
  const result = await client.detect(url, { anonymousStats: true });

  console.log("  决策       :", result.decision);
  console.log("  风险概率   :", result.pFinal.toFixed(4));
  console.log("  风险分     :", result.riskScore);
  console.log("  置信度     :", result.confidence.toFixed(4));
  console.log("  是否调用LLM:", result.llmUsed);
  console.log("  结论       :", result.conclusion);

  if (result.evidence.length) {
    console.log("  证据       :");
    result.evidence.forEach((item) => console.log("    -", item));
  }
  if (result.advice.length) {
    console.log("  建议       :");
    result.advice.forEach((item) => console.log("    -", item));
  }
  if (result.serviceDegraded) {
    console.log("  注意       : 服务端降级放行，本次结果不可信");
  }
  if (result.detectionId) {
    console.log("  检测记录ID :", result.detectionId);
  }

  // 3. 带页面特征的深度检测
  console.log("\n正在做深度检测（含页面特征）...");
  const deep = await client.detectPage("https://example.com/account/verify", {
    title: "账户安全验证",
    metaDescription: "请完成身份验证以继续",
    bodyText: "请输入您的银行卡号、身份证号与短信验证码以完成验证",
    forms: [{ action: "/verify", inputs: ["card_number", "id_card", "sms_code"] }],
  });
  console.log("  决策   :", deep.decision);
  console.log("  风险分 :", deep.riskScore);
  console.log("  结论   :", deep.conclusion);
} catch (err) {
  if (err instanceof QingDunAPIError) {
    console.log("  检测失败：HTTP", err.status);
  } else {
    throw err;
  }
}

// 4. 统计
console.log("\n统计：");
try {
  const stats = await client.stats();
  Object.entries(stats).forEach(([key, value]) => {
    console.log(`  ${key.padEnd(24)} ${value}`);
  });
} catch (err) {
  console.log("  查询失败：", err.message);
}
