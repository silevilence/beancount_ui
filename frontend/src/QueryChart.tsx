import { useState } from "react";
import { decimalSum, money } from "./format";

interface Point {
  label: string;
  amount: string;
}
export function seriesFor(columns: string[], rows: (string | null)[][]) {
  const keys = columns.map((x) => x.toLowerCase());
  const currency = keys.indexOf("currency");
  const amount = keys.findIndex((k) =>
    ["total", "sum(number)", "-sum(number)"].includes(k),
  );
  const dims = keys.filter((k) => !["currency", keys[amount]].includes(k));
  if (
    currency < 0 ||
    amount < 0 ||
    !dims.length ||
    !dims.every((k) =>
      ["year", "month", "date", "account", "payee", "narration"].includes(k),
    )
  )
    return;
  const monthly = dims.includes("month");
  const groups = new Map<string, Point[]>();
  for (const row of rows) {
    const unit = row[currency],
      value = row[amount];
    if (
      !unit ||
      !value ||
      !/^[-]?\d+(\.\d+)?$/.test(value) ||
      !Number.isFinite(Number(value))
    )
      return;
    const label = dims
      .map((k) => row[keys.indexOf(k)] || "未填写")
      .join(monthly ? "-" : " · ");
    const points = groups.get(unit) ?? [];
    points.push({ label, amount: value });
    groups.set(unit, points);
  }
  return {
    groups,
    trend: dims.every((k) => ["year", "month", "date"].includes(k)),
  };
}

export function QueryChart({
  points,
  unit,
  trend,
}: {
  points: Point[];
  unit: string;
  trend: boolean;
}) {
  const [focus, setFocus] = useState<number>();
  const values = points.map((p) => Number(p.amount));
  const max = Math.max(0, ...values),
    min = Math.min(0, ...values),
    span = max - min || 1;
  const active = focus ?? values.indexOf(Math.max(...values));
  const x = (i: number) => 4 + (92 * i) / (points.length - 1);
  const y = (i: number) => 10 + (80 * (max - values[i])) / span;
  const coords = points.map((_, i) => x(i) + "," + y(i)).join(" ");
  return (
    <section className="query-chart" aria-label={unit + " 汇总"}>
      <div className="query-heading">
        <span>合计 · {points.length} 组</span>
        <strong>{money(decimalSum(points.map((p) => p.amount)), unit)}</strong>
      </div>
      {trend && points.length >= 2 && points.length <= 31 ? (
        <>
          <p className="chart-value">
            {points[active].label} · {money(points[active].amount, unit)}
          </p>
          <div className="chart-plot">
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <polygon
                points={"4,100 " + coords + " 96,100"}
                fill="currentColor"
                opacity=".1"
              />
              <polyline
                points={coords}
                stroke="currentColor"
                vectorEffect="non-scaling-stroke"
                strokeWidth="2.5"
                fill="none"
              />
            </svg>
            {points.map((p, i) => (
              <button
                type="button"
                key={i}
                aria-label={p.label + " " + money(p.amount, unit)}
                style={{ left: x(i) + "%", top: y(i) + "%" }}
                className={active === i ? "marked" : ""}
                onMouseEnter={() => setFocus(i)}
                onClick={() => setFocus(i)}
                onFocus={() => setFocus(i)}
              />
            ))}
          </div>
          <div className="query-heading">
            <span>{points[0].label}</span>
            <span>{points.at(-1)?.label}</span>
          </div>
        </>
      ) : (
        <div className="query-bars">
          {points.map((p, i) => (
            <div key={i}>
              <div className="query-heading">
                <span>{p.label}</span>
                <b>{money(p.amount, unit)}</b>
              </div>
              <div className="bar-track">
                <i
                  style={{
                    width: (Math.abs(values[i]) / span) * 100 + "%",
                    marginLeft:
                      ((Math.min(0, values[i]) - min) / span) * 100 + "%",
                    background:
                      values[i] < 0 ? "var(--expense)" : "var(--amber)",
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
