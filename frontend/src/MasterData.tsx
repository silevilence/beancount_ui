import { useLayoutEffect, useRef, useState } from "react";
import { ApiError, post, reasonOf } from "./api";
import {
  nameOf,
  type InventoryData,
  type Named,
  type Product,
} from "./Inventory";
import { requestId } from "./requestId";
import { Notice, Segmented } from "./ui";
import { useActionDialog } from "./useActionDialog";

const labels = {
  products: "产品",
  locations: "位置",
  quantity_units: "单位",
  shopping_locations: "采购地点",
  product_groups: "产品分类",
  quantity_unit_conversions: "单位换算",
};
type Entity = keyof typeof labels;
type Row = { id: number; name?: string } & Record<string, unknown>;
type Form = Record<string, string>;
type Edit = {
  entity: Entity;
  id: number | null;
  form: Form;
  initial: Form;
  title: string;
  target?: string;
};
type Request = {
  request_id: string;
  instance_id: string;
  entity: Entity;
  entity_id: number | null;
  delete: boolean;
  data: Record<string, unknown>;
};
const refs: Record<string, Entity> = {
  location_id: "locations",
  qu_id_purchase: "quantity_units",
  qu_id_stock: "quantity_units",
  product_group_id: "product_groups",
  parent_product_id: "products",
  from_qu_id: "quantity_units",
  to_qu_id: "quantity_units",
};
const fieldNames: Form = {
  name: "名称",
  description: "说明（可选）",
  location_id: "默认位置",
  qu_id_purchase: "采购单位",
  qu_id_stock: "库存单位",
  min_stock_amount: "最低库存",
  default_best_before_days: "默认保质期天数",
  active: "启用",
  product_group_id: "产品分类",
  parent_product_id: "父产品",
  no_own_stock: "仅汇总子产品（无自有库存）",
  cumulate_min_stock_amount_of_sub_products: "累计子产品最低库存",
  is_freezer: "冷冻位置",
  name_plural: "单位复数名称（可选）",
  from_qu_id: "来源单位",
  to_qu_id: "目标单位",
  factor: "换算倍数",
};
const fieldSets: Record<Entity, string[]> = {
  products: [
    "name",
    "location_id",
    "qu_id_purchase",
    "qu_id_stock",
    "description",
    "min_stock_amount",
    "default_best_before_days",
    "active",
    "product_group_id",
    "parent_product_id",
    "no_own_stock",
    "cumulate_min_stock_amount_of_sub_products",
  ],
  locations: ["name", "description", "is_freezer"],
  quantity_units: ["name", "description", "name_plural"],
  shopping_locations: ["name", "description"],
  product_groups: ["name", "description"],
  quantity_unit_conversions: ["from_qu_id", "to_qu_id", "factor"],
};
const flags = new Set([
  "active",
  "no_own_stock",
  "cumulate_min_stock_amount_of_sub_products",
  "is_freezer",
]);
const defaults: Form = {
  active: "1",
  default_best_before_days: "0",
  min_stock_amount: "0",
  is_freezer: "0",
  no_own_stock: "0",
  cumulate_min_stock_amount_of_sub_products: "0",
};
function edit(
  entity: Entity,
  row?: Row,
  preset: Form = {},
  target?: string,
): Edit {
  const form: Form = {};
  for (const field of fieldSets[entity])
    form[field] = String(row?.[field] ?? defaults[field] ?? "");
  Object.assign(form, preset);
  return {
    entity,
    id: row?.id ?? null,
    form,
    initial: form,
    title: row?.name || labels[entity],
    target,
  };
}
function stored(key: string) {
  try {
    const keys = [
      key,
      ...Object.keys(localStorage).filter((k) =>
        k.startsWith(key + ".conversion."),
      ),
    ];
    for (const k of keys) {
      const value = JSON.parse(
        localStorage.getItem(k) || "null",
      ) as Request | null;
      if (value?.request_id && value.entity in labels)
        return { key: k, body: value };
    }
  } catch {
    /* A missing browser store leaves the editor readable. */
  }
  return null;
}
export default function MasterData({
  data,
  onChanged,
  section = "products",
  initialProduct,
  onClose,
  onViewProduct,
}: {
  data: InventoryData;
  onChanged: () => Promise<void>;
  section?: "products" | "base";
  initialProduct?: Product;
  onClose?: (message?: string) => void;
  onViewProduct?: (product: Product) => void;
}) {
  const [entity, setEntity] = useState<Entity>(
    section === "base" ? "locations" : "products",
  );
  const [query, setQuery] = useState("");
  const [stack, setStack] = useState<Edit[]>(() =>
    initialProduct ? [edit("products", initialProduct as unknown as Row)] : [],
  );
  const current = stack.at(-1);
  const [savedProductId, setSavedProductId] = useState<number>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Form>({});
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const { confirm, actionDialog } = useActionDialog();
  const key = "beancount-ui.master.pending." + data.instance_id;
  const [pending, setPending] = useState(() => stored(key));
  const [created, setCreated] = useState<Partial<Record<Entity, Named[]>>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const returnField = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (returnField.current) {
      const input = document.getElementById("master-" + returnField.current);
      returnField.current = undefined;
      if (input) {
        input.focus();
        return;
      }
    }
    heading.current?.focus();
  }, [current?.entity, current?.id, stack.length, entity]);
  const sources = {
    products: data.products,
    locations: data.locations,
    quantity_units: data.units,
    product_groups: data.product_groups ?? [],
    shopping_locations: data.shopping_locations,
    quantity_unit_conversions: data.conversions,
  };
  function rows(type: Entity): Row[] {
    const source = (sources[type] ?? []) as unknown as Row[];
    return [
      ...source,
      ...(created[type] ?? []).filter(
        (row) => !source.some((r) => String(r.id) === String(row.id)),
      ),
    ] as Row[];
  }
  function clearFeedback() {
    setError("");
    setMessage("");
    setSavedProductId(undefined);
    setFieldErrors({});
  }
  function push(next: Edit) {
    clearFeedback();
    setStack([...stack, next]);
  }
  function change(field: string, value: string) {
    if (!current) return;
    setStack([
      ...stack.slice(0, -1),
      { ...current, form: { ...current.form, [field]: value } },
    ]);
    setFieldErrors({ ...fieldErrors, [field]: "" });
    setError("");
    setMessage("");
  }
  function leave(saved?: { id?: number; name: string; remove: boolean }) {
    clearFeedback();
    if (!current) return;
    if (stack.length > 1) {
      const parent = stack[stack.length - 2];
      const field = current.target;
      if (field) returnField.current = field;
      setStack([
        ...stack.slice(0, -2),
        field && saved?.id
          ? { ...parent, form: { ...parent.form, [field]: String(saved.id) } }
          : parent,
      ]);
    } else {
      setStack([]);
      if (saved && !saved.remove) {
        if (current.entity === "products") setSavedProductId(saved.id);
        if (
          query &&
          !(saved.name + " " + (saved.id ?? ""))
            .toLowerCase()
            .includes(query.trim().toLowerCase())
        )
          setQuery("");
      }
      if (initialProduct)
        onClose?.(
          saved
            ? (saved.remove ? "已删除" : "已保存") +
                labels[current.entity] +
                "「" +
                saved.name +
                "」"
            : undefined,
        );
    }
    if (saved)
      setMessage(
        (saved.remove ? "已删除" : "已保存") +
          labels[current.entity] +
          "「" +
          saved.name +
          "」",
      );
  }
  async function cancel() {
    if (!current) return;
    if (
      JSON.stringify(current.form) !== JSON.stringify(current.initial) &&
      !(await confirm("放弃本次对" + current.title + "的修改？"))
    )
      return;
    leave();
  }
  function validate(c: Edit) {
    const f = c.form,
      errors: Form = {};
    if (c.entity !== "quantity_unit_conversions" && !f.name.trim())
      errors.name = "请填写名称";
    const required =
      c.entity === "products"
        ? ["location_id", "qu_id_purchase", "qu_id_stock"]
        : c.entity === "quantity_unit_conversions"
          ? ["from_qu_id", "to_qu_id"]
          : [];
    for (const field of required)
      if (!f[field]) errors[field] = "请选择" + fieldNames[field];
    if (c.entity === "quantity_unit_conversions") {
      if (f.from_qu_id && f.to_qu_id === f.from_qu_id)
        errors.to_qu_id = "请选择不同的目标单位";
      if (!Number.isFinite(Number(f.factor)) || Number(f.factor) <= 0)
        errors.factor = "换算倍数必须大于 0";
    }
    if (c.entity === "products") {
      if (
        f.min_stock_amount.trim() === "" ||
        !Number.isFinite(Number(f.min_stock_amount)) ||
        Number(f.min_stock_amount) < 0
      )
        errors.min_stock_amount = "请填写非负库存量";
      if (
        !/^-?\d+$/.test(f.default_best_before_days) ||
        Number(f.default_best_before_days) < -1 ||
        Number(f.default_best_before_days) > 36500
      )
        errors.default_best_before_days = "请输入 0 至 36500 天，或选择不过期";
    }
    return errors;
  }
  async function save(remove = false, recover = false) {
    if (running.current || (!recover && (!current || pending))) return;
    if (!recover && current && !remove) {
      const errors = validate(current);
      setFieldErrors(errors);
      if (Object.keys(errors).length) {
        document.getElementById("master-" + Object.keys(errors)[0])?.focus();
        return;
      }
    }
    if (
      remove &&
      !(await confirm(
        "删除" +
          labels[current!.entity] +
          "「" +
          current!.title +
          "」？Grocy 将检查库存和历史引用。",
      ))
    )
      return;
    running.current = true;
    setBusy(true);
    clearFeedback();
    const activeKey = recover ? pending!.key : key;
    try {
      let body: Request;
      if (recover) body = pending!.body;
      else {
        const c = current!;
        const payload: Record<string, unknown> = { ...c.form };
        for (const field of Object.keys(payload)) {
          if (
            refs[field] ||
            flags.has(field) ||
            field === "default_best_before_days" ||
            field === "product_id"
          )
            payload[field] = c.form[field] ? Number(c.form[field]) : null;
        }
        body = {
          entity: c.entity,
          entity_id: c.id,
          request_id: requestId(),
          instance_id: data.instance_id,
          delete: remove,
          data: payload,
        };
        localStorage.setItem(activeKey, JSON.stringify(body));
        setPending({ key: activeKey, body });
      }
      const result = await post<{
        status: string;
        message: string;
        response?: { created_object_id?: number };
      }>("/grocy/master", body);
      if (result.status !== "done") {
        if (result.status === "rejected") {
          localStorage.removeItem(activeKey);
          setPending(stored(key));
        }
        setError(result.message);
        return;
      }
      localStorage.removeItem(activeKey);
      setPending(stored(key));
      const id =
        Number(body.entity_id || result.response?.created_object_id) ||
        undefined;
      const name = String(
        body.data.name || current?.title || labels[body.entity],
      );
      if (
        current?.target &&
        id &&
        !body.entity_id &&
        !body.delete &&
        body.entity !== "quantity_unit_conversions"
      )
        setCreated((prev) => ({
          ...prev,
          [body.entity]: [...(prev[body.entity] ?? []), { id, name }],
        }));
      await onChanged();
      if (
        current &&
        current.entity === body.entity &&
        String(current.id ?? "") === String(body.entity_id ?? "")
      )
        leave({ id, name, remove: body.delete });
      else setMessage("已核对：" + result.message);
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        localStorage.removeItem(activeKey);
        setPending(stored(key));
      }
      setError(reasonOf(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  function field(f: string) {
    if (!current) return null;
    const value = current.form[f] ?? "",
      ref = refs[f],
      label = fieldNames[f];
    const id = "master-" + f,
      attrs = {
        id,
        "aria-invalid": !!fieldErrors[f],
        "aria-describedby": fieldErrors[f] ? id + "-error" : undefined,
      };
    const canAdd = current.entity === "products" && ref && ref !== "products";
    return (
      <div className="master-field" key={f}>
        <label htmlFor={id}>{label}</label>
        {flags.has(f) ? (
          <input
            {...attrs}
            type="checkbox"
            checked={value === "1"}
            onChange={(e) => change(f, e.target.checked ? "1" : "0")}
          />
        ) : ref ? (
          <div className="master-select">
            <select
              {...attrs}
              value={value}
              onChange={(e) => change(f, e.target.value)}
            >
              <option value="">
                {["parent_product_id", "product_group_id"].includes(f)
                  ? "无"
                  : "请选择"}
              </option>
              {rows(ref)
                .filter(
                  (row) =>
                    f !== "parent_product_id" ||
                    String(row.id) !== String(current.id),
                )
                .map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
            </select>
            {canAdd && (
              <button
                type="button"
                className="ghost small"
                onClick={() => push(edit(ref, undefined, {}, f))}
              >
                新增{labels[ref]}
              </button>
            )}
          </div>
        ) : f === "default_best_before_days" ? (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={value === "-1"}
                onChange={(e) => change(f, e.target.checked ? "-1" : "0")}
              />
              不过期
            </label>
            {value !== "-1" && (
              <input
                {...attrs}
                type="number"
                min={0}
                max={36500}
                value={value}
                onChange={(e) => change(f, e.target.value)}
              />
            )}
          </>
        ) : (
          <input
            {...attrs}
            value={value}
            maxLength={
              f === "description"
                ? 2000
                : f === "name" || f === "name_plural"
                  ? 200
                  : undefined
            }
            inputMode={
              ["min_stock_amount", "factor"].includes(f) ? "decimal" : undefined
            }
            onChange={(e) => change(f, e.target.value)}
          />
        )}
        {fieldErrors[f] && (
          <small id={id + "-error"} role="alert">
            {fieldErrors[f]}
          </small>
        )}
      </div>
    );
  }
  const conversions =
    current?.entity === "products" && current.id
      ? data.conversions.filter(
          (c) => String(c.product_id) === String(current.id),
        )
      : [];
  const convLabel = (c: InventoryData["conversions"][number]) =>
    "1 " +
    nameOf(data.units, c.from_qu_id) +
    " = " +
    c.factor +
    " " +
    nameOf(data.units, c.to_qu_id);
  const savedProduct = data.products?.find(
    (p) => String(p.id) === String(savedProductId),
  );
  function configureSavedProduct(product: Product) {
    const existing = data.conversions.find(
      (c) =>
        String(c.product_id) === String(product.id) &&
        String(c.from_qu_id) === String(product.qu_id_purchase) &&
        String(c.to_qu_id) === String(product.qu_id_stock),
    );
    clearFeedback();
    setStack([
      edit("products", product as unknown as Row),
      edit(
        "quantity_unit_conversions",
        existing as unknown as Row | undefined,
        {
          product_id: String(product.id),
          from_qu_id: String(product.qu_id_purchase),
          to_qu_id: String(product.qu_id_stock),
        },
      ),
    ]);
  }
  const filtered = rows(entity).filter((r) =>
    (r.name + " " + r.id).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section className="settings-page master-page">
      {actionDialog}
      <header className="page-heading">
        <h1 tabIndex={-1} ref={heading}>
          {current
            ? (current.id ? "编辑" : "新增") +
              (current.entity === "quantity_unit_conversions"
                ? "单位换算"
                : current.title)
            : section === "base"
              ? "基础资料"
              : "产品管理"}
        </h1>
        {current?.target && stack.length > 1 && (
          <p className="muted">
            完成后返回「{stack.at(-2)?.form.name || "新产品"}」的
            {fieldNames[current.target]}。
          </p>
        )}
        {!current && (
          <button className="ghost" onClick={() => onClose?.()}>
            返回库存浏览
          </button>
        )}
      </header>
      {message && (
        <Notice
          action={
            savedProduct &&
            !current && (
              <div className="toolbar">
                {String(savedProduct.qu_id_purchase) !==
                  String(savedProduct.qu_id_stock) && (
                  <button
                    className="ghost small"
                    onClick={() => configureSavedProduct(savedProduct)}
                  >
                    设置单位换算
                  </button>
                )}
                {onViewProduct && (
                  <button
                    className="ghost small"
                    onClick={() => onViewProduct(savedProduct)}
                  >
                    查看{savedProduct.name}的库存
                  </button>
                )}
              </div>
            )
          }
        >
          {message}
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {pending && (
        <Notice tone="warn">
          待核对：{labels[pending.body.entity]}{" "}
          {String(pending.body.data.name ?? pending.body.entity_id ?? "")}
          。请先查看原请求结果。
          <button disabled={busy} onClick={() => void save(false, true)}>
            读取原请求结果
          </button>
          <button
            disabled={busy}
            onClick={async () => {
              if (await confirm("已在 Grocy 核对本次操作实际结果？")) {
                localStorage.removeItem(pending.key);
                setPending(stored(key));
                clearFeedback();
              }
            }}
          >
            核对后关闭本次请求
          </button>
        </Notice>
      )}
      {!current ? (
        <section className="panel card">
          {section === "base" && (
            <Segmented
              label="基础资料类型"
              value={entity}
              onChange={(v) => {
                setEntity(v as Entity);
                setQuery("");
                clearFeedback();
              }}
              options={[
                "locations",
                "quantity_units",
                "shopping_locations",
                "product_groups",
              ].map((v) => ({ value: v, label: labels[v as Entity] }))}
            />
          )}
          <div className="master-list-tools">
            <label>
              搜索{labels[entity]}
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="名称或编号"
              />
            </label>
            <button disabled={!!pending} onClick={() => push(edit(entity))}>
              新建{labels[entity]}
            </button>
          </div>
          {filtered.map((r) => (
            <button
              key={r.id}
              className="ghost master-list-row"
              onClick={() => push(edit(entity, r))}
            >
              <span>{r.name}</span>
              <small>#{r.id}</small>
            </button>
          ))}
          {!filtered.length && <p>没有匹配的{labels[entity]}。</p>}
        </section>
      ) : (
        <section className="panel card">
          <fieldset className="grocy-form" disabled={busy || !!pending}>
            <div className="master-fields">
              {fieldSets[current.entity]
                .filter(
                  (f) =>
                    ![
                      "no_own_stock",
                      "cumulate_min_stock_amount_of_sub_products",
                      "parent_product_id",
                    ].includes(f),
                )
                .map(field)}
            </div>
            {current.entity === "products" && (
              <details>
                <summary>父子产品与库存汇总</summary>
                <div className="master-fields">
                  {[
                    "parent_product_id",
                    "no_own_stock",
                    "cumulate_min_stock_amount_of_sub_products",
                  ].map(field)}
                </div>
                <small>
                  仅汇总的父产品从子产品取库存；启用累计最低库存时，子产品的最低量也计入父产品。
                </small>
              </details>
            )}
            {current.entity === "products" &&
              current.id &&
              onViewProduct &&
              !initialProduct &&
              JSON.stringify(current.form) ===
                JSON.stringify(current.initial) && (
                <button
                  type="button"
                  className="ghost small"
                  onClick={() => {
                    const product = data.products.find(
                      (p) => String(p.id) === String(current.id),
                    );
                    if (product) onViewProduct(product);
                  }}
                >
                  查看{current.title}的库存
                </button>
              )}
            {current.entity === "products" && current.id && (
              <section>
                <h3>单位换算</h3>
                {conversions.map((c) => (
                  <button
                    className="ghost"
                    key={c.id}
                    onClick={() =>
                      push(
                        edit("quantity_unit_conversions", c as unknown as Row, {
                          product_id: String(current.id),
                        }),
                      )
                    }
                  >
                    {convLabel(c)} · 修改换算
                  </button>
                ))}
                {data.conversions
                  .filter(
                    (c) =>
                      !Number(c.product_id) &&
                      String(c.from_qu_id) === current.form.qu_id_purchase &&
                      String(c.to_qu_id) === current.form.qu_id_stock,
                  )
                  .map((c) => (
                    <p key={c.id}>通用换算：{convLabel(c)}</p>
                  ))}
                <button
                  className="ghost small"
                  onClick={() =>
                    push(
                      edit("quantity_unit_conversions", undefined, {
                        product_id: String(current.id),
                        from_qu_id: current.form.qu_id_purchase,
                        to_qu_id: current.form.qu_id_stock,
                      }),
                    )
                  }
                >
                  新增单位换算
                </button>
              </section>
            )}
            {current.entity === "products" &&
              !current.id &&
              current.form.qu_id_purchase !== current.form.qu_id_stock && (
                <small>保存产品后可设置采购单位与库存单位的换算。</small>
              )}
            {current.entity === "quantity_unit_conversions" &&
              current.form.from_qu_id &&
              current.form.to_qu_id &&
              Number(current.form.factor) > 0 && (
                <p>
                  1 {nameOf(data.units, Number(current.form.from_qu_id))} ={" "}
                  {current.form.factor}{" "}
                  {nameOf(data.units, Number(current.form.to_qu_id))}，采购 2{" "}
                  {nameOf(data.units, Number(current.form.from_qu_id))}将入库{" "}
                  {Number(current.form.factor) * 2}{" "}
                  {nameOf(data.units, Number(current.form.to_qu_id))}。
                </p>
              )}
            <div className="toolbar">
              <button onClick={() => void save()}>
                保存{labels[current.entity]}
              </button>
              <button className="ghost" onClick={() => void cancel()}>
                取消编辑
              </button>
              {current.id && (
                <button className="danger" onClick={() => void save(true)}>
                  删除{labels[current.entity]}
                </button>
              )}
            </div>
          </fieldset>
        </section>
      )}
    </section>
  );
}
