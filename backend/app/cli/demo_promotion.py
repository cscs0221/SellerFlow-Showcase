"""Run an isolated campaign review with fixed sample findings and optional local Ollama."""

import argparse

from app.services.promotion_review import analyze
from app.services.shop_intelligence import section


def mixed_campaign():
    products = {
        "a": {"sku": "VK480", "title": "通勤保温杯"},
        "b": {"sku": "DG300", "title": "双层玻璃杯"},
        "c": {"sku": "SB750", "title": "翻盖运动水壶"},
        "d": {"sku": "ST700", "title": "冷饮吸管杯"},
    }
    periods = {pid: [{("EU", "demo"): (7, n)} for n in units]
               for pid, units in zip(products, [(20, 42), (18, 18), (18, 20), (14, 15)])}
    return {
        "products": products, "inventory": {"blocked": {"a"}, "missing": {"d"}},
        "sales": {"periods": periods, "closed": True, "days": 7},
        "logistics": [{"number": "DEMO-01", "product_ids": ["a", "c"]}],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenario", choices=["shortage", "delay", "ready", "mixed"], default="shortage")
    scenario = parser.parse_args().scenario
    shortage, delayed = scenario in ("shortage", "mixed"), scenario != "ready"
    findings = [
        section("sales", "经营分析", "近 7 天销量从 70 件增至 95 件。", []),
        section("inventory", "库存与补货", "通勤杯存在缺货风险。" if shortage else "库存可覆盖计划周期。",
                [], attention=shortage, urgency=2),
        section("logistics", "物流核对", "通勤杯货件超过预计到仓日。" if delayed else "未发现异常货件。",
                [], attention=delayed, urgency=3 if shortage else 2),
        section("marketing", "促销约束", "建议暂缓安排通勤杯参与促销。" if shortage else "未发现库存风险。",
                [], attention=shortage),
    ]
    if scenario == "mixed":
        findings[-1]["reason"] = "建议暂缓安排通勤保温杯和冷饮吸管杯参与促销。"
    print("模拟分析 · 本店现在适合促销吗？")
    for finding in findings[:3]:
        print(finding["reason"])
    result = analyze(findings, mixed_campaign() if scenario == "mixed" else None)
    summary, actions = result["summary"], result["recommendations"]
    print("\n" + summary)
    if scenario == "mixed":
        labels = {"hold": "暂缓促销", "check": "待核对", "candidate": "可进一步评估"}
        for row in result["promotion"]["rows"]:
            print(f'{row["sku"]} · {labels[row["status"]]} · {row["sales"]} · {row["inventory"]} · {row["logistics"]}')
            print(row["action"])
    for step in actions:
        source = "本地模型" if step["mode"] == "model" else "规则"
        print(f'{step["title"]}（{source}）  {step["detail"]}')


if __name__ == "__main__":
    main()
