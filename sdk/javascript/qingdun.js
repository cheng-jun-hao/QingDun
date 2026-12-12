/**
 * 青盾 QingDun JavaScript SDK
 *
 * 浏览器与 Node.js 18+ 通用，零依赖，使用标准 fetch。
 *
 * 用法：
 *   import { QingDunClient } from "./qingdun.js";
 *   const client = new QingDunClient({ baseUrl: "http://127.0.0.1:5000" });
 *   const result = await client.detect("https://example.com/login");
 *   if (result.isBlocked) console.warn(result.conclusion);
 *
 * 服务状态：第一轮内测已结束，官方服务器当前已下线。接口契约保持稳定。
 */

const DEFAULT_TIMEOUT_MS = 15000;
const USER_AGENT = "QingDun-SDK-JS/1.0.0";

export class QingDunError extends Error {
  constructor(message, { status = null, payload = null } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.payload = payload;
  }
}

/** 网络层失败：无法连接、超时、DNS 解析失败等 */
export class QingDunConnectionError extends QingDunError {}

/** 服务端返回了非预期的错误响应 */
export class QingDunAPIError extends QingDunError {}

/** 一次检测的结果 */
export class DetectionResult {
  constructor(data = {}, { serviceDegraded = false } = {}) {
    this.url = data.url || "";
    this.decision = data.decision || "";
    this.pFinal = Number(data.p_final || 0);
    this.riskScore = Number(data.risk_score || 0);
    this.confidence = Number(data.confidence || 0);
    this.veto = data.veto || "";
    this.llmUsed = Boolean(data.llm_used);
    this.studentMode = Boolean(data.student_mode);
    this.conclusion = data.conclusion || "";
    this.evidence = Array.isArray(data.evidence) ? data.evidence : [];
    this.advice = Array.isArray(data.advice) ? data.advice : [];
    this.detectionId = data.detection_id || null;
    this.notes = Array.isArray(data.notes) ? data.notes : [];
    this.modules = data.modules || {};
    /** 为 true 表示服务端降级放行（HTTP 500 兜底），结果不可信 */
    this.serviceDegraded = serviceDegraded;
    this.raw = data;
  }

  get isBlocked() {
    return this.decision === "block";
  }

  get isWarned() {
    return this.decision === "warn";
  }

  get isAllowed() {
    return this.decision === "allow";
  }
}

export class QingDunClient {
  /**
   * @param {object} options
   * @param {string} [options.baseUrl] 服务地址，默认本地自建地址
   * @param {number} [options.timeoutMs] 单次请求超时毫秒数
   * @param {Function} [options.fetchImpl] 自定义 fetch 实现
   */
  constructor({ baseUrl = "http://127.0.0.1:5000", timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl } = {}) {
    if (!baseUrl) throw new Error("baseUrl 不能为空");
    this.baseUrl = String(baseUrl).replace(/\/+$/, "");
    this.timeoutMs = timeoutMs;
    this._fetch = fetchImpl || globalThis.fetch?.bind(globalThis);
    if (!this._fetch) {
      throw new Error("当前环境没有 fetch，请传入 fetchImpl");
    }
  }

  async _request(method, path, payload) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), this.timeoutMs)
      : null;

    const headers = { Accept: "application/json", "User-Agent": USER_AGENT };
    const init = { method, headers, signal: controller?.signal };
    if (payload !== undefined) {
      headers["Content-Type"] = "application/json; charset=utf-8";
      init.body = JSON.stringify(payload);
    }

    let resp;
    try {
      resp = await this._fetch(this.baseUrl + path, init);
    } catch (err) {
      const aborted = err && (err.name === "AbortError" || err.code === "ABORT_ERR");
      throw new QingDunConnectionError(
        aborted ? `请求超时（${this.timeoutMs}ms）：${path}` : `无法连接 ${this.baseUrl}：${err?.message || err}`,
      );
    } finally {
      if (timer) clearTimeout(timer);
    }

    const text = await resp.text();
    let data = {};
    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new QingDunAPIError(`响应不是合法 JSON：${text.slice(0, 200)}`, {
          status: resp.status,
        });
      }
    }

    // 检测接口在管线异常时返回 500，但响应体是完整的放行兜底对象，
    // 交给调用方按降级结果处理，不当作异常抛出。
    if (resp.status === 500 && path.endsWith("/detect") && data.decision) {
      return { status: resp.status, data };
    }
    if (!resp.ok) {
      throw new QingDunAPIError(`服务端返回 HTTP ${resp.status}`, {
        status: resp.status,
        payload: data,
      });
    }
    return { status: resp.status, data };
  }

  /** 健康检查 */
  async health() {
    const { data } = await this._request("GET", "/health");
    return data;
  }

  /**
   * 检测单个 URL
   * @param {string} url 待检测的完整 URL
   * @param {object} [options]
   * @param {object} [options.pageData] 页面特征，不传表示只做访问前判定
   * @param {boolean} [options.studentMode] 学生模式
   * @param {boolean} [options.anonymousStats] 是否落库本次记录并返回 detectionId
   */
  async detect(url, { pageData, studentMode = false, anonymousStats } = {}) {
    if (!url) throw new Error("url 不能为空");

    const payload = { url, student_mode: Boolean(studentMode) };
    if (pageData !== undefined) payload.page_data = pageData;
    if (anonymousStats !== undefined) payload.anonymous_stats = Boolean(anonymousStats);

    const { status, data } = await this._request("POST", "/api/v1/detect", payload);
    return new DetectionResult(data, { serviceDegraded: status === 500 });
  }

  /**
   * 带页面特征的检测
   * @param {string} url
   * @param {object} [page] { title, metaDescription, bodyText, forms, screenshot }
   */
  async detectPage(url, page = {}) {
    const pageData = {};
    if (page.title !== undefined) pageData.title = page.title;
    if (page.metaDescription !== undefined) pageData.meta_description = page.metaDescription;
    if (page.bodyText !== undefined) pageData.body_text = page.bodyText;
    if (page.forms !== undefined) pageData.forms = page.forms;
    if (page.screenshot !== undefined) pageData.screenshot = page.screenshot;

    return this.detect(url, {
      pageData: Object.keys(pageData).length ? pageData : undefined,
      studentMode: page.studentMode,
      anonymousStats: page.anonymousStats,
    });
  }

  /**
   * 上报误报或漏报
   * @param {string} url
   * @param {object} [options]
   * @param {"false_positive"|"false_negative"} [options.type]
   */
  async report(url, { type = "false_positive", detectionId, result, userNote } = {}) {
    if (!["false_positive", "false_negative"].includes(type)) {
      throw new Error("type 只能是 false_positive 或 false_negative");
    }
    const payload = { url, type };
    if (detectionId) payload.detection_id = detectionId;
    if (result !== undefined) payload.result = result;
    if (userNote) payload.user_note = userNote;

    const { data } = await this._request("POST", "/api/v1/report", payload);
    return data;
  }

  /** 查询聚合统计 */
  async stats() {
    const { data } = await this._request("GET", "/api/v1/stats");
    return data;
  }
}

/** 计算 URL 的 SHA256，与服务端上报/落库口径一致（仅 Node 18+ 可用） */
export async function hashUrl(url) {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(url || "", "utf8").digest("hex");
}

export default QingDunClient;
