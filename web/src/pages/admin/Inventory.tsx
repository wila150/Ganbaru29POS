import { collection, doc, limit, onSnapshot, orderBy, query, setDoc, where } from "firebase/firestore";
import { useEffect, useMemo, useState } from "react";
import { QrImg } from "../../components/QrImg";
import { VariantMatrix } from "../../components/VariantMatrix";
import { ProductInfo } from "../../components/ProductInfo";
import { useAuth } from "../../auth";
import { Badge, Empty, Modal, SyncBadge, useAction } from "../../components/ui";
import { daysSince, DEFAULT_SLOW, isSlow, stockAge, stockState, useData, variantName, type SlowRule } from "../../data";
import { call, db } from "../../firebase";
import { searchVariants } from "../../lib/lookup";
import { useDeviceLocation } from "../../lib/location";
import { atLeast, fmtTime, MOVE_LABEL, todayStr } from "../../lib/util";
import type { Movement, Variant } from "../../types";

type Filter = "all" | "low" | "out" | "expiring" | "slow" | "failed" | "hot" | "unlisted";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "low", label: "低庫存" },
  { key: "out", label: "缺貨" },
  { key: "expiring", label: "即將到期" },
  { key: "hot", label: "熱銷" },
  { key: "slow", label: "滯銷" },
  { key: "failed", label: "同步失敗" },
  { key: "unlisted", label: "官網下架" },
];
type Sort = "name" | "sales" | "lastSold" | "age" | "stock";
const SORTS: { key: Sort; label: string }[] = [
  { key: "name", label: "名稱" },
  { key: "sales", label: "近 30 天銷量（多→少）" },
  { key: "lastSold", label: "最久沒賣出" },
  { key: "age", label: "庫存放最久" },
  { key: "stock", label: "庫存（多→少）" },
];

const STATE_BADGE = {
  out: <Badge tone="bad">缺貨</Badge>,
  low: <Badge tone="warn">低庫存</Badge>,
  expiring: <Badge tone="warn">即將到期</Badge>,
  ok: <Badge tone="ok">正常</Badge>,
};

export function LastSold({ v, slowDays = DEFAULT_SLOW.days }: { v: Variant; slowDays?: number }) {
  if (!v.statsAt) return <span className="muted">—</span>;
  const d = daysSince(v.lastSoldAt);
  if (d === null) return <span className="error">120 天以上</span>;
  return <span className={d >= slowDays ? "error" : ""}>{d === 0 ? "今天" : `${d} 天前`}</span>;
}

export function AgeCell({ v }: { v: Variant }) {
  const a = stockAge(v);
  if (!a) return <span className="muted">—</span>;
  return (
    <span title={a.basis === "batch" ? "最早一批進貨距今" : "沒有進貨批次紀錄，從 meepShop 上架日起算"}>
      {a.days} 天{a.basis === "listed" && <small className="muted">（上架）</small>}
    </span>
  );
}

