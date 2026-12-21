import { useState } from "react";
import { decimalSum, money } from "./format";

interface Point {
  label: string;
  amount: string;
}

// Round only the displayed average, once, without converting money to a float.
function average(total: string, count: number) {
  const [whole, fraction = ""] = total.replace(/^-/, "").split(".");
  const denominator = BigInt(count) * 10n ** BigInt(fraction.length);
  const cents =
    (BigInt(whole + fraction) * 100n + denominator / 2n) / denominator;
  return (
    (total.startsWith("-") && cents ? "-" : "") +
    String(cents / 100n) +
    "." +
    String(cents % 100n).padStart(2, "0")
  );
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
    monthly: monthly && dims.includes("year") && dims.length === 2,
    dimensions: dims,
    trend: dims.every((k) => ["year", "month", "date"].includes(k)),
  };
}

export function QueryChart({
  points,
  unit,
  trend,
  monthly,
}: {
  points: Point[];
  unit: string;
  trend: boolean;
  monthly: boolean;
}) {
  const [focus, setFocus] = useState<number>();
  const values = points.map((p) => Number(p.amount));
  const max = Math.max(0, ...values),
    min = Math.min(0, ...values),
    span = max - min || 1;
  const active = focus ?? values.indexOf(Math.max(...values));
  const total = decimalSum(points.map((p) => p.amount));
  const x = (i: number) => 4 + (92 * i) / Math.max(1, points.length - 1);
  const y = (i: number) => 10 + (80 * (max - values[i])) / span;
  const coords = points.map((_, i) => x(i) + "," + y(i)).join(" ");
  return (
    <section className="query-chart" aria-label={unit + " 汇总"}>
      <div className="query-heading">
        <span>合计 · {points.length} 组</span>
        <strong>{money(total, unit)}</strong>
      </div>
      {monthly && points.length > 1 && (
        <p>有记录月份月均 · {money(average(total, points.length), unit)}</p>
      )}
      {!trend && points.length > 1 && max > 0 && min === 0 && (
        <p>
          最高占比 · {points[values.indexOf(max)].label} ·{" "}
          {((100 * max) / Number(total)).toFixed(1)}%
        </p>
      )}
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
          <div className="query-heading chart-labels">
            {points.map((p, i) => (
              <span
                key={i}
                className={i > 0 && i < points.length - 1 ? "middle" : ""}
                hidden={points.length > 7 && i > 0 && i < points.length - 1}
              >
                {p.label}
              </span>
            ))}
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
