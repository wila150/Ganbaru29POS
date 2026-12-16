import { collection, limit, onSnapshot, orderBy, query, type Timestamp } from "firebase/firestore";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "../../auth";
import { Badge, Empty } from "../../components/ui";
import { daysSince, useData, variantName } from "../../data";
import { call, db } from "../../firebase";
import { useDeviceLocation } from "../../lib/location";
import { addDays, atLeast, downloadCsv, fmtTime, money, num, PAY_NAME, todayStr } from "../../lib/util";

interface Report {
  variantSales?: { variantId: string; productId: string; store: number; online: number; sales: number }[];
  from: string;
  to: string;
  days: number;
  generatedAt: number;
  revenue: {
    orders: number;
    items: number;
    guests: number;
    gross: number;
    discounts: { promo: number; member: number; order: number; allowance: number; reward: number };
    discountTotal: number;
    serviceFee: number;
    sales: number;
    refunds: number;
    refundCount: number;
    net: number;
    avgTicket: number;
    itemsPerOrder: number;
    perGuest: number | null;
  };
  daily: { date: string; orders: number; sales: number; refunds: number; items: number; guests: number; onlineOrders: number; onlineSales: number }[];
  byHour: { hour: number; orders: number; sales: number; items?: number; guests?: number; onlineOrders?: number }[];
  byWeekday: { weekday: number; orders: number; sales: number; items?: number; guests?: number; onlineOrders?: number; onlineSales?: number }[];
  weekHour?: number[][];
  payments: { method: string; sales: number; refunds: number; net: number; count: number }[];
  products: { productId: string; title: string; store: number; online: number; total: number; sales: number; cogs?: number; margin?: number }[];
  sizes: { value: string; qty: number; sales: number; online: number }[];
  colors: { value: string; qty: number; sales: number; online: number }[];
  sizeColor: { color: string; size: string; qty: number }[];
  brokenSizes: { productId: string; title: string; out: string[]; inStock: number; total: number; sold: number; soldStore?: number; soldOnline?: number; inStockLabels?: string[] }[];
  online: { included: boolean; orders: number; sales: number; items: number; returned: number; avgTicket: number; error: string | null };
  combined: { sales: number; orders: number };
  staff: { uid: string; name: string; orders: number; sales: number; items: number; refunds: number; net: number; avgTicket: number; commissionPct: number; commission: number }[];
  members: {
    memberOrders: number;
    memberSales: number;
    memberShare: number;
    walkInOrders: number;
    shoppers: number;
    newMembers: number;
    returning: number;
    repeatInRange: number;
    repeatRate: number;
    rewardUsed: number;
    rewardEarned: number;
    top: { id: string; name: string; orders: number; sales: number; favSize: string | null }[];
  };
  invoices: { issued: number; amount: number; voided: number; failed: number; needAllowance: number; byType: Record<string, number> };
  profit?: {
    net: number;
    cogs: number;
    grossProfit: number;
    grossMargin: number | null;
    expenses: { category: string; amount: number }[];
    expenseTotal: number;
    netProfit: number;
    storeNet?: number;
    storeCogs?: number;
    onlineSales?: number;
    onlineShipping?: number;
    onlineCogs?: number;
    onlineIncluded?: boolean;
    noCostItems?: number;
    fees?: { method: string; base: number; pct: number; fee: number }[];
    feeTotal?: number;
    actual?: number;
    opex?: { category: string; amount: number }[];
    opexTotal?: number;
    people?: { category: string; amount: number }[];
    peopleTotal?: number;
    purchaseTotal?: number;
  };
}

type Tab = "simple" | "revenue" | "products" | "stock" | "members" | "payments" | "staff" | "profit" | "audit";
const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"];
const pct = (n: number | null | undefined) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);

function presetRange(key: string): [string, string] {
  const t = todayStr();
  const d = new Date(`${t}T12:00:00+08:00`);
  const monthStart = `${t.slice(0, 8)}01`;
  switch (key) {
    case "today":
      return [t, t];
    case "yesterday":
      return [addDays(t, -1), addDays(t, -1)];
    case "week":
      return [addDays(t, -((d.getUTCDay() + 6) % 7)), t];
    case "month":
      return [monthStart, t];
    case "lastMonth": {
      const end = addDays(monthStart, -1);
      return [`${end.slice(0, 8)}01`, end];
    }
    case "30":
      return [addDays(t, -29), t];
    case "year":
      return [`${t.slice(0, 4)}-01-01`, t];
  }
  return [t, t];
}

