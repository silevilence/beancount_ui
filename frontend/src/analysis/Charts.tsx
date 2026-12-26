import { useId, useState } from "react";
import { money } from "../format";
import {
  fields,
  labelText,
  type Field,
  type Row,
  type Source,
  type ChartBlock,
} from "./types";

const colors = {
  income: "var(--green)",
  expenses: "var(--red)",
  net: "var(--gold)",
};
const slices = [
  "#ffb556",
  "#69cdc5",
  "#899dff",
  "#d393ee",
  "#ff8678",
  "#6eabe9",
  "#a5cd75",
  "#ffc5db",
  "#ebdc96",
  "#a4b9d6",
];
export const amount = (value: string, unit: string) =>
  unit === "CNY" ? "¥" + money(value) : money(value, unit);

function curve(
  values: number[],
  x: (i: number) => number,
  y: (value: number) => number,
) {
  return values
    .map((v, i) =>
      i === 0
        ? `M${x(0)},${y(v)}`
        : `C${x(i - 0.62)},${y(values[i - 1])} ${x(i - 0.38)},${y(v)} ${x(i)},${y(v)}`,
    )
    .join(" ");
}
function Series({
  d,
  id,
  baseline,
  width,
  color,
}: {
  d: string;
  id: string;
  baseline: number;
  width: number;
  color: string;
}) {
  return (
    <g style={{ color }}>
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".2" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d}V${baseline}H0Z`} fill={`url(#${id})`} />
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeWidth={width}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
}
function Sparkline({ values, field }: { values: number[]; field: Field }) {
  const id = useId();
  const min = Math.min(...values),
    max = Math.max(...values);
  if (values.length < 2 || values.length > 60) return null;
  const d = curve(
    values,
    (i) => (90 * i) / (values.length - 1),
    (v) => 31 - (26 * (v - min)) / (max - min || 1),
  );
  return (
    <svg viewBox="0 0 90 40" aria-hidden="true">
      <Series d={d} id={id} color={colors[field]} baseline={40} width={1.8} />
    </svg>
  );
}
export function Metrics({
  data,
  currency,
}: {
  data: Source;
  currency: string;
}) {
  if (!data.totals) return null;
  const timeline = ["day", "week", "month"].includes(data.spec.group);
  return (
    <div className="ar-metrics">
      {(["income", "expenses", "net"] as Field[]).map((k) => {
        const value = amount(data.totals![k], currency);
        return (
          <div
            key={k}
            className={"ar-metric" + (value.length > 10 ? " ar-long" : "")}
          >
            <span>
              <i style={{ background: colors[k] }} />
              {k === "net"
                ? data.spec.condition || data.spec.merchant
                  ? "匹配净收支"
                  : "净结余"
                : "总" + fields[k]}
            </span>
            <strong>{value}</strong>
            {timeline && (
              <Sparkline
                field={k}
                values={data.rows.map((row) => Number(row[k]))}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
function Lines({
  matched,
  rows,
  field,
  unit,
}: {
  matched: boolean;
  rows: Row[];
  field: Field | "both";
  unit: string;
}) {
  const id = useId();
  const [point, set] = useState<number>();
  const keys: Field[] = field === "both" ? ["income", "expenses"] : [field];
  const values = keys.flatMap((k) => rows.map((r) => Number(r[k])));
  const low = Math.min(0, ...values),
    high = Math.max(0, ...values);
  const raw = (high - low || 1) / 4;
  const scale = Math.pow(10, Math.floor(Math.log10(raw)));
  const step =
    ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * scale >= raw) ?? 10) *
    scale;
  const upper = Math.ceil((high || (low === 0 ? 1 : 0)) / step) * step;
  const span = upper - Math.floor(low / step) * step;
  const intervals = Math.round(span / step);
  const x = (i: number) => (i * 500) / (rows.length - 1);
  const y = (v: number) => (200 * (upper - v)) / span;
  const measure = (k: Field) =>
    matched && k === "net" ? "匹配净收支" : fields[k];
  const caption = (row: Row) =>
    row.label +
    " · " +
    keys.map((k) => measure(k) + " " + amount(row[k], unit)).join(" · ");
  const compact = rows.every(
    (r) =>
      r.label.length === 7 && r.label.slice(0, 4) === rows[0].label.slice(0, 4),
  );
  const describe = (v: number) =>
    v.toLocaleString("zh-CN", {
      notation: Math.abs(v) > 99999 ? "compact" : "standard",
      maximumSignificantDigits: 4,
    });
  return (
    <div className="ar-lines">
      <div className="ar-legend">
        {keys.map((k) => (
          <span key={k}>
            <i className={k} style={{ background: colors[k] }} />
            {measure(k)}
          </span>
        ))}
      </div>
      <div className="ar-scroll">
        <div
          className="ar-plot"
          style={{
            minWidth: Math.max(168, (rows.length - 1) * (compact ? 39 : 66)),
          }}
        >
          {Array.from({ length: intervals + 1 }, (_, i) => (
            <div
              key={i}
              className="ar-gridline"
              style={{ top: (100 * i) / intervals + "%" }}
            >
              <span>{describe((Math.round(upper / step) - i) * step)}</span>
            </div>
          ))}
          <svg
            viewBox="0 0 500 200"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {keys.map((k) => (
              <Series
                key={k}
                d={curve(
                  rows.map((r) => Number(r[k])),
                  x,
                  y,
                )}
                id={id + k}
                color={colors[k]}
                width={2.4}
                baseline={y(0)}
              />
            ))}
          </svg>
          {rows.map((r, i) => (
            <button
              type="button"
              className="ar-point static"
              key={i}
              style={{ left: x(i) / 5 + "%" }}
              aria-label={caption(r)}
              aria-pressed={i === point}
              onFocus={() => set(i)}
              onClick={() => set(i)}
              onPointerEnter={(e) => {
                if (e.pointerType === "mouse") set(i);
              }}
            >
              {keys.map((k) => (
                <i
                  key={k}
                  className={k}
                  style={{
                    top: y(Number(r[k])) / 2 + "%",
                    borderColor: colors[k],
                  }}
                />
              ))}
              <span>{compact ? Number(r.label.slice(5)) + "月" : r.label}</span>
            </button>
          ))}
        </div>
      </div>
      <small role="status">
        {point === undefined ? "聚焦或点选时段查看金额" : caption(rows[point])}
      </small>
    </div>
  );
}
function Pie({
  data,
  field,
  unit,
}: {
  data: Source;
  field: Field;
  unit: string;
}) {
  const { rows } = data;
  const [choice, set] = useState<number>();
  const total = data.totals![field];
  let offset = 0;
  const values = rows.map((r) => (Number(r[field]) / Number(total)) * 100);
  const active = choice === undefined ? null : rows[choice];
  return (
    <div className="ar-pie">
      <div className="ar-ring">
        <svg viewBox="0 0 140 140" aria-hidden="true">
          {values.map((value, i) => {
            const gap = values.length === 1 ? 0 : Math.min(value * 0.5, 0.7);
            const start = offset;
            offset += value;
            return (
              <circle
                key={i}
                cx="70"
                cy="70"
                r="58"
                fill="none"
                stroke={slices[i]}
                strokeWidth={choice === i ? 22 : 18}
                pathLength="100"
                strokeDasharray={`${value - gap} ${100 - value + gap}`}
                strokeDashoffset={-start}
              />
            );
          })}
        </svg>
        <div role="status">
          <small>
            {active
              ? labelText(data.spec.group, active.label)
              : "总" + fields[field]}
          </small>
          <strong>{amount(active?.[field] ?? total, unit)}</strong>
        </div>
      </div>
      <div className="ar-parts">
        {rows.map((r, i) => (
          <button
            type="button"
            key={i}
            className="ar-quiet static"
            aria-pressed={i === choice}
            onFocus={() => set(i)}
            onClick={() => set(i)}
            onPointerEnter={(e) => {
              if (e.pointerType === "mouse") set(i);
            }}
          >
            <i style={{ background: slices[i] }} />
            <span title={r.label}>{labelText(data.spec.group, r.label)}</span>
            <b>{values[i].toFixed(1)}%</b>
          </button>
        ))}
        <button className="ar-quiet" onClick={() => set(undefined)}>
          查看合计
        </button>
      </div>
    </div>
  );
}

function Bars({
  data,
  field,
  unit,
}: {
  data: Source;
  field: Field;
  unit: string;
}) {
  const values = data.rows.map((r) => Number(r[field]));
  const min = Math.min(...values, 0),
    span = Math.max(...values, 0) - min || 1;
  return (
    <div className="ar-bars">
      {data.rows.map((row, i) => (
        <div key={i}>
          <div className="ar-row">
            <span title={row.label}>
              {labelText(data.spec.group, row.label)}
            </span>
            <b>{amount(row[field], unit)}</b>
          </div>
          <div className="ar-track">
            <i
              style={{
                width: (100 * Math.abs(values[i])) / span + "%",
                marginLeft: (100 * (Math.min(0, values[i]) - min)) / span + "%",
                background: values[i] < 0 ? "var(--red)" : "var(--gold)",
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function Chart({
  data,
  block,
  unit,
}: {
  data: Source;
  block: ChartBlock;
  unit: string;
}) {
  if (block.kind === "line")
    return (
      <Lines
        matched={!!(data.spec.condition || data.spec.merchant)}
        field={block.field}
        rows={data.rows}
        unit={unit}
      />
    );
  const field = block.field === "both" ? "expenses" : block.field;
  return block.kind === "pie" ? (
    <Pie data={data} field={field} unit={unit} />
  ) : (
    <Bars data={data} field={field} unit={unit} />
  );
}