export function Inventory() {
  const { variants, settings, locStock } = useData();
  const { profile } = useAuth();
  const isOwner = atLeast(profile?.role, "owner");
  const { multi, locationId, name: locName } = useDeviceLocation();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("name");
  const [failedIds, setFailedIds] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Variant | null>(null);
  const [byLoc, setByLoc] = useState(false);
  const [bulkLoc, setBulkLoc] = useState(false);
  const { busy, run } = useAction();
  const expiryDays = settings.expiryDays ?? 30;
  const slowRule: SlowRule = { ...DEFAULT_SLOW, ...(settings.slowRule ?? {}) };
  const [slowEdit, setSlowEdit] = useState(false);
  const hotMin = settings.hotRule?.sales30 ?? 5;
  const isHot = (v: Variant) => (v.sales30 ?? 0) >= hotMin;

  useEffect(
    () =>
      onSnapshot(query(collection(db, "movements"), where("status", "in", ["failed", "unknown"]), limit(500)), (s) => setFailedIds(new Set(s.docs.map((d) => d.data().variantId)))),
    []
  );

  const rows = useMemo(() => {
    let list = searchVariants(variants, q);
    if (filter === "failed") list = list.filter((v) => failedIds.has(v.id));
    else if (filter === "slow") list = list.filter((v) => isSlow(v, slowRule));
    else if (filter === "hot") list = list.filter(isHot);
    else if (filter === "unlisted") list = list.filter((v) => v.productStatus === "NOT_LISTED");
    else if (filter !== "all") list = list.filter((v) => stockState(v, expiryDays) === filter);
    const byName = (a: Variant, b: Variant) => a.productTitle.localeCompare(b.productTitle, "zh-Hant") || a.variantIndex - b.variantIndex;
    const lastSoldDays = (v: Variant) => (v.lastSoldAt ? daysSince(v.lastSoldAt)! : 9999);
    const cmp: Record<Sort, (a: Variant, b: Variant) => number> = {
      name: byName,
      sales: (a, b) => (b.sales30 ?? 0) - (a.sales30 ?? 0) || byName(a, b),
      lastSold: (a, b) => lastSoldDays(b) - lastSoldDays(a) || (b.shopStock ?? 0) - (a.shopStock ?? 0),
      age: (a, b) => (stockAge(b)?.days ?? -1) - (stockAge(a)?.days ?? -1) || byName(a, b),
      stock: (a, b) => (b.shopStock ?? 0) - (a.shopStock ?? 0) || byName(a, b),
    };
    return [...list].sort(cmp[sort]);
  }, [variants, q, filter, sort, failedIds, expiryDays, slowRule.days, slowRule.newDays, hotMin]);

  const counts = useMemo(() => {
    const c = { all: variants.length, low: 0, out: 0, expiring: 0, slow: 0, failed: 0, hot: 0, unlisted: 0 };
    for (const v of variants) {
      const s = stockState(v, expiryDays);
      if (s !== "ok") c[s]++;
      if (isSlow(v, slowRule)) c.slow++;
      if ((v.sales30 ?? 0) >= hotMin) c.hot++;
      if (v.productStatus === "NOT_LISTED") c.unlisted++;
      if (failedIds.has(v.id)) c.failed++;
    }
    return c;
  }, [variants, failedIds, expiryDays, slowRule.days, slowRule.newDays, hotMin]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>庫存查詢</h1>
          <div className="muted small">
            銷售統計更新於 {fmtTime(settings.statsAt)}（每天 9:00 自動更新，含門市與網店）
            {settings.statsOnlineError && <span className="error">　網店訂單讀取失敗：{settings.statsOnlineError}</span>}
          </div>
        </div>
        {atLeast(profile?.role, "manager") && (
          <button className="btn" disabled={busy} onClick={() => run(() => call("refreshStats"), "銷售統計已更新")}>
            {busy ? "計算中（會讀取網店訂單）…" : "更新銷售統計"}
          </button>
        )}
      </div>
      <div className="filters no-print">
        <input className="search grow" placeholder="搜尋名稱、商品編號、條碼、儲位" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: "1 1 260px", marginBottom: 0 }} />
        <button className={`btn ${byLoc ? "btn-primary" : ""}`} onClick={() => setByLoc(!byLoc)} title="依存放位置分區列出，新員工找貨用">
          📍 依儲位分類
        </button>
        {atLeast(profile?.role, "manager") && (
          <button className="btn" onClick={() => setBulkLoc(true)} title="一次勾選多個商品放到同一個儲位">
            📦 批次分配儲位
          </button>
        )}
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="排序">
          {SORTS.map((x) => (
            <option key={x.key} value={x.key}>
              排序：{x.label}
            </option>
          ))}
        </select>
      </div>
      <div className="chips no-print">
        {FILTERS.map((f) => (
          <button key={f.key} className={`chip ${filter === f.key ? "active" : ""}`} onClick={() => setFilter(f.key)}>
            {f.key === "slow" ? `滯銷（${slowRule.days} 天沒賣）` : f.key === "hot" ? `🔥 熱銷（30 天賣 ≥ ${hotMin}）` : f.label} <span className="chip-count">{counts[f.key]}</span>
          </button>
        ))}
        {isOwner && (
          <button className="link-btn small" onClick={() => setSlowEdit(!slowEdit)}>
            熱銷／滯銷條件
          </button>
        )}
      </div>
      {slowEdit && <SlowRuleEditor rule={slowRule} hotMin={hotMin} onClose={() => setSlowEdit(false)} />}
      {rows.length === 0 ? (
        <Empty>沒有符合的商品</Empty>
      ) : byLoc ? (
        <LocationView rows={rows} onOpen={setOpen} />
      ) : (
        <div className="table-wrap">
          <table className="table table-click">
            <thead>
              <tr>
                <th>商品（規格）</th>
                <th>儲位</th>
                <th className="num">{multi ? "總庫存" : "庫存"}</th>
                {multi && <th className="num">{locName}</th>}
                <th className="num">近 30 天銷量</th>
                <th>最後賣出</th>
                <th>庫齡</th>
                <th className="num">安全庫存</th>
                <th className="num">建議補貨</th>
                <th>狀態</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 500).map((v) => (
                <tr key={v.id} onClick={() => setOpen(v)}>
                  <td>
                    <div>{v.productTitle}</div>
                    <small className="muted">
                      {v.options || "單一規格"} {v.sku && `· ${v.sku}`}
                    </small>
                  </td>
                  <td>{v.location || "—"}</td>
                  <td className="num strong">{v.shopStock ?? "—"}</td>
                  {multi && <td className="num">{locStock.get(v.id)?.[locationId ?? ""] ?? 0}</td>}
                  <td className="num">
                    {v.statsAt ? (
                      <span title={`門市 ${v.sales30Store ?? 0}、網店 ${v.sales30Online ?? 0}`}>
                        {v.sales30 ?? 0}
                        <small className="muted d-block">
                          門市 {v.sales30Store ?? 0}／網店 {v.sales30Online ?? 0}
                        </small>
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    <LastSold v={v} slowDays={slowRule.days} />
                  </td>
                  <td>
                    <AgeCell v={v} />
                  </td>
                  <td className="num">{v.safety || "—"}</td>
                  <td className="num">{v.reorderQty ? v.reorderQty : "—"}</td>
                  <td>
                    {STATE_BADGE[stockState(v, expiryDays)]}
                    {isSlow(v, slowRule) && <Badge tone="warn">滯銷</Badge>}
                    {isHot(v) && <Badge tone="bad">🔥 熱銷</Badge>}
                    {v.productStatus === "NOT_LISTED" && <Badge>官網下架</Badge>}
                    {failedIds.has(v.id) && <Badge tone="bad">同步失敗</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 500 && <p className="muted center">只顯示前 500 筆，請用搜尋縮小範圍</p>}
        </div>
      )}
      {open && <VariantDetail variant={open} onClose={() => setOpen(null)} />}
      {bulkLoc && <BulkLocation onClose={() => setBulkLoc(false)} />}
    </div>
  );
}

/** 預設儲位 A1～A10；已在用的其他儲位也會列出 */
const DEFAULT_BINS = Array.from({ length: 10 }, (_, i) => `A${i + 1}`);

/** 批次分配儲位：選一個儲位 → 勾多個商品（整款所有規格）→ 一次存 */
function BulkLocation({ onClose }: { onClose: () => void }) {
  const { variants } = useData();
  const { profile } = useAuth();
  const isOwner = atLeast(profile?.role, "owner");
  const [bin, setBin] = useState("A1");
  const [custom, setCustom] = useState("");
  const [q, setQ] = useState("");
  const [onlyUnset, setOnlyUnset] = useState(true);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { busy, run } = useAction();

  const products = useMemo(() => {
    const m = new Map<string, Variant[]>();
    for (const v of searchVariants(variants, q)) m.set(v.productId, [...(m.get(v.productId) ?? []), v]);
    return [...m.values()]
      .map((vs) => {
        const locs = [...new Set(vs.map((v) => v.location?.trim() || ""))];
        return { id: vs[0].productId, title: vs[0].productTitle, img: vs[0].thumbUrl || vs[0].imageUrl, ids: vs.map((v) => v.id), locs };
      })
      .filter((p) => !onlyUnset || p.locs.includes(""))
      .sort((a, b) => a.title.localeCompare(b.title, "zh-Hant"));
  }, [variants, q, onlyUnset]);

  const bins = useMemo(() => {
    const used = new Set(variants.map((v) => v.location?.trim()).filter(Boolean) as string[]);
    return [...new Set([...DEFAULT_BINS, ...used])].sort(natural);
  }, [variants]);
  const binCount = useMemo(() => {
    const c = new Map<string, number>();
    const seen = new Set<string>();
    for (const v of variants) {
      const l = v.location?.trim();
      if (!l || seen.has(`${v.productId}|${l}`)) continue;
      seen.add(`${v.productId}|${l}`);
      c.set(l, (c.get(l) ?? 0) + 1);
    }
    return c;
  }, [variants]);

  const target = (custom.trim() || bin).slice(0, 40);
  const [delOpen, setDelOpen] = useState(false);
  const [delTyped, setDelTyped] = useState("");
  const [clearOpen, setClearOpen] = useState(false);
  const [clearTyped, setClearTyped] = useState("");
  const allSet = useMemo(() => variants.filter((v) => v.location?.trim()), [variants]);
  const clearAll = () =>
    run(async () => {
      // 先下載備份（商品、規格、原本儲位），萬一要還原
      const csv = "\ufeff規格ID,商品,規格,儲位\n" + allSet.map((v) => [v.id, v.productTitle, v.options || "", v.location].map((x) => `"${String(x).replace(/"/g, '""')}"`).join(",")).join("\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      a.download = `儲位備份_${todayStr()}.csv`;
      a.click();
      const ids = allSet.map((v) => v.id);
      for (let i = 0; i < ids.length; i += 500) await call("updateVariantMeta", { variantIds: ids.slice(i, i + 500), patch: { location: "" } });
      setClearOpen(false);
      setClearTyped("");
      setBin("A1");
    }, "已清空全部儲位（備份已下載）");
  const binVariantIds = useMemo(() => variants.filter((v) => v.location?.trim() === bin).map((v) => v.id), [variants, bin]);
  const removeBin = () =>
    run(async () => {
      for (let i = 0; i < binVariantIds.length; i += 500) await call("updateVariantMeta", { variantIds: binVariantIds.slice(i, i + 500), patch: { location: "" } });
      setDelOpen(false);
      setDelTyped("");
      if (!DEFAULT_BINS.includes(bin)) setBin("A1");
    }, `已刪除儲位 ${bin}，裡面的商品改回未設定`);
  const shown = products.slice(0, 300);
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allShown = shown.length > 0 && shown.every((p) => picked.has(p.id));
  const toggleAll = () =>
    setPicked((s) => {
      const n = new Set(s);
      shown.forEach((p) => (allShown ? n.delete(p.id) : n.add(p.id)));
      return n;
    });
  const pickedIds = useMemo(() => {
    const byP = new Map<string, string[]>();
    for (const v of variants) if (picked.has(v.productId)) byP.set(v.productId, [...(byP.get(v.productId) ?? []), v.id]);
    return [...byP.values()].flat();
  }, [variants, picked]);

  const save = () =>
    run(async () => {
      for (let i = 0; i < pickedIds.length; i += 500) await call("updateVariantMeta", { variantIds: pickedIds.slice(i, i + 500), patch: { location: target } });
      setPicked(new Set());
    }, `已把 ${picked.size} 款商品放到 ${target}`);

  return (
    <Modal
      title="📦 批次分配儲位"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="muted small grow">
            已勾 {picked.size} 款（{pickedIds.length} 個規格）
          </span>
          <button className="btn" onClick={onClose}>
            關閉
          </button>
          <button className="btn btn-primary" disabled={busy || !picked.size || !target} onClick={save}>
            {busy ? "儲存中…" : `放到 ${target}`}
          </button>
        </>
      }
    >
      <p className="muted small">① 點選儲位 ② 勾商品（整款所有規格一起放）③ 按「放到」。存完可以換下一個儲位繼續勾。</p>
      <div className="chips">
        {bins.map((b) => (
          <button key={b} className={`chip ${!custom.trim() && bin === b ? "active" : ""}`} onClick={() => (setBin(b), setCustom(""), setDelOpen(false))}>
            📍 {b} <span className="chip-count">{binCount.get(b) ?? 0}</span>
          </button>
        ))}
        <input value={custom} maxLength={40} placeholder="＋新增儲位（例如 B1）" onChange={(e) => setCustom(e.target.value)} style={{ width: 170 }} />
      </div>
      {!custom.trim() && (binCount.get(bin) ?? 0) > 0 && !delOpen && (
        <button className="link-btn small error" onClick={() => (setDelTyped(""), setDelOpen(true))}>
          🗑 刪除儲位 {bin}
        </button>
      )}
      {delOpen && !custom.trim() && (
        <div className="card" style={{ border: "1px solid var(--bad, #dc2626)", padding: 12, margin: "8px 0" }}>
          <div className="strong error">刪除儲位「{bin}」？</div>
          <p className="small" style={{ margin: "6px 0" }}>
            裡面 {binCount.get(bin) ?? 0} 款商品（{binVariantIds.length} 個規格）會改回「未設定」，商品和庫存<b>不會</b>被刪除。
            {DEFAULT_BINS.includes(bin) && ` ${bin} 是預設儲位，清空後按鈕還會留著（數量變 0）。`}
          </p>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <input autoFocus value={delTyped} placeholder={`請輸入 ${bin} 確認`} onChange={(e) => setDelTyped(e.target.value)} style={{ width: 160 }} />
            <button className="btn btn-sm btn-danger" disabled={busy || delTyped.trim() !== bin} onClick={removeBin}>
              {busy ? "刪除中…" : "確定刪除"}
            </button>
            <button className="btn btn-sm" disabled={busy} onClick={() => setDelOpen(false)}>
              取消
            </button>
          </div>
        </div>
      )}
      {custom.trim() && !bins.includes(custom.trim()) && (
        <p className="small" style={{ margin: "4px 0 0" }}>
          新儲位「{custom.trim()}」：勾商品後按「放到 {custom.trim()}」就建立好了，之後會出現在上面的按鈕列。
        </p>
      )}
      <div className="filters">
        <input className="search grow" placeholder="搜尋名稱、商品編號、條碼" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: "1 1 220px", marginBottom: 0 }} />
        <label className="check small">
          <input type="checkbox" checked={onlyUnset} onChange={(e) => setOnlyUnset(e.target.checked)} /> 只顯示還沒設儲位的
        </label>
        <button className="btn btn-sm" onClick={toggleAll} disabled={!shown.length}>
          {allShown ? "取消全選" : `全選這 ${shown.length} 款`}
        </button>
      </div>
      {shown.length === 0 ? (
        <Empty>{onlyUnset ? "沒有未設定儲位的商品" : "沒有符合的商品"}</Empty>
      ) : (
        <ul className="bulk-loc-list">
          {shown.map((p) => (
            <li key={p.id} className={picked.has(p.id) ? "on" : ""} onClick={() => toggle(p.id)}>
              <input type="checkbox" readOnly checked={picked.has(p.id)} />
              {p.img ? <img src={p.img} alt="" loading="lazy" /> : <span className="loc-noimg" />}
              <div className="grow">
                <div>{p.title}</div>
                <small className="muted">{p.locs.filter(Boolean).length ? `目前：${p.locs.filter(Boolean).join("、")}` : "未設定"}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
      {products.length > 300 && <p className="muted center small">只顯示前 300 款，請用搜尋縮小範圍</p>}
      {isOwner && allSet.length > 0 && (
        <details className="bulk-loc-adv" onToggle={(e) => !(e.target as HTMLDetailsElement).open && setClearOpen(false)}>
          <summary className="muted small">進階（老闆）</summary>
          {!clearOpen ? (
            <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => (setClearTyped(""), setClearOpen(true))}>
              清空全部儲位…
            </button>
          ) : (
            <div className="card" style={{ border: "1px solid var(--bad, #dc2626)", padding: 12, margin: "8px 0" }}>
              <div className="strong error">清空全部儲位？</div>
              <p className="small" style={{ margin: "6px 0" }}>
                {allSet.length} 個規格的儲位會全部改回「未設定」，可以重新分類。商品和庫存<b>不會</b>被刪除。按下去會先自動下載一份備份（CSV）。
              </p>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <input autoFocus value={clearTyped} placeholder="請輸入「清空」確認" onChange={(e) => setClearTyped(e.target.value)} style={{ width: 160 }} />
                <button className="btn btn-sm btn-danger" disabled={busy || clearTyped.trim() !== "清空"} onClick={clearAll}>
                  {busy ? "清空中…" : "確定清空"}
                </button>
                <button className="btn btn-sm" disabled={busy} onClick={() => setClearOpen(false)}>
                  取消
                </button>
              </div>
            </div>
          )}
        </details>
      )}
    </Modal>
  );
}

/** 儲位的「區」：A1-03 → A、倉庫B-3 → 倉庫B；沒有英文字母開頭就用整個儲位 */
function zoneOf(loc: string) {
  const m = loc.match(/^[^\d\-_\s]+/);
  return m ? m[0] : loc;
}
const natural = (a: string, b: string) => a.localeCompare(b, "zh-Hant", { numeric: true });

/** 依儲位分類：區 → 儲位 → 商品（各規格與庫存），讓新員工一看就知道貨放哪；可列印貼在倉庫 */
function LocationView({ rows, onOpen }: { rows: Variant[]; onOpen: (v: Variant) => void }) {
  const zones = useMemo(() => {
    const z = new Map<string, Map<string, Map<string, Variant[]>>>();
    for (const v of rows) {
      const loc = v.location?.trim() || "";
      const zone = loc ? zoneOf(loc) : "";
      if (!z.has(zone)) z.set(zone, new Map());
      const locs = z.get(zone)!;
      if (!locs.has(loc)) locs.set(loc, new Map());
      const prods = locs.get(loc)!;
      prods.set(v.productId, [...(prods.get(v.productId) ?? []), v]);
    }
    // 未設定的放最後
    return [...z].sort(([a], [b]) => (!a ? 1 : !b ? -1 : natural(a, b)));
  }, [rows]);
  const unset = rows.filter((v) => !v.location?.trim()).length;
  return (
    <div className="loc-view">
      <div className="row-between no-print">
        <p className="muted small">
          共 {zones.filter(([z]) => z).length} 區；點商品可看詳情、設定儲位。{unset > 0 && <span className="error">還有 {unset} 個規格沒設定儲位。</span>}
        </p>
        <button className="btn btn-sm" onClick={() => window.print()}>
          列印
        </button>
      </div>
      <div className="chips no-print">
        {zones.map(([z, locs]) => (
          <a key={z || "-"} className="chip" href={`#zone-${z || "unset"}`}>
            {z ? `${z} 區` : "未設定"} <span className="chip-count">{[...locs.values()].reduce((s, p) => s + p.size, 0)}</span>
          </a>
        ))}
      </div>
      {zones.map(([z, locs]) => (
        <section key={z || "-"} id={`zone-${z || "unset"}`} className="loc-zone">
          <h2>{z ? `📍 ${z} 區` : "⚠️ 未設定儲位"}</h2>
          {[...locs].sort(([a], [b]) => natural(a, b)).map(([loc, prods]) => (
            <div key={loc || "-"} className="loc-spot">
              {loc && <div className="loc-spot-name">{loc}</div>}
              <ul>
                {[...prods.values()]
                  .sort((a, b) => a[0].productTitle.localeCompare(b[0].productTitle, "zh-Hant"))
                  .map((vs) => {
                    const sorted = [...vs].sort((a, b) => a.variantIndex - b.variantIndex);
                    const img = sorted[0].thumbUrl || sorted[0].imageUrl;
                    return (
                      <li key={sorted[0].productId} onClick={() => onOpen(sorted[0])}>
                        {img ? <img src={img} alt="" loading="lazy" /> : <span className="loc-noimg" />}
                        <div>
                          <div className="strong">{sorted[0].productTitle}</div>
                          <div className="small">
                            {sorted.map((v) => (
                              <span key={v.id} className={`loc-opt ${(v.shopStock ?? 0) <= 0 ? "out" : ""}`}>
                                {v.options || "單一規格"} <b>{v.shopStock ?? "—"}</b>
                              </span>
                            ))}
                          </div>
                        </div>
                      </li>
                    );
                  })}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/** 庫存頁直接設定儲位（存放位置），POS 商品圖會顯示 📍；店長以上可改 */
function LocationEdit({ v, siblings }: { v: Variant; siblings: Variant[] }) {
  const { profile } = useAuth();
  const canEdit = atLeast(profile?.role, "manager");
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(v.location ?? "");
  const [all, setAll] = useState(false);
  const { busy, run } = useAction();
  if (!editing)
    return (
      <>
        {v.location || <span className="muted">未設定</span>}{" "}
        {canEdit && (
          <button className="link-btn small" onClick={() => (setVal(v.location ?? ""), setAll(false), setEditing(true))}>
            {v.location ? "修改" : "設定存放位置"}
          </button>
        )}
      </>
    );
  const save = () =>
    run(async () => {
      const location = val.trim();
      await call("updateVariantMeta", all ? { variantIds: siblings.map((x) => x.id), patch: { location } } : { variantId: v.id, patch: { location } });
      setEditing(false);
    }, "儲位已儲存");
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
      <input autoFocus value={val} maxLength={40} placeholder="例如 A1、倉庫B-3" onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !busy && save()} style={{ width: 160 }} />
      {siblings.length > 1 && (
        <label className="check small">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> 同款 {siblings.length} 個規格一起設
        </label>
      )}
      <button className="btn btn-sm btn-primary" disabled={busy} onClick={save}>
        儲存
      </button>
      <button className="btn btn-sm" disabled={busy} onClick={() => setEditing(false)}>
        取消
      </button>
    </div>
  );
}

export function VariantDetail({ variant, onClose }: { variant: Variant; onClose: () => void }) {
  const { byId, settings, variants, locStock } = useData();
  const { multi, locations } = useDeviceLocation();
  const v = byId.get(variant.id) ?? variant;
  const siblings = useMemo(() => variants.filter((x) => x.productId === v.productId), [variants, v.productId]);
  const [current, setCurrent] = useState<Variant | null>(null);
  const [moves, setMoves] = useState<Movement[]>([]);
  useEffect(
    () => onSnapshot(query(collection(db, "movements"), where("variantId", "==", v.id), orderBy("at", "desc"), limit(20)), (s) => setMoves(s.docs.map((d) => ({ id: d.id, ...d.data() }) as Movement))),
    [v.id]
  );
  const today = todayStr();
  const soon = todayStr(new Date(Date.now() + (settings.expiryDays ?? 30) * 86400_000));
  const batches = [...(v.batches ?? [])].sort((a, b) => (a.exp ?? "9999").localeCompare(b.exp ?? "9999"));

  const [info, setInfo] = useState(false);
  return (
    <Modal title={variantName(v)} onClose={onClose} wide>
      <div className="detail-head">
        {v.imageUrl && <img src={v.imageUrl} alt="" className="detail-img" />}
        <button className="btn btn-sm" onClick={() => setInfo(true)}>
          商品資訊（圖片、說明、各尺寸庫存）
        </button>
        {info && <ProductInfo productId={v.productId} onClose={() => setInfo(false)} />}
        <dl className="kv">
          <dt>meepShop 庫存</dt>
          <dd className="strong">
            {v.shopStock ?? "—"} <small className="muted">（{fmtTime(v.shopStockAt)}）</small>
          </dd>
          <dt>儲位</dt>
          <dd>
            <LocationEdit v={v} siblings={siblings} />
          </dd>
          <dt>安全庫存</dt>
          <dd>{v.safety || "未設定"}</dd>
          <dt>近 30 天銷量</dt>
          <dd>{v.statsAt ? `${v.sales30 ?? 0}（門市 ${v.sales30Store ?? 0}、網店 ${v.sales30Online ?? 0}）` : "—"}</dd>
          <dt>最後賣出</dt>
          <dd>
            <LastSold v={v} />
          </dd>
          <dt>庫齡</dt>
          <dd>
            <AgeCell v={v} />
          </dd>
          <dt>商品編號</dt>
          <dd>{v.sku || "—"}</dd>
          <dt>條碼</dt>
          <dd>{[v.barcode, ...(v.extraCodes ?? [])].filter(Boolean).join("、") || "—"}</dd>
        </dl>
        <div className="center">
          <QrImg value={v.id} size={120} />
          <small className="muted d-block">進貨用 QR code</small>
        </div>
      </div>

      {multi && (
        <>
          <h3>各門市／倉庫</h3>
          <div className="chips">
            {locations.map((l) => (
              <span key={l.id} className="chip">
                {l.name} <strong>{locStock.get(v.id)?.[l.id] ?? 0}</strong>
              </span>
            ))}
          </div>
        </>
      )}
      {siblings.length > 1 && (
        <>
          <h3>同款各規格庫存</h3>
          <VariantMatrix variants={siblings} currentId={v.id} onPick={(x) => x.id !== v.id && setCurrent(x)} />
        </>
      )}

      <h3>批次與效期</h3>
      {batches.length === 0 ? (
        <p className="muted">沒有批次紀錄（進貨時填批號、效期才會出現）</p>
      ) : (
        <table className="table table-compact">
          <thead>
            <tr>
              <th>批號</th>
              <th>有效期限</th>
              <th className="num">數量</th>
              <th>進貨日</th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.id}>
                <td>{b.lot || "—"}</td>
                <td>
                  {b.exp || "—"} {b.exp && b.exp < today ? <Badge tone="bad">已過期</Badge> : b.exp && b.exp <= soon ? <Badge tone="warn">即將到期</Badge> : null}
                </td>
                <td className="num">{b.qty}</td>
                <td>{fmtTime(b.receivedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>最近 20 筆異動</h3>
      {moves.length === 0 ? (
        <p className="muted">沒有紀錄</p>
      ) : (
        <table className="table table-compact">
          <thead>
            <tr>
              <th>時間</th>
              <th>動作</th>
              <th className="num">數量</th>
              <th>人員</th>
              <th>狀態</th>
            </tr>
          </thead>
          <tbody>
            {moves.map((m) => (
              <tr key={m.id}>
                <td>{fmtTime(m.at)}</td>
                <td>
                  {MOVE_LABEL[m.type]} {m.undoneBy && <Badge>已撤銷</Badge>}
                </td>
                <td className={`num ${m.delta > 0 ? "plus" : "minus"}`}>{m.delta > 0 ? `+${m.delta}` : m.delta}</td>
                <td>{m.byName}</td>
                <td>
                  <SyncBadge status={m.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {current && <VariantDetail variant={current} onClose={() => setCurrent(null)} />}
    </Modal>
  );
}

/** 滯銷條件（老闆）：存在 settings，庫存查詢、每日 LINE 提醒共用 */
function SlowRuleEditor({ rule, hotMin, onClose }: { rule: SlowRule; hotMin: number; onClose: () => void }) {
  const [r, setR] = useState(rule);
  const [hot, setHot] = useState(hotMin);
  const { busy, run } = useAction();
  const num = (v: string) => Math.max(0, Number(v.replace(/\D/g, "")) || 0);
  return (
    <div className="card slow-rule">
      <div className="cond-row">
        <strong>🔥 熱銷：</strong>
        <span>近 30 天（門市＋網店）賣出至少</span>
        <input inputMode="numeric" value={String(hot)} onChange={(e) => setHot(num(e.target.value))} />
        <span>件</span>
      </div>
      <div className="cond-row">
        <strong>滯銷：</strong>
        <span>有庫存，且超過</span>
        <input inputMode="numeric" value={String(r.days)} onChange={(e) => setR({ ...r, days: num(e.target.value) })} />
        <span>天門市和網店都沒賣出 → 算滯銷</span>
      </div>
      <div className="cond-row">
        <span>上架未滿</span>
        <input inputMode="numeric" value={String(r.newDays)} onChange={(e) => setR({ ...r, newDays: num(e.target.value) })} />
        <span>天的新品不算（還在觀察期）</span>
      </div>
      <div className="chips">
        {[30, 60, 90, 120].map((d) => (
          <button key={d} type="button" className={`chip ${r.days === d ? "active" : ""}`} onClick={() => setR({ days: d, newDays: d })}>
            {d} 天
          </button>
        ))}
      </div>
      <div className="btn-row">
        <button className="btn btn-primary" disabled={busy || r.days < 1} onClick={() => run(() => setDoc(doc(db, "settings", "shop"), { slowRule: r, hotRule: { sales30: Math.max(1, hot) } }, { merge: true }), "已儲存").then(onClose)}>
          儲存
        </button>
        <button className="btn btn-ghost" onClick={onClose}>
          取消
        </button>
      </div>
      <p className="muted small">每日 LINE 提醒的「滯銷商品」也用這個條件。熱銷款記得留意庫存、提早補貨；完整銷售排行在「報表 → 商品銷售排行」。銷售紀錄目前最多回推 120 天。</p>
    </div>
  );
}
