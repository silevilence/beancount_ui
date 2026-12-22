"""Run BQL against an immutable snapshot in a bounded, read-only worker."""

import json
import pickle
import subprocess
import sys

from beancount.core import data
from pydantic import BaseModel, ConfigDict, Field

from .ledger import Ledger, LedgerError
from .record_template import current_day
from .statistics import report_snapshot
from .writer import Writer

QUERY_REFERENCE = {
    "rules": (
        "beanquery 0.2 只读 SELECT、BALANCES、JOURNAL。默认逐条分录，"
        "字段 date, year, month, payee, narration, account, number, currency, position。"
        "收支按交易日期，按原币种分组不折算。Expenses: 正负净额含退款，"
        "Income: 取相反数。转账还款不计，手续费计入，待付款订单计费用入账日，"
        "结算不重复。比较区间用 date >= 起日 AND date < 次日，日期不加引号。"
        "BQL 无交易的月份无返回行。最多 1000 行，10 秒超时。"
    ),
    "monthly_expenses": (
        "SELECT year, month, currency, sum(number) AS total "
        "WHERE account ~ '^Expenses:' GROUP BY year, month, currency ORDER BY year, month"
    ),
    "income": (
        "SELECT account, currency, -sum(number) AS total WHERE account ~ '^Income:' "
        "AND date >= 2026-01-01 AND date < 2027-01-01 GROUP BY account, currency"
    ),
}


class QueryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=20000)


def execute_query(entries, options, query, limit=1000, report=False):
    import beanquery
    from beanquery.parser import ast

    connection = beanquery.connect("beancount:", entries=entries, errors=[], options=options)
    statement = connection.parse(query)
    if not isinstance(statement, (ast.Select, ast.Balances, ast.Journal)):
        raise ValueError("只支持 SELECT、BALANCES 和 JOURNAL 只读查询")
    if any(isinstance(node, (ast.CreateTable, ast.Insert)) for node in statement.walk()):
        raise ValueError("查询不能创建表或写入数据")
    if report and (
        not isinstance(statement, ast.Select)
        or statement.limit is not None
        or statement.distinct
        or statement.group_by
        or statement.pivot_by
        or statement.from_clause
        or statement.order_by
        or any(isinstance(node, ast.Select) and node is not statement for node in statement.walk())
    ):
        raise ValueError("报告查询仅支持授权分录列和 WHERE 条件")
    cursor = connection.execute(statement)
    rows = cursor.fetchmany(limit + 1)
    return {
        "columns": [column.name for column in cursor.description],
        "rows": [[None if cell is None else str(cell) for cell in row] for row in rows[:limit]],
        "truncated": len(rows) > limit,
        "limit": limit,
    }


def query_snapshot(ledger: Ledger):
    with Writer(ledger).guard():
        snapshot, status = report_snapshot(ledger)
    if not status["available"]:
        raise LedgerError("账本校验失败，尚无有效查询数据")
    return snapshot, status


def query_context(ledger: Ledger):
    snapshot, status = query_snapshot(ledger)
    dates = []
    accounts = set()
    currencies = set(snapshot.operating_currencies)
    for entry in snapshot.entries:
        if isinstance(entry, data.Open):
            accounts.add(entry.account)
        elif isinstance(entry, data.Transaction):
            dates.append(entry.date.isoformat())
            for posting in entry.postings:
                currencies.add(posting.units.currency)
                accounts.add(posting.account)
    return {
        **status,
        "today": str(current_day()),
        "start": min(dates, default=None),
        "end": max(dates, default=None),
        "accounts": sorted(accounts),
        "currencies": sorted(currencies),
    }


def advanced_query(ledger: Ledger, request: QueryInput):
    snapshot, status = query_snapshot(ledger)
    return {**status, **run_isolated(snapshot.entries, snapshot.options, request.query)}


def run_isolated(entries, options, query, *, report=False):
    """Run against the supplied view only, with the same limits for every caller."""
    try:
        process = subprocess.run(
            [sys.executable, "-m", "beancount_ui.advanced_query"],
            input=pickle.dumps((entries, options, query, 1000, report)),
            capture_output=True,
            timeout=10,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as exc:
        raise ValueError("查询超过 10 秒，请增加日期条件或简化查询") from exc
    if process.returncode:
        raise LedgerError("高级查询进程失败，请简化查询后重试")
    result = json.loads(process.stdout)
    if "error" in result:
        raise ValueError(f"查询失败：{result['error']}")
    return result


if __name__ == "__main__":
    # Only the parent application supplies this internal pipe; never unpickle HTTP input.
    try:
        payload = execute_query(*pickle.loads(sys.stdin.buffer.read()))
    except Exception as exc:
        payload = {"error": str(exc)[:2000] or type(exc).__name__}
    sys.stdout.buffer.write(json.dumps(payload, ensure_ascii=False).encode("utf-8"))