export function Reports() {
  const { profile } = useAuth();
  const isOwner = atLeast(profile?.role, "owner");
  const { multi, locations } = useDeviceLocation();
  const [preset, setPreset] = useState("month");
  const [[from, to], setRange] = useState<[string, string]>(presetRange("month"));
  const [loc, setLoc] = useState("");
  const [online, setOnline] = useState(true);
  const [tab, setTab] = useState<Tab>("revenue");
  const [r, setR] = useState<Report | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (tab === "audit") return;
    setLoading(true);
    setErr("");
    call<Report>("reportCenter", { from, to, locationId: loc || null, online })
      .then(setR)
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, [from, to, loc, online, tab === "audit"]); // eslint-disable-line react-hooks/exhaustive-deps

  const tabs: [Tab, string][] = [
    ["revenue", "營收"],
    ["products", "商品／庫存"],
    ["members", "會員"],
    ["payments", "付款與發票"],
    ["staff", "員工業績"],
    ...(isOwner ? ([["profit", "損益"]] as [Tab, string][]) : []),
    ["audit", "操作紀錄"],
    ["simple", "簡易報表"],
  ];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>報表中心</h1>
          <div className="muted small">
            {isOwner ? "老闆版（含成本、毛利、損益）" : "店長版（不含成本）"}
            {r && ` · 產生於 ${fmtTime(r.generatedAt)}`}
          </div>
        </div>
      </div>
      <div className="filters no-print">
        <select
          value={preset}
          onChange={(e) => {
            setPreset(e.target.value);
            if (e.target.value !== "custom") setRange(presetRange(e.target.value));
          }}
        >
          <option value="today">今天</option>
          <option value="yesterday">昨天</option>
          <option value="week">本週</option>
          <option value="month">本月</option>
          <option value="lastMonth">上個月</option>
          <option value="30">近 30 天</option>
          <option value="year">今年</option>
          <option value="custom">自訂</option>
        </select>
        <input type="date" value={from} max={to} onChange={(e) => (setPreset("custom"), setRange([e.target.value, to]))} />
        <span>～</span>
        <input type="date" value={to} min={from} max={todayStr()} onChange={(e) => (setPreset("custom"), setRange([from, e.target.value]))} />
        {multi && (
          <select value={loc} onChange={(e) => setLoc(e.target.value)}>
            <option value="">全部門市</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        )}
        <label className="check">
          <input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} /> 含網店銷量
        </label>
      </div>
      <div className="chips no-print">
        {tabs.map(([k, l]) => (
          <button key={k} className={`chip ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>

      {tab === "audit" ? (
        <AuditTab />
      ) : loading ? (
        <div className="loading">計算中{online ? "（會讀取網店訂單）" : ""}…</div>
      ) : err ? (
        <p className="error">{err}</p>
      ) : !r ? null : (
        <>
          {r.online.error && <div className="notice notice-warn">網店訂單讀取失敗，網店數字不完整：{r.online.error}</div>}
          {tab === "simple" && <SimpleTab r={r} />}
          {tab === "revenue" && <RevenueTab r={r} />}
          {tab === "products" && <ProductsTab r={r} />}
          {tab === "members" && <MembersTab r={r} />}
          {tab === "payments" && <PaymentsTab r={r} />}
          {tab === "staff" && <StaffTab r={r} />}
          {tab === "profit" && r.profit && <ProfitTab r={r} />}
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "ok" | "bad" }) {
  return (
    <div className="kpi">
      <div className="kpi-label">{label}</div>
      <div className={`kpi-value ${tone === "bad" ? "error" : tone === "ok" ? "ok" : ""}`}>{value}</div>
      {hint && <div className="kpi-hint">{hint}</div>}
    </div>
  );
}

function Section({ title, onExport, children }: { title: string; onExport?: () => void; children: React.ReactNode }) {
  return (
    <section>
      <div className="row-between">
        <h2>{title}</h2>
        {onExport && (
          <button className="btn btn-sm" onClick={onExport}>
            匯出 Excel
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

/** 簡易報表：只有總數、每日合計、付款方式、熱賣前 10 名；不列完整的每筆／每款銷售明細，可印出或匯出給別人看 */
function SimpleTab({ r }: { r: Report }) {
  const v = r.revenue;
  const on = r.online;
  const top = [...r.products].sort((a, b) => b.total - a.total || b.sales - a.sales).slice(0, 10);
  const dayTotal = (x: Report["daily"][number]) => x.sales - x.refunds + (on.included ? x.onlineSales : 0);
  const payments = r.payments.filter((p) => p.net || p.count);
  const exportCsv = () =>
    downloadCsv(`簡易報表_${r.from}_${r.to}.csv`, [
      ["期間", `${r.from} ～ ${r.to}`],
      ["總營收（門市＋網店）", r.combined.sales],
      ["總筆數", r.combined.orders],
      ["門市淨營收", v.net],
      ["門市筆數", v.orders],
      ["門市客單價", v.avgTicket],
      ["門市售出件數", v.items],
      ["網店營收", on.included ? on.sales : "未統計"],
      ["網店筆數", on.included ? on.orders : "未統計"],
      [],
      ["日期", "合計"],
      ...r.daily.map((x) => [x.date, dayTotal(x)]),
      [],
      ["付款方式", "淨額", "筆數"],
      ...payments.map((p) => [PAY_NAME[p.method] ?? p.method, p.net, p.count]),
      [],
      ["熱賣前 10 名", "件數"],
      ...top.map((p, i) => [`${i + 1}. ${p.title}`, p.total]),
    ]);
  return (
    <>
      <div className="row-between no-print">
        <p className="muted small">只有總數與前 10 名，不含完整銷售明細；要看每款、每筆請切到其他分頁。</p>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-sm" onClick={() => window.print()}>
            列印
          </button>
          <button className="btn btn-sm" onClick={exportCsv}>
            匯出 Excel
          </button>
        </div>
      </div>
      <h2>
        {r.from === r.to ? r.from : `${r.from} ～ ${r.to}`}
      </h2>
      <div className="kpis kpis-split">
        <Kpi label="總營收（門市＋網店）" value={money(r.combined.sales)} hint={`${num(r.combined.orders)} 筆`} />
        <Kpi label="門市淨營收" value={money(v.net)} hint={`${num(v.orders)} 筆 · 客單價 ${money(v.avgTicket)}`} />
        <Kpi label="網店營收" value={on.included ? money(on.sales) : "—"} hint={on.included ? `${num(on.orders)} 筆` : "勾選「含網店銷量」才會統計"} />
        <Kpi label="門市售出件數" value={num(v.items)} />
      </div>
      <div className="two-col">
        <Section title="每日合計">
          {r.daily.length === 0 ? (
            <Empty>這段期間沒有交易</Empty>
          ) : (
            <table className="table table-compact">
              <tbody>
                {r.daily.map((x) => (
                  <tr key={x.date}>
                    <td>
                      {x.date}（{WEEKDAY[new Date(`${x.date}T12:00:00+08:00`).getUTCDay()]}）
                    </td>
                    <td className="num strong">{money(dayTotal(x))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
        <div>
          <Section title="付款方式（門市）">
            {payments.length === 0 ? (
              <Empty>沒有收款</Empty>
            ) : (
              <table className="table table-compact">
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.method}>
                      <td>{PAY_NAME[p.method] ?? p.method}</td>
                      <td className="num">{p.count} 筆</td>
                      <td className="num strong">{money(p.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
          <Section title="熱賣前 10 名">
            {top.length === 0 ? (
              <Empty>沒有賣出商品</Empty>
            ) : (
              <table className="table table-compact">
                <tbody>
                  {top.map((p, i) => (
                    <tr key={p.productId}>
                      <td>
                        {i + 1}. {p.title}
                      </td>
                      <td className="num">{num(p.total)} 件</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}

function RevenueTab({ r }: { r: Report }) {
  const v = r.revenue;
  const d = v.discounts;
  const on = r.online;
  const maxDay = Math.max(1, ...r.daily.map((x) => x.sales - x.refunds + (on.included ? x.onlineSales : 0)));
  return (
    <>
      <div className="kpis kpis-split">
        <Kpi label="總營收（門市＋網店）" value={money(r.combined.sales)} hint={`${num(r.combined.orders)} 筆`} />
        <Kpi label="門市淨營收" value={money(v.net)} hint={`銷售 ${money(v.sales)} − 退貨 ${money(v.refunds)}`} />
        <Kpi
          label="網店營收"
          value={on.included ? money(on.sales) : "—"}
          hint={on.included ? `${num(on.orders)} 筆 · 客單價 ${money(on.avgTicket)}${on.returned ? ` · 退貨單 ${money(on.returned)}` : ""}` : "勾選「含網店銷量」才會統計"}
        />
      </div>
      <h3>門市</h3>
      <div className="kpis">
        <Kpi label="交易筆數" value={num(v.orders)} hint={`退貨 ${v.refundCount} 筆`} />
        <Kpi label="客單價" value={money(v.avgTicket)} hint={`每單 ${v.itemsPerOrder} 件`} />
        <Kpi label="來客數" value={num(v.guests)} hint={v.perGuest != null ? `每人 ${money(v.perGuest)}` : "結帳時輸入人數才會統計"} />
        <Kpi label="售出件數" value={num(v.items)} />
        <Kpi label="折扣合計" value={money(v.discountTotal)} hint={`原價 ${money(v.gross)}`} />
      </div>
      <Section title="折扣明細">
        <table className="table table-compact">
          <tbody>
            {(
              [
                ["促銷活動", d.promo],
                ["會員等級折扣", d.member],
                ["整單折扣", d.order],
                ["折讓", d.allowance],
                ["購物金折抵", d.reward],
                ["服務費（加收）", -v.serviceFee],
              ] as [string, number][]
            ).map(([k, n]) => (
              <tr key={k}>
                <td>{k}</td>
                <td className="num">{n < 0 ? `+${money(-n)}` : money(n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <p className="muted small">網店營收來自 meepShop 訂單金額（含運費、已扣網店折扣；不含已取消、退貨的訂單），依下單日期計算。</p>
      <Section
        title="每日營收"
        onExport={() =>
          downloadCsv(`每日營收_${r.from}_${r.to}.csv`, [
            ["日期", "門市筆數", "門市銷售", "門市退貨", "門市淨額", "網店筆數", "網店營收", "合計"],
            ...r.daily.map((x) => [x.date, x.orders, x.sales, x.refunds, x.sales - x.refunds, x.onlineOrders, x.onlineSales, x.sales - x.refunds + x.onlineSales]),
          ])
        }
      >
        {r.daily.length === 0 ? (
          <Empty>這段期間沒有交易</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>日期</th>
                  <th className="num">門市</th>
                  <th className="num">門市退貨</th>
                  <th className="num">網店</th>
                  <th className="num">合計</th>
                  <th className="bar-col" />
                </tr>
              </thead>
              <tbody>
                {r.daily.map((x) => (
                  <tr key={x.date}>
                    <td>
                      {x.date}（{WEEKDAY[new Date(`${x.date}T12:00:00+08:00`).getUTCDay()]}）
                    </td>
                    <td className="num">
                      {money(x.sales)}
                      <div className="muted small">{x.orders} 筆</div>
                    </td>
                    <td className="num">{x.refunds ? `-${money(x.refunds)}` : "—"}</td>
                    <td className="num">
                      {on.included ? money(x.onlineSales) : "—"}
                      {on.included && <div className="muted small">{x.onlineOrders} 筆</div>}
                    </td>
                    <td className="num strong">{money(x.sales - x.refunds + (on.included ? x.onlineSales : 0))}</td>
                    <td className="bar-col">
                      <span className="bar-stack">
                        <span className="bar" style={{ width: `${(Math.max(0, x.sales - x.refunds) / maxDay) * 100}%` }} title="門市" />
                        {on.included && <span className="bar bar-online" style={{ width: `${(x.onlineSales / maxDay) * 100}%` }} title="網店" />}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <WeekdayStats r={r} />
    </>
  );
}


/** 「機能素色襯衫 橘色 共九色」→ 款式「機能素色襯衫」＋顏色「橘色」（meepShop 一個顏色一個商品的寫法） */
function splitStyle(title: string): { style: string; color: string | null } {
  const m = title.match(/^(.*?)\s+(\S+?)\s*共[一二兩三四五六七八九十\d]+色\s*$/);
  return m ? { style: m[1].trim(), color: m[2] } : { style: title.trim(), color: null };
}

type StyleFilter = "all" | "hot" | "restock" | "slow";

/**
 * 款式表現：同品相（同一款不同顏色）合成一列，看期間門市、網店各賣多少、庫存剩多少；
 * 點開比較各顏色／尺寸賣得好壞，並標出要補貨的。
 * 補貨建議：期間有賣出、而且庫存撐不過下一段同樣長的期間 → 建議補到「期間銷量」那麼多。
 */
function StyleReport({ r, initial = "all" }: { r: Report; initial?: StyleFilter }) {
  const { variants } = useData();
  const [filter, setFilter] = useState<StyleFilter>(initial);
  const [desc, setDesc] = useState(true);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(15);
  const data = useMemo(() => {
    const sold = new Map((r.variantSales ?? []).map((x) => [x.variantId, x]));
    type Row = { id: string; label: string; store: number; online: number; total: number; stock: number; restock: number };
    const m = new Map<string, { style: string; store: number; online: number; total: number; stock: number; restock: number; rows: Row[] }>();
    for (const v of variants) {
      const { style, color } = splitStyle(v.productTitle);
      const x = sold.get(v.id);
      const store = x?.store ?? 0;
      const online = x?.online ?? 0;
      const total = store + online;
      const stock = Math.max(0, v.shopStock ?? 0);
      const restock = total > 0 && stock < total ? total - stock : 0;
      const label = [color, v.options].filter(Boolean).join(" / ") || "單一規格";
      const g = m.get(style) ?? m.set(style, { style, store: 0, online: 0, total: 0, stock: 0, restock: 0, rows: [] }).get(style)!;
      g.rows.push({ id: v.id, label, store, online, total, stock, restock });
      g.store += store;
      g.online += online;
      g.total += total;
      g.stock += stock;
      g.restock += restock;
    }
    const groups = [...m.values()].map((g) => ({ ...g, rows: g.rows.sort((a, b) => b.total - a.total || b.stock - a.stock) }));
    const hotMin = Math.max(2, Math.ceil(Math.max(0, ...groups.map((g) => g.total)) * 0.3));
    return { groups, hotMin };
  }, [r, variants]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return data.groups
      .filter((g) => !t || g.style.toLowerCase().includes(t))
      .filter((g) => (filter === "hot" ? g.total >= data.hotMin : filter === "restock" ? g.restock > 0 : filter === "slow" ? g.total === 0 && g.stock > 0 : g.total > 0 || g.stock > 0))
      .sort((a, b) => (desc ? b.total - a.total || b.stock - a.stock : a.total - b.total || b.stock - a.stock));
  }, [data, filter, desc, q]);
  const sum = data.groups.reduce((a, g) => ({ store: a.store + g.store, online: a.online + g.online }), { store: 0, online: 0 });
  const count = (f: StyleFilter) => data.groups.filter((g) => (f === "hot" ? g.total >= data.hotMin : f === "restock" ? g.restock > 0 : f === "slow" ? g.total === 0 && g.stock > 0 : g.total > 0 || g.stock > 0)).length;
  const toggle = (k: string) =>
    setOpen((x) => {
      const n = new Set(x);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  return (
    <>
      <div className="kpis">
        <Kpi label="期間賣出" value={`${num(sum.store + sum.online)} 件`} hint={`門市 ${num(sum.store)}　網店 ${num(sum.online)}`} />
        <Kpi label="熱賣款式" value={`${count("hot")} 款`} hint={`期間賣 ${data.hotMin} 件以上`} />
        <Kpi label="需要補貨" value={`${count("restock")} 款`} hint="庫存撐不過下一段同樣長的期間" tone={count("restock") ? "bad" : undefined} />
        <Kpi label="期間沒賣出" value={`${count("slow")} 款`} hint="有庫存但這段期間 0 件" />
      </div>
      <Section
        title={`款式表現（${r.from} ～ ${r.to}，同款不同顏色合在一起）`}
        onExport={() =>
          downloadCsv(`款式表現_${r.from}_${r.to}.csv`, [
            ["款式", "顏色／尺寸", "門市", "網店", "合計", "目前庫存", "建議補貨"],
            ...list.flatMap((g) => [[g.style, "（合計）", g.store, g.online, g.total, g.stock, g.restock], ...g.rows.map((x) => [g.style, x.label, x.store, x.online, x.total, x.stock, x.restock])]),
          ])
        }
      >
        <div className="filters">
          <input placeholder="搜尋款式" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="chips">
            {(
              [
                ["all", "全部"],
                ["hot", "🔥 熱賣"],
                ["restock", "⚠️ 需要補貨"],
                ["slow", "沒賣出"],
              ] as const
            ).map(([k, l]) => (
              <button key={k} className={`chip ${filter === k ? "active" : ""}`} onClick={() => setFilter(k)}>
                {l} <span className="chip-count">{count(k)}</span>
              </button>
            ))}
            <span className="muted small">　排序</span>
            <button className={`chip ${desc ? "active" : ""}`} onClick={() => setDesc(true)}>
              賣最多
            </button>
            <button className={`chip ${!desc ? "active" : ""}`} onClick={() => setDesc(false)}>
              賣最少
            </button>
          </div>
        </div>
        {list.length === 0 ? (
          <Empty>沒有符合的款式</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table table-compact turnover">
              <thead>
                <tr>
                  <th>款式（點開看顏色／尺寸）</th>
                  <th className="num">門市</th>
                  <th className="num">網店</th>
                  <th className="num">合計</th>
                  <th className="num">庫存</th>
                  <th>狀態</th>
                </tr>
              </thead>
              <tbody>
                {list.slice(0, limit).map((g) => {
                  const isOpen = open.has(g.style);
                  return (
                    <Fragment key={g.style}>
                      <tr className="turn-head" onClick={() => toggle(g.style)}>
                        <td>
                          <span className="turn-caret">{isOpen ? "▾" : "▸"}</span> <strong>{g.style}</strong> <span className="muted small">{g.rows.length} 個顏色／尺寸</span>
                        </td>
                        <td className="num">{g.store}</td>
                        <td className="num">{g.online}</td>
                        <td className="num strong">{g.total}</td>
                        <td className="num">{g.stock}</td>
                        <td>
                          {g.total >= data.hotMin && <Badge tone="bad">🔥 熱賣</Badge>}
                          {g.restock > 0 && <Badge tone="warn">補 {g.restock} 件</Badge>}
                          {g.total === 0 && g.stock > 0 && <Badge>沒賣出</Badge>}
                        </td>
                      </tr>
                      {isOpen &&
                        g.rows.map((x, i) => (
                          <tr key={x.id} className="turn-sub">
                            <td>
                              　{i === 0 && x.total > 0 && g.rows.length > 1 ? "🥇 " : ""}
                              {x.label}
                            </td>
                            <td className="num">{x.store}</td>
                            <td className="num">{x.online}</td>
                            <td className="num">{x.total}</td>
                            <td className="num">{x.stock}</td>
                            <td>
                              {x.stock === 0 && x.total > 0 ? (
                                <Badge tone="bad">缺貨要補 {x.restock}</Badge>
                              ) : x.restock > 0 ? (
                                <Badge tone="warn">快賣完，補 {x.restock}</Badge>
                              ) : x.total === 0 && x.stock > 0 ? (
                                <span className="muted small">沒賣</span>
                              ) : null}
                            </td>
                          </tr>
                        ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {list.length > limit && (
          <button className="btn btn-block more-btn" onClick={() => setLimit((n) => n + 30)}>
            看更多（還有 {list.length - limit} 款）
          </button>
        )}
        <p className="muted small">
          門市＝POS 結帳（扣退貨）；網店＝meepShop 訂單（{r.online.included ? `${r.online.orders} 筆` : "沒勾「含網店銷量」"}）。同款不同顏色會合在一起（依商品名稱「XX 色 共 N 色」判斷）。建議補貨＝這段期間賣出的件數 − 目前庫存（補到能再賣一段同樣長的時間）。
        </p>
      </Section>
    </>
  );
}

/**
 * 星期平均與時段：這段期間每個星期幾有幾天，算出「平均一天」的來客數、人數、件數、營收、客單價；
 * 時段只看營業時間（設定 → 商店設定，預設 15:00～22:00），營業時間外的合成一列。
 */
function WeekdayStats({ r }: { r: Report }) {
  const { settings } = useData();
  const open = settings.openHours?.from ?? 15;
  const close = settings.openHours?.to ?? 22;
  // 期間內每個星期幾各有幾天
  const days = useMemo(() => {
    const c = new Array(7).fill(0);
    for (let t = new Date(`${r.from}T00:00:00Z`).getTime(), end = new Date(`${r.to}T00:00:00Z`).getTime(); t <= end; t += 86400_000) c[new Date(t).getUTCDay()]++;
    return c as number[];
  }, [r.from, r.to]);
  const avg = (n: number, d: number) => (d ? n / d : 0);
  const one = (n: number) => (Math.round(n * 10) / 10).toLocaleString("zh-TW");
  const order = [1, 2, 3, 4, 5, 6, 0]; // 週一到週日
  const wk = order.map((w) => r.byWeekday.find((x) => x.weekday === w) ?? { weekday: w, orders: 0, sales: 0 });
  const bestDay = [...wk].sort((a, b) => avg(b.orders, days[b.weekday]) - avg(a.orders, days[a.weekday]))[0];
  const hours = Array.from({ length: Math.max(0, close - open) }, (_, i) => open + i);
  const hourRow = (h: number) => r.byHour.find((x) => x.hour === h) ?? { hour: h, orders: 0, sales: 0, items: 0, onlineOrders: 0 };
  const outside = r.byHour.filter((x) => x.hour < open || x.hour >= close).reduce((a, x) => ({ orders: a.orders + x.orders, sales: a.sales + x.sales, items: a.items + (x.items ?? 0) }), { orders: 0, sales: 0, items: 0 });
  const totalDays = days.reduce((a, b) => a + b, 0);
  const maxHourOrders = Math.max(1, ...hours.map((h) => hourRow(h).orders));
  const wh = r.weekHour ?? [];
  const maxCell = Math.max(1, ...order.flatMap((w) => hours.map((h) => wh[w]?.[h] ?? 0)));
  const [view, setView] = useState<"week" | "hour" | "heat">("week");
  return (
    <Section title="星期與時段（門市來客）">
      <div className="segmented sub-tabs">
        <button className={view === "week" ? "active" : ""} onClick={() => setView("week")}>
          星期平均<small>週一～週日平均一天</small>
        </button>
        <button className={view === "hour" ? "active" : ""} onClick={() => setView("hour")}>
          時段<small>{`${open}:00～${close}:00 每小時`}</small>
        </button>
        <button className={view === "heat" ? "active" : ""} onClick={() => setView("heat")}>
          星期 × 時段<small>哪天幾點最多人</small>
        </button>
      </div>
      {view === "week" && (
        <>
          <div className="table-wrap">
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>星期</th>
                  <th className="num">天數</th>
                  <th className="num">平均來客（筆／天）</th>
                  <th className="num">平均人數</th>
                  <th className="num">平均件數</th>
                  <th className="num">平均營收／天</th>
                  <th className="num">客單價</th>
                  <th className="num">網店訂單／天</th>
                </tr>
              </thead>
              <tbody>
                {wk.map((w) => {
                  const d = days[w.weekday];
                  return (
                    <tr key={w.weekday} className={w === bestDay && w.orders ? "row-best" : ""}>
                      <td>
                        星期{WEEKDAY[w.weekday]}
                        {w === bestDay && w.orders > 0 && " 🔥"}
                      </td>
                      <td className="num muted">{d}</td>
                      <td className="num strong">{one(avg(w.orders, d))}</td>
                      <td className="num">{one(avg(w.guests ?? 0, d))}</td>
                      <td className="num">{one(avg(w.items ?? 0, d))}</td>
                      <td className="num">{money(Math.round(avg(w.sales, d)))}</td>
                      <td className="num">{w.orders ? money(Math.round(w.sales / w.orders)) : "—"}</td>
                      <td className="num">{one(avg(w.onlineOrders ?? 0, d))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            平均＝這段期間該星期的總數 ÷ 那個星期幾有幾天（{r.from} ～ {r.to} 共 {totalDays} 天）。「人數」是結帳時填的來客人數。
          </p>
        </>
      )}
      {view === "hour" && (
        <div className="table-wrap">
          <table className="table table-compact">
            <thead>
              <tr>
                <th>時段</th>
                <th className="num">來客（筆）</th>
                <th className="num">平均／天</th>
                <th className="num">件數</th>
                <th className="num">營收</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {hours.map((h) => {
                const x = hourRow(h);
                return (
                  <tr key={h}>
                    <td>
                      {String(h).padStart(2, "0")}:00～{String(h + 1).padStart(2, "0")}:00
                    </td>
                    <td className="num strong">{x.orders}</td>
                    <td className="num">{one(avg(x.orders, totalDays))}</td>
                    <td className="num">{x.items ?? 0}</td>
                    <td className="num">{money(x.sales)}</td>
                    <td className="bar-cell">
                      <span className="hbar" style={{ width: `${(x.orders / maxHourOrders) * 100}%` }} />
                    </td>
                  </tr>
                );
              })}
              {outside.orders > 0 && (
                <tr className="muted">
                  <td>營業時間外</td>
                  <td className="num">{outside.orders}</td>
                  <td className="num">{one(avg(outside.orders, totalDays))}</td>
                  <td className="num">{outside.items}</td>
                  <td className="num">{money(outside.sales)}</td>
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {view === "heat" && (
        <div className="matrix-wrap">
          <table className="matrix heat">
            <thead>
              <tr>
                <th />
                {hours.map((h) => (
                  <th key={h}>{h}點</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {order.map((w) => (
                <tr key={w}>
                  <th>週{WEEKDAY[w]}</th>
                  {hours.map((h) => {
                    const q = wh[w]?.[h] ?? 0;
                    return (
                      <td key={h} title={`週${WEEKDAY[w]} ${h}點：${q} 筆（平均 ${one(avg(q, days[w]))}／天）`} style={{ background: q ? `rgba(37, 99, 235, ${0.08 + (q / maxCell) * 0.6})` : undefined }}>
                        {q || ""}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">數字是這段期間的總來客筆數，顏色越深越多人；滑過去看平均一天幾筆。</p>
        </div>
      )}
    </Section>
  );
}

function ProductsTab({ r }: { r: Report }) {
  const [view, setView] = useState<"sold" | "restock" | "slow" | "broken">("sold");
  return (
    <>
      <div className="segmented sub-tabs">
        {(
          [
            ["sold", "賣出明細", "這段期間賣了什麼"],
            ["restock", "要補的貨", "快賣完、缺貨的"],
            ["slow", "滯留最久", "庫存最賣不動的"],
            ["broken", `斷碼${r.brokenSizes.length ? `（${r.brokenSizes.length}）` : ""}`, "部分顏色尺寸缺貨"],
          ] as const
        ).map(([k, l, d]) => (
          <button key={k} className={view === k ? "active" : ""} onClick={() => setView(k)}>
            {l}
            <small>{d}</small>
          </button>
        ))}
      </div>
      {view === "sold" && <StyleReport key="sold" r={r} initial="all" />}
      {view === "restock" && <StyleReport key="restock" r={r} initial="restock" />}
      {view === "slow" && <StockTab r={r} only="slow" />}
      {view === "broken" && (
        <>
      <Section title="斷碼（同一款有些顏色尺寸賣完了，依目前庫存）" onExport={() => downloadCsv(`斷碼_${todayStr()}.csv`, [["商品", "已賣完", "還有庫存", "共幾個顏色尺寸", "期間門市", "期間網店"], ...r.brokenSizes.map((b) => [b.title, b.out.join("、"), (b.inStockLabels ?? []).join("、"), b.total, b.soldStore ?? b.sold, b.soldOnline ?? 0])])}>
        {r.brokenSizes.length === 0 ? (
          <Empty>沒有斷碼的商品</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>商品</th>
                  <th>已賣完（缺貨）</th>
                  <th>還有庫存</th>
                  <th className="num">期間賣出</th>
                </tr>
              </thead>
              <tbody>
                {r.brokenSizes.map((b) => (
                  <tr key={b.productId}>
                    <td>{b.title}</td>
                    <td>
                      {b.out.map((o) => (
                        <Badge key={o} tone="bad">
                          {o}
                        </Badge>
                      ))}
                    </td>
                    <td>
                      {(b.inStockLabels ?? []).map((o) => (
                        <Badge key={o} tone="ok">
                          {o}
                        </Badge>
                      ))}
                      <div className="muted small">
                        剩 {b.inStock} 個，共 {b.total} 個顏色尺寸
                      </div>
                    </td>
                    <td className="num">
                      {b.sold}
                      <div className="muted small">
                        門市 {b.soldStore ?? b.sold}／網店 {b.soldOnline ?? 0}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
        </>
      )}
    </>
  );
}


/** 庫存面（不受日期影響）：周轉天數、補貨、即將到期 — 用即時資料在前端算。 */
function StockTab({ r, only }: { r: Report; only: "slow" | "reorder" }) {
  const { variants, settings } = useData();
  // 銷量跟著上方選的期間（本月、本週、自訂）；可賣天數 = 庫存 ÷（期間銷量 ÷ 期間天數）
  const periodDays = Math.max(1, Math.round((new Date(`${r.to}T00:00:00Z`).getTime() - new Date(`${r.from}T00:00:00Z`).getTime()) / 86400_000) + 1);
  const sold = useMemo(() => new Map((r.variantSales ?? []).map((x) => [x.variantId, x])), [r]);
  const rows = useMemo(
    () =>
      variants
        .filter((v) => (v.shopStock ?? 0) > 0)
        .map((v) => {
          const x = sold.get(v.id);
          const store = x?.store ?? 0;
          const online = x?.online ?? 0;
          const perDay = (store + online) / periodDays;
          return { v, store, online, perDay, daysOfStock: perDay > 0 ? Math.round((v.shopStock ?? 0) / perDay) : null, lastSold: daysSince(v.lastSoldAt) };
        }),
    [variants, sold, periodDays]
  );
  // 同一款商品的各顏色尺寸合在一起
  const [openP, setOpenP] = useState<Set<string>>(new Set());
  const [slowLimit, setSlowLimit] = useState(15);
  const toggleP = (id: string) =>
    setOpenP((x) => {
      const n = new Set(x);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const slowGroups = useMemo(() => {
    const m = new Map<string, { productId: string; title: string; stock: number; store: number; online: number; rows: typeof rows; lastSold: number | null }>();
    for (const x of rows) {
      const g = m.get(x.v.productId) ?? m.set(x.v.productId, { productId: x.v.productId, title: x.v.productTitle, stock: 0, store: 0, online: 0, rows: [], lastSold: null }).get(x.v.productId)!;
      g.stock += x.v.shopStock ?? 0;
      g.store += x.store;
      g.online += x.online;
      g.rows.push(x);
      if (x.lastSold != null) g.lastSold = g.lastSold == null ? x.lastSold : Math.min(g.lastSold, x.lastSold);
    }
    return [...m.values()]
      .map((g) => {
        const perDay = (g.store + g.online) / periodDays;
        return { ...g, rows: [...g.rows].sort((a, b) => (b.daysOfStock ?? 99999) - (a.daysOfStock ?? 99999)), days: perDay > 0 ? Math.round(g.stock / perDay) : null };
      })
      .sort((a, b) => (b.days ?? 99999) - (a.days ?? 99999) || b.stock - a.stock)
      .slice(0, 150);
  }, [rows, periodDays]);
  const reorder = variants.filter((v) => (v.reorderQty ?? 0) > 0).sort((a, b) => (b.reorderQty ?? 0) - (a.reorderQty ?? 0));
  const limit = todayStr(new Date(Date.now() + (settings.expiryDays ?? 30) * 86400_000));
  const expiring = variants.flatMap((v) => (v.batches ?? []).filter((b) => b.exp && b.exp <= limit).map((b) => ({ v, b }))).sort((a, b) => a.b.exp!.localeCompare(b.b.exp!));
  return (
    <>
      {only === "slow" && (
      <Section
        title="滯留最久（庫存最賣不動，同款各顏色尺寸合在一起）"
        onExport={() =>
          downloadCsv(`周轉天數_${todayStr()}.csv`, [
            ["商品", "規格", "庫存", `門市（${r.from}~${r.to}）`, "網店（期間）", "合計", "可賣天數", "最後賣出(天前)"],
            ...slowGroups.flatMap((g) => [
              [g.title, "（全部）", g.stock, g.store, g.online, g.store + g.online, g.days ?? "期間無銷售", g.lastSold ?? ">120"],
              ...g.rows.map((x) => [g.title, x.v.options, x.v.shopStock ?? 0, x.store, x.online, x.store + x.online, x.daysOfStock ?? "期間無銷售", x.lastSold ?? ">120"]),
            ]),
          ])
        }
      >
        <div className="table-wrap">
          <table className="table table-compact turnover">
            <thead>
              <tr>
                <th>商品／規格</th>
                <th className="num">庫存</th>
                <th className="num">門市（期間）</th>
                <th className="num">網店（期間）</th>
                <th className="num">可賣天數</th>
                <th>最後賣出</th>
              </tr>
            </thead>
            <tbody>
              {slowGroups.slice(0, slowLimit).map((g) => {
                const isOpen = openP.has(g.productId);
                return (
                  <Fragment key={g.productId}>
                    <tr className="turn-head" onClick={() => toggleP(g.productId)}>
                      <td>
                        <span className="turn-caret">{isOpen ? "▾" : "▸"}</span> <strong>{g.title}</strong> <span className="muted small">{g.rows.length} 個規格</span>
                      </td>
                      <td className="num strong">{g.stock}</td>
                      <td className="num">{g.store}</td>
                      <td className="num">{g.online}</td>
                      <td className="num">{g.days == null ? <span className="error">無銷售</span> : `${g.days} 天`}</td>
                      <td>{g.lastSold == null ? "120 天以上" : `${g.lastSold} 天前`}</td>
                    </tr>
                    {isOpen &&
                      g.rows.map((x) => (
                        <tr key={x.v.id} className="turn-sub">
                          <td>　{x.v.options || "單一規格"}</td>
                          <td className="num">{x.v.shopStock}</td>
                          <td className="num">{x.store}</td>
                          <td className="num">{x.online}</td>
                          <td className="num">{x.daysOfStock == null ? <span className="error">無銷售</span> : `${x.daysOfStock} 天`}</td>
                          <td>{x.lastSold == null ? "120 天以上" : `${x.lastSold} 天前`}</td>
                        </tr>
                      ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {slowGroups.length > slowLimit && (
          <button className="btn btn-block more-btn" onClick={() => setSlowLimit((n) => n + 30)}>
            看更多（還有 {slowGroups.length - slowLimit} 款）
          </button>
        )}
        <p className="muted small">
          點商品展開各顏色尺寸。門市、網店銷量是上方選的期間（{r.from} ～ {r.to}，{periodDays} 天）；可賣天數＝庫存 ÷ 期間日均銷量（門市＋網店）。{!r.online.included && "（沒勾「含網店銷量」，網店欄會是 0）"}
        </p>
      </Section>
      )}
      {only === "reorder" && (
      <Section title="建議補貨" onExport={() => downloadCsv(`建議補貨_${todayStr()}.csv`, [["商品", "儲位", "庫存", "安全庫存", "建議補貨"], ...reorder.map((v) => [variantName(v), v.location, v.shopStock, v.safety, v.reorderQty])])}>
        {reorder.length === 0 ? (
          <Empty>目前不需要補貨</Empty>
        ) : (
          <table className="table table-compact">
            <tbody>
              {reorder.slice(0, 50).map((v) => (
                <tr key={v.id}>
                  <td>{variantName(v)}</td>
                  <td>{v.location || "—"}</td>
                  <td className="num">庫存 {v.shopStock}</td>
                  <td className="num strong">補 {v.reorderQty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      )}
      {only === "reorder" && expiring.length > 0 && (
        <Section title={`即將到期批次（${settings.expiryDays ?? 30} 天內）`}>
          <table className="table table-compact">
            <tbody>
              {expiring.map(({ v, b }) => (
                <tr key={`${v.id}-${b.id}`}>
                  <td>{b.exp}</td>
                  <td>{variantName(v)}</td>
                  <td>{b.lot || "—"}</td>
                  <td className="num">{b.qty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </>
  );
}

function MembersTab({ r }: { r: Report }) {
  const m = r.members;
  return (
    <>
      <div className="kpis">
        <Kpi label="會員消費佔比" value={pct(m.memberShare)} hint={`會員 ${money(m.memberSales)}／${m.memberOrders} 筆`} />
        <Kpi label="非會員交易" value={`${m.walkInOrders} 筆`} />
        <Kpi label="消費會員數" value={num(m.shoppers)} hint={`新客 ${m.newMembers}、舊客 ${m.returning}`} />
        <Kpi label="期間內回購率" value={pct(m.repeatRate)} hint={`${m.repeatInRange} 位買了 2 次以上`} />
        <Kpi label="購物金" value={`用 ${num(m.rewardUsed)}／發 ${num(m.rewardEarned)}`} hint="門市折抵與回饋（點）" />
      </div>
      <p className="muted small">新客 = 這段期間之前沒有門市消費紀錄的會員。購物金餘額與到期以 meepShop 為準。</p>
      <Section title="消費最多的會員" onExport={() => downloadCsv(`會員排行_${r.from}_${r.to}.csv`, [["會員", "筆數", "金額", "常買尺寸"], ...m.top.map((x) => [x.name, x.orders, x.sales, x.favSize])])}>
        {m.top.length === 0 ? (
          <Empty>這段期間沒有會員消費</Empty>
        ) : (
          <table className="table table-compact">
            <thead>
              <tr>
                <th>會員</th>
                <th className="num">筆數</th>
                <th className="num">金額</th>
                <th>常買尺寸</th>
              </tr>
            </thead>
            <tbody>
              {m.top.map((x) => (
                <tr key={x.id}>
                  <td>{x.name}</td>
                  <td className="num">{x.orders}</td>
                  <td className="num">{money(x.sales)}</td>
                  <td>{x.favSize ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </>
  );
}

function PaymentsTab({ r }: { r: Report }) {
  const total = r.payments.reduce((s, p) => s + p.net, 0) || 1;
  const inv = r.invoices;
  const TYPE: Record<string, string> = { print: "紙本", mobile: "手機條碼", taxId: "統編", donate: "捐贈" };
  return (
    <>
      <Section title="付款方式" onExport={() => downloadCsv(`付款方式_${r.from}_${r.to}.csv`, [["方式", "收款", "退款", "淨額", "筆數"], ...r.payments.map((p) => [PAY_NAME[p.method] ?? p.method, p.sales, p.refunds, p.net, p.count])])}>
        <table className="table table-compact">
          <thead>
            <tr>
              <th>方式</th>
              <th className="num">收款</th>
              <th className="num">退款</th>
              <th className="num">淨額</th>
              <th className="num">佔比</th>
              <th className="bar-col" />
            </tr>
          </thead>
          <tbody>
            {r.payments.map((p) => (
              <tr key={p.method}>
                <td>{PAY_NAME[p.method] ?? p.method}</td>
                <td className="num">{money(p.sales)}</td>
                <td className="num">{p.refunds ? `-${money(p.refunds)}` : "—"}</td>
                <td className="num strong">{money(p.net)}</td>
                <td className="num">{pct(p.net / total)}</td>
                <td className="bar-col">
                  <span className="bar" style={{ width: `${Math.max(0, p.net / total) * 100}%` }} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">「換貨抵用」是退回商品折抵新單的金額，不是實際收款。</p>
      </Section>
      <Section title="電子發票">
        <div className="kpis">
          <Kpi label="已開立" value={`${inv.issued} 張`} hint={`金額 ${money(inv.amount)}`} />
          <Kpi label="已作廢" value={`${inv.voided} 張`} />
          <Kpi label="開立失敗" value={`${inv.failed} 張`} tone={inv.failed ? "bad" : undefined} hint="可在交易瀏覽重開" />
          <Kpi label="待開折讓" value={`${inv.needAllowance} 張`} tone={inv.needAllowance ? "bad" : undefined} hint="部分退貨，請到綠界後台開" />
        </div>
        <p className="muted small">
          載具：{Object.entries(inv.byType).map(([k, n]) => `${TYPE[k] ?? k} ${n}`).join("、") || "—"}。報稅以綠界後台的發票明細為準。
        </p>
      </Section>
    </>
  );
}

function StaffTab({ r }: { r: Report }) {
  return (
    <Section
      title="員工銷售業績"
      onExport={() => downloadCsv(`員工業績_${r.from}_${r.to}.csv`, [["員工", "筆數", "件數", "銷售", "退貨", "淨額", "客單價", "抽成%", "抽成"], ...r.staff.map((s) => [s.name, s.orders, s.items, s.sales, s.refunds, s.net, s.avgTicket, s.commissionPct, s.commission])])}
    >
      {r.staff.length === 0 ? (
        <Empty>這段期間沒有交易</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>員工</th>
                <th className="num">筆數</th>
                <th className="num">件數</th>
                <th className="num">淨額</th>
                <th className="num">客單價</th>
                <th className="num">抽成</th>
              </tr>
            </thead>
            <tbody>
              {r.staff.map((s) => (
                <tr key={s.uid}>
                  <td>{s.name}</td>
                  <td className="num">{s.orders}</td>
                  <td className="num">{s.items}</td>
                  <td className="num strong">
                    {money(s.net)}
                    {s.refunds > 0 && <div className="muted small">退 {money(s.refunds)}</div>}
                  </td>
                  <td className="num">{money(s.avgTicket)}</td>
                  <td className="num">
                    {money(s.commission)}
                    <div className="muted small">{s.commissionPct}%</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">業績算在結帳的收銀員；退貨扣在辦理退貨的人。抽成比例在「設定 → 員工抽成」調整。出勤工時請看「打卡」頁。</p>
    </Section>
  );
}

function ProfitTab({ r }: { r: Report }) {
  const p = r.profit!;
  const fees = p.fees ?? [];
  const feeTotal = p.feeTotal ?? 0;
  const actual = p.actual ?? p.net;
  const opex = p.opex ?? p.expenses;
  const people = p.people ?? [];
  const opexTotal = p.opexTotal ?? p.expenseTotal;
  const peopleTotal = p.peopleTotal ?? 0;
  const feeName = (m: string) => (m === "online" ? "網店金流" : PAY_NAME[m] ?? m);
  const Row = ({ label, value, cls = "", minus = false }: { label: ReactNode; value: number; cls?: string; minus?: boolean }) => (
    <tr className={cls}>
      <td>{label}</td>
      <td className="num">{minus ? `−${money(value)}` : money(value)}</td>
    </tr>
  );
  const csv = () =>
    downloadCsv(`三階損益_${r.from}_${r.to}.csv`, [
      ["項目", "金額"],
      ["當期銷售總額", p.net],
      ...fees.map((f) => [`金流手續費：${feeName(f.method)} ${money(f.base)} × ${f.pct}%`, -f.fee]),
      ["【實際總收入】", actual],
      ["已銷商品總成本", -p.cogs],
      ["【營業毛利】", p.grossProfit],
      ...opex.map((e) => [`營業雜支：${e.category}`, -e.amount]),
      ...people.map((e) => [`人事薪資與老闆提款：${e.category}`, -e.amount]),
      ["【當期淨收入】", p.netProfit],
    ]);
  return (
    <>
      <div className="kpis">
        <Kpi label="實際總收入" value={money(actual)} hint={`銷售 ${money(p.net)} − 手續費 ${money(feeTotal)}`} />
        <Kpi label="營業毛利" value={money(p.grossProfit)} hint={`毛利率 ${pct(p.grossMargin)}`} />
        <Kpi label="營運總開銷" value={money(opexTotal + peopleTotal)} />
        <Kpi label="當期淨收入" value={money(p.netProfit)} tone={p.netProfit < 0 ? "bad" : "ok"} hint={p.netProfit > 0 ? "店鋪有真正賺錢" : "這段期間沒有賺錢"} />
      </div>
      <Section title="三階損益" onExport={csv}>
        <table className="table table-compact pl3">
          <tbody>
            <Row label="當期銷售總額（顧客付的金額，扣退貨）" value={p.net} />
            {p.onlineIncluded && (
              <>
                <tr className="sub">
                  <td>門市 {money(p.storeNet ?? 0)}　網店 {money(p.onlineSales ?? 0)}（含運費 {money(p.onlineShipping ?? 0)}）</td>
                  <td />
                </tr>
              </>
            )}
            {fees.length ? (
              fees.map((f) => <Row key={f.method} cls="minus" minus label={`➖ 金流手續費：${feeName(f.method)}（${money(f.base)} × ${f.pct}%）`} value={f.fee} />)
            ) : (
              <Row cls="minus" minus label="➖ 金流手續費（沒有設定手續費 %）" value={0} />
            )}
            <Row cls="tier" label="＝ 【實際總收入】" value={actual} />
            <Row cls="minus" minus label="➖ 已銷商品總成本（賣出商品的成本 × 數量）" value={p.cogs} />
            {p.onlineIncluded && (
              <tr className="sub">
                <td>門市 {money(p.storeCogs ?? 0)}　網店 {money(p.onlineCogs ?? 0)}</td>
                <td />
              </tr>
            )}
            <Row cls="tier" label={<>＝ 【營業毛利】<span className="muted small">　毛利率 {pct(p.grossMargin)}</span></>} value={p.grossProfit} />
            <Row cls="minus" minus label="➖ 營業雜支（店租、水電、包材、行銷…）" value={opexTotal} />
            {opex.map((e) => (
              <tr key={e.category} className="sub">
                <td>{e.category}</td>
                <td className="num">−{money(e.amount)}</td>
              </tr>
            ))}
            <Row cls="minus" minus label="➖ 人事薪資與老闆提款" value={peopleTotal} />
            {people.map((e) => (
              <tr key={e.category} className="sub">
                <td>{e.category}</td>
                <td className="num">−{money(e.amount)}</td>
              </tr>
            ))}
            <Row cls={`tier final ${p.netProfit < 0 ? "bad" : ""}`} label="＝ 【當期淨收入】" value={p.netProfit} />
          </tbody>
        </table>
        <p className="muted small">
          手續費 % 在「設定 → 金流管理 → 付款方式」調整（LINE Pay 預設 5%）；開支在「報表 → 開支」登記，哪些分類算人事／老闆提款在「設定 → 抽成與開支」勾選。
          {p.purchaseTotal ? `本期「進貨」開支 ${money(p.purchaseTotal)} 沒有扣（已經算在已銷商品總成本，避免重複扣）。` : ""}
          {p.noCostItems ? `有 ${p.noCostItems} 件商品沒有成本（例：用「新品」結帳的），以 0 計。` : ""}
        </p>
      </Section>
    </>
  );
}

interface AuditLog {
  id: string;
  action: string;
  byName: string;
  role: string;
  detail: Record<string, unknown>;
  at: Timestamp | null;
}
const ACTION: Record<string, string> = {
  "pos.void": "整單退款",
  "pos.voidNoRefund": "作廢（不退款）",
  "pos.grantReward": "補購物禮金",
  "pos.refund": "退貨",
  "pos.discount": "改價／折扣",
  "shift.close": "日結交班",
  "drawer.in": "錢櫃存入",
  "drawer.out": "錢櫃提出",
  "staff.role": "改員工角色",
  "staff.enable": "啟用員工",
  "staff.disable": "停用員工",
  "staff.invite": "邀請員工",
  "settings.meepshopKey": "更換 meepShop 金鑰",
  "movement.retry": "重送庫存同步",
  "movement.confirm": "確認庫存已套用",
  "movement.dismiss": "標記庫存已處理",
  "stocktake.apply": "套用盤點",
  "attendance.fix": "修正打卡",
  "attendance.add": "補登打卡",
};

function AuditTab() {
  const [list, setList] = useState<AuditLog[]>([]);
  const [filter, setFilter] = useState("");
  useEffect(() => onSnapshot(query(collection(db, "auditLogs"), orderBy("at", "desc"), limit(500)), (s) => setList(s.docs.map((d) => ({ id: d.id, ...d.data() }) as AuditLog))), []);
  const rows = list.filter((l) => !filter || l.action === filter);
  const summary = (l: AuditLog) => {
    const d = l.detail as Record<string, unknown>;
    if (d.orderNo) return `${d.orderNo}${d.amount != null ? ` ${money(d.amount as number)}` : ""}${d.reason ? `（${d.reason}）` : ""}`;
    if (l.action === "shift.close") return `應有 ${money(d.expectedCash as number)}、實點 ${money(d.countedCash as number)}、差額 ${money(d.diff as number)}`;
    if (l.action.startsWith("drawer.")) return `${money(d.amount as number)} ${d.note ?? ""}${d.expenseCategory ? `（開支：${d.expenseCategory}）` : ""}`;
    if (l.action.startsWith("staff.")) return `${d.name ?? d.email ?? ""} ${d.from ? `${d.from} → ${d.to}` : d.role ?? ""}`;
    return Object.entries(d)
      .filter(([, v]) => typeof v !== "object")
      .map(([k, v]) => `${k}: ${v}`)
      .join("、");
  };
  return (
    <Section title="操作紀錄（最近 500 筆）" onExport={() => downloadCsv(`操作紀錄_${todayStr()}.csv`, [["時間", "人員", "動作", "內容"], ...rows.map((l) => [fmtTime(l.at), l.byName, ACTION[l.action] ?? l.action, summary(l)])])}>
      <div className="filters">
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">全部動作</option>
          {Object.entries(ACTION).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {rows.length === 0 ? (
        <Empty>沒有紀錄</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table table-compact">
            <tbody>
              {rows.map((l) => (
                <Fragment key={l.id}>
                  <tr>
                    <td>{fmtTime(l.at)}</td>
                    <td>{l.byName}</td>
                    <td>{ACTION[l.action] ?? l.action}</td>
                    <td className="small">{summary(l)}</td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">紀錄只能新增、不能修改或刪除。庫存異動的詳細紀錄在「異動紀錄」頁。</p>
    </Section>
  );
}
