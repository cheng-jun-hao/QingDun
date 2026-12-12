"""青盾 QingDun Python SDK

零依赖（仅用标准库），支持 Python 3.7+。

用法::

    from qingdun import QingDunClient

    client = QingDunClient(base_url="http://127.0.0.1:5000")
    result = client.detect("https://example.com/login")

    if result.is_blocked:
        print(result.conclusion, result.risk_score)

服务状态：第一轮内测已结束，官方服务器当前已下线。接口契约保持稳定。
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

__all__ = [
    "QingDunClient",
    "DetectionResult",
    "QingDunError",
    "QingDunConnectionError",
    "QingDunAPIError",
]

__version__ = "1.0.0"

DEFAULT_TIMEOUT = 15.0
USER_AGENT = "QingDun-SDK-Python/1.0.0"


class QingDunError(Exception):
    """SDK 所有异常的基类。"""


class QingDunConnectionError(QingDunError):
    """网络层失败：无法连接、超时、DNS 解析失败等。"""


class QingDunAPIError(QingDunError):
    """服务端返回了非预期的错误响应。"""

    def __init__(self, message: str, status_code: Optional[int] = None,
                 payload: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.payload = payload or {}


@dataclass
class DetectionResult:
    """一次检测的结果。

    直接访问属性即可，也可以取 ``raw`` 拿到服务端原始 JSON。
    """

    url: str = ""
    decision: str = ""
    p_final: float = 0.0
    risk_score: int = 0
    confidence: float = 0.0
    veto: str = ""
    llm_used: bool = False
    student_mode: bool = False
    conclusion: str = ""
    evidence: List[str] = field(default_factory=list)
    advice: List[str] = field(default_factory=list)
    detection_id: Optional[str] = None
    notes: List[str] = field(default_factory=list)
    modules: Dict[str, Any] = field(default_factory=dict)
    service_degraded: bool = False
    raw: Dict[str, Any] = field(default_factory=dict, repr=False)

    @property
    def is_blocked(self) -> bool:
        return self.decision == "block"

    @property
    def is_warned(self) -> bool:
        return self.decision == "warn"

    @property
    def is_allowed(self) -> bool:
        return self.decision == "allow"

    @classmethod
    def from_dict(cls, data: Dict[str, Any], service_degraded: bool = False) -> "DetectionResult":
        return cls(
            url=data.get("url", ""),
            decision=data.get("decision", ""),
            p_final=float(data.get("p_final") or 0.0),
            risk_score=int(data.get("risk_score") or 0),
            confidence=float(data.get("confidence") or 0.0),
            veto=data.get("veto") or "",
            llm_used=bool(data.get("llm_used")),
            student_mode=bool(data.get("student_mode")),
            conclusion=data.get("conclusion") or "",
            evidence=list(data.get("evidence") or []),
            advice=list(data.get("advice") or []),
            detection_id=data.get("detection_id"),
            notes=list(data.get("notes") or []),
            modules=dict(data.get("modules") or {}),
            service_degraded=service_degraded,
            raw=data,
        )


class QingDunClient:
    """青盾检测服务客户端。

    :param base_url: 服务地址，例如 ``http://127.0.0.1:5000``
    :param timeout: 单次请求超时秒数
    """

    def __init__(self, base_url: str = "http://127.0.0.1:5000",
                 timeout: float = DEFAULT_TIMEOUT) -> None:
        if not base_url:
            raise ValueError("base_url 不能为空")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    # ---------- 底层请求 ----------

    def _request(self, method: str, path: str,
                 payload: Optional[Dict[str, Any]] = None) -> "tuple[int, Dict[str, Any]]":
        """返回 (HTTP 状态码, 响应字典)。"""
        url = self.base_url + path
        data = None
        headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return resp.status, self._parse(resp.read())
        except urllib.error.HTTPError as exc:
            # 检测接口在管线异常时返回 500，但响应体是完整的放行兜底对象，
            # 这种情况交给调用方按降级结果处理，不当作异常抛出。
            body = exc.read()
            if exc.code == 500 and path.endswith("/detect"):
                parsed = self._parse(body, quiet=True)
                if parsed.get("decision"):
                    return exc.code, parsed
            raise QingDunAPIError(
                "服务端返回 HTTP %d" % exc.code, status_code=exc.code,
                payload=self._parse(body, quiet=True),
            ) from exc
        except urllib.error.URLError as exc:
            raise QingDunConnectionError("无法连接 %s：%s" % (url, exc.reason)) from exc
        except OSError as exc:
            raise QingDunConnectionError("请求 %s 失败：%s" % (url, exc)) from exc

    @staticmethod
    def _parse(body: bytes, quiet: bool = False) -> Dict[str, Any]:
        text = body.decode("utf-8", errors="replace").strip()
        if not text:
            return {}
        try:
            parsed = json.loads(text)
        except ValueError:
            if quiet:
                return {}
            raise QingDunAPIError("响应不是合法 JSON：%s" % text[:200])
        if isinstance(parsed, dict):
            return parsed
        return {"data": parsed}

    # ---------- 业务接口 ----------

    def health(self) -> Dict[str, Any]:
        """健康检查，返回服务状态字典。"""
        return self._request("GET", "/health")[1]

    def detect(self, url: str, page_data: Optional[Dict[str, Any]] = None,
               student_mode: bool = False,
               anonymous_stats: Optional[bool] = None) -> DetectionResult:
        """检测单个 URL。

        :param url: 待检测的完整 URL
        :param page_data: 可选页面特征，不传表示只做访问前判定
        :param student_mode: 学生模式
        :param anonymous_stats: 是否落库本次记录并返回 detection_id
        """
        if not url:
            raise ValueError("url 不能为空")

        payload: Dict[str, Any] = {"url": url, "student_mode": bool(student_mode)}
        if page_data is not None:
            payload["page_data"] = page_data
        if anonymous_stats is not None:
            payload["anonymous_stats"] = bool(anonymous_stats)

        status, data = self._request("POST", "/api/v1/detect", payload)
        return DetectionResult.from_dict(data, service_degraded=(status == 500))

    def detect_page(self, url: str, title: Optional[str] = None,
                    meta_description: Optional[str] = None,
                    body_text: Optional[str] = None,
                    forms: Optional[List[Dict[str, Any]]] = None,
                    screenshot: Optional[str] = None,
                    student_mode: bool = False,
                    anonymous_stats: Optional[bool] = None) -> DetectionResult:
        """带页面特征的检测。参数会被组装进 ``page_data``。"""
        page_data: Dict[str, Any] = {}
        if title is not None:
            page_data["title"] = title
        if meta_description is not None:
            page_data["meta_description"] = meta_description
        if body_text is not None:
            page_data["body_text"] = body_text
        if forms is not None:
            page_data["forms"] = forms
        if screenshot is not None:
            page_data["screenshot"] = screenshot
        return self.detect(url, page_data=page_data or None,
                           student_mode=student_mode,
                           anonymous_stats=anonymous_stats)

    def report(self, url: str, report_type: str = "false_positive",
               detection_id: Optional[str] = None,
               result: Optional[Dict[str, Any]] = None,
               user_note: Optional[str] = None) -> Dict[str, Any]:
        """上报误报或漏报。

        :param report_type: ``false_positive`` 或 ``false_negative``
        """
        if report_type not in ("false_positive", "false_negative"):
            raise ValueError("report_type 只能是 false_positive 或 false_negative")

        payload: Dict[str, Any] = {"url": url, "type": report_type}
        if detection_id:
            payload["detection_id"] = detection_id
        if result is not None:
            payload["result"] = result
        if user_note:
            payload["user_note"] = user_note
        return self._request("POST", "/api/v1/report", payload)[1]

    def stats(self) -> Dict[str, Any]:
        """查询聚合统计。"""
        return self._request("GET", "/api/v1/stats")[1]

    # ---------- 便捷工具 ----------

    @staticmethod
    def hash_url(url: str) -> str:
        """计算 URL 的 SHA256，与服务端上报/落库口径一致。"""
        import hashlib

        return hashlib.sha256((url or "").encode("utf-8")).hexdigest()
