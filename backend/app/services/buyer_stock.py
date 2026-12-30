import re

STOCK_COUNT = re.compile(
    r"(?:\*{1,2})?(?:(?:当前|现有|演示|模拟|可售|可用|可购|实际)*)库存(?:\*{1,2})?"
    r"[\t :：]*(?:仅剩|还剩|剩余|还|剩|为|有|约|大约|是)?[\t ]*\*{0,2}[0-9][0-9,，]*[\t ]*(?:件|个|只|套)?\*{0,2}"
    r"|(?:仅剩|还剩|可购)[\t ]*\*{0,2}[0-9][0-9,，]*[\t ]*(?:件|个|只|套)\*{0,2}"
    r"|[0-9][0-9,，]*[\t ]*[（(](?:模拟|演示|可售|可购|当前)?库存[）)]"
)


def status(quantity, as_of):
    if as_of is None:
        return "unknown"
    return "in_stock" if quantity > 0 else "out_of_stock"


def redact_counts(text):
    lines = STOCK_COUNT.sub("库存以结算核对为准", text).splitlines(keepends=True)
    stock_columns = []
    for index, line in enumerate(lines):
        trimmed = line.strip()
        if not trimmed.startswith("|"):
            stock_columns = []
            continue
        cells = trimmed.strip("|").split("|")
        columns = [column for column, cell in enumerate(cells)
                   if re.fullmatch(r"[\s*]*(?:(?:当前|模拟|演示|可售|可用)*)库存(?:量|数量)?[\s*]*", cell)]
        if columns:
            stock_columns = columns
        elif stock_columns and not all(re.fullmatch(r"[\s:\-]+", cell) for cell in cells):
            for column in stock_columns:
                if column < len(cells):
                    cells[column] = " 以结算核对为准 "
            lines[index] = "|" + "|".join(cells) + "|" + ("\n" if line.endswith("\n") else "")
    return "".join(lines)
