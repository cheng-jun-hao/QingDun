"""青盾 Python SDK 示例

运行前请确保后端服务已启动（官方服务当前未开放，可自建）：
    python sdk/python/example.py
    python sdk/python/example.py http://127.0.0.1:5000
"""

import sys

from qingdun import (
    QingDunAPIError,
    QingDunClient,
    QingDunConnectionError,
)

BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5000"


def main() -> None:
    client = QingDunClient(base_url=BASE_URL)

    print("服务地址：", BASE_URL)

    # 1. 健康检查
    try:
        print("健康检查：", client.health())
    except QingDunConnectionError:
        print("无法连接服务。官方服务器当前未开放，可自建后端后重试。")
        return

    # 2. 访问前检测（仅 URL 与域名信号）
    url = "https://example.com/login"
    print("\n正在检测：", url)
    result = client.detect(url, anonymous_stats=True)

    print("  决策      :", result.decision)
    print("  风险概率  :", round(result.p_final, 4))
    print("  风险分    :", result.risk_score)
    print("  置信度    :", round(result.confidence, 4))
    print("  是否调用LLM:", result.llm_used)
    print("  结论      :", result.conclusion)
    if result.evidence:
        print("  证据      :")
        for item in result.evidence:
            print("    -", item)
    if result.advice:
        print("  建议      :")
        for item in result.advice:
            print("    -", item)
    if result.service_degraded:
        print("  注意      : 服务端降级放行，本次结果不可信")
    if result.detection_id:
        print("  检测记录ID:", result.detection_id)

    # 3. 带页面特征的深度检测
    print("\n正在做深度检测（含页面特征）...")
    try:
        deep = client.detect_page(
            "https://example.com/account/verify",
            title="账户安全验证",
            meta_description="请完成身份验证以继续",
            body_text="请输入您的银行卡号、身份证号与短信验证码以完成验证",
            forms=[{"action": "/verify", "inputs": ["card_number", "id_card", "sms_code"]}],
        )
        print("  决策      :", deep.decision)
        print("  风险分    :", deep.risk_score)
        print("  结论      :", deep.conclusion)
    except QingDunAPIError as exc:
        print("  深度检测失败：", exc)

    # 4. 统计
    print("\n统计：")
    try:
        for key, value in client.stats().items():
            print("  %-24s %s" % (key, value))
    except QingDunAPIError as exc:
        print("  查询失败：", exc)


if __name__ == "__main__":
    main()
