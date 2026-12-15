import React, { useCallback, useEffect, useMemo, useState } from "react";
import * as Icons from "react-icons/bs";
import supabase from "../services/supabase-client";

type TemplateProduct = { id: string; nome: string; is_sabor?: boolean };
type StockItem = { id: string; name: string; productionDate: string | null };
type StoreStock = { vitrine: StockItem[]; estoque: StockItem[] };
type FlavorStock = { ahu: StoreStock; xv: StoreStock; fabrica: StockItem[] };

export type TemplateTransferItem = { cubaId: string; flavor: string; store: "ahu" | "xv" };

type Props = {
  open: boolean;
  onClose: () => void;
  /** "ordem": coluna Produzir (ordem de produção). "transferencia": colunas para enviar cubas da fábrica para Ahú e XV. "visualizacao": só o estoque, sem ações. */
  mode?: "ordem" | "transferencia" | "visualizacao";
  /** Renderiza como página (sem fundo escuro de modal). */
  inline?: boolean;
  products?: TemplateProduct[];
  onApply?: (items: Array<{ produto_id: string; quantidade: number }>) => void;
  onApplyTransfer?: (items: TemplateTransferItem[]) => void;
};

// Sabores fixos do template, na ordem da planilha. "aliases" cobre nomes usados nos cards das lojas e no cadastro de produtos.
export const TEMPLATE_GROUPS: Array<{ group: string; color: string; flavors: Array<{ name: string; aliases?: string[] }> }> = [
  {
    group: "NATA", color: "#b45309", flavors: [
      { name: "Baunilha" },
      { name: "Chocolate (Meio Amargo)", aliases: ["Chocolate", "Chocolate Meio Amargo"] },
      { name: "Stracciatella (Flocos)", aliases: ["Stracciatella", "Flocos"] },
      { name: "Don Vitto" },
      { name: "Torta Belga" },
      { name: "Kinder (Chocolate Branco e Nutella)", aliases: ["Kinder", "Chocolate Branco e Nutella"] },
      { name: "Ninho com Nutella", aliases: ["Leite Ninho com Nutella", "Ninho"] },
      { name: "Leite Condensado com Morango", aliases: ["Leite Cond", "Leite Condensado"] },
      { name: "Iogurte com Amarena", aliases: ["Amarena"] },
      { name: "Iogurte com Laranja" },
      { name: "Cheesecake de Framboesa", aliases: ["Cheesecake"] },
      { name: "Romeu e Julieta", aliases: ["Romeu"] },
      { name: "Banoffee", aliases: ["Banoffe"] },
      { name: "Banana Nevada" },
      { name: "Milho Verde", aliases: ["Milho"] },
      { name: "Doce de Leite", aliases: ["Doce"] },
      { name: "Caramelo Salgado", aliases: ["Caramelo"] },
      { name: "Paçoca com Chocolate", aliases: ["Paçoca"] },
      { name: "Chocolate Branco com Maracujá" },
      { name: "Coco com Doce de Leite" },
      { name: "Coco" },
      { name: "Cocada" },
      { name: "Coco Diet" },
      { name: "Danoninho" },
      { name: "Sete Belo" },
      { name: "Pistache" },
      { name: "Macadâmia" },
      { name: "Hortelã com Chocolate", aliases: ["Hortelã"] },
      { name: "Chocolate Supreme" },
      { name: "Lemon Pie", aliases: ["Torta de Limão"] },
      { name: "Café" },
      { name: "Dolce Mocha", aliases: ["Mocha"] }
    ]
  },
  {
    group: "FRUTAS", color: "#15803d", flavors: [
      { name: "Abacaxi com Hortelã e Gengibre", aliases: ["Abacaxi com Hortelã", "Abacaxi"] },
      { name: "Maracujá" },
      { name: "Morango" },
      { name: "Frutas Vermelhas" },
      { name: "Limão Tahiti" },
      { name: "Limão Siciliano" },
      { name: "Uva" },
      { name: "Mimosa (Tangerina)", aliases: ["Mimosa", "Tangerina"] },
      { name: "Manga" },
      { name: "Melancia" },
      { name: "Sorvete Dog", aliases: ["Dog"] }
    ]
  },
  {
    group: "ESPECIAIS", color: "#7c3aed", flavors: [
      { name: "Floresta Negra" },
      { name: "Chocolate Turco" },
      { name: "Prestigio" },
      { name: "Nozes com Doce de Leite", aliases: ["Nozes"] },
      { name: "Abacate" },
      { name: "Melão" },
      { name: "Pera" },
      { name: "Pessego" }
    ]
  }
];

export const normalizeFlavorName = (value: any) => String(value || "")
  .normalize("NFD").replace(/[̀-ͯ]/g, "")
  .toLowerCase()
  .replace(/[()]/g, " ")
  .replace(/\s+\d{1,2}([/-]\d{1,2}([/-]\d{2,4})?)?\s*$/, "") // remove dia/data no final ("baunilha 18")
  .replace(/[^a-z0-9]+/g, " ")
  .trim();

// Mapa nome normalizado -> sabor fixo (nome oficial do template)
const FLAVOR_KEY_MAP: Map<string, string> = (() => {
  const map = new Map<string, string>();
  TEMPLATE_GROUPS.forEach(group => group.flavors.forEach(flavor => {
    [flavor.name, flavor.name.replace(/\(.*?\)/g, ""), ...(flavor.aliases || [])].forEach(candidate => {
      const key = normalizeFlavorName(candidate);
      if (key && !map.has(key)) map.set(key, flavor.name);
    });
  }));
  return map;
})();

export const matchTemplateFlavor = (name: any) => FLAVOR_KEY_MAP.get(normalizeFlavorName(name)) || null;

const emptyStock = (): FlavorStock => ({ ahu: { vitrine: [], estoque: [] }, xv: { vitrine: [], estoque: [] }, fabrica: [] });

const formatDay = (date: string | null) => {
  if (!date) return "s/ data";
  const [, month, day] = String(date).slice(0, 10).split("-");
  return day && month ? `${day}/${month}` : String(date);
};

const getDaysOld = (date: string | null) => {
  if (!date) return null;
  const [year, month, day] = String(date).slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.floor((today.getTime() - new Date(year, month - 1, day).getTime()) / 86400000);
};

async function fetchFactoryGelato() {
  const batchSize = 1000;
  let from = 0;
  const rows: any[] = [];
  while (true) {
    const { data, error } = await supabase.from("producao_realizada")
      .select("id, data_producao, produto_id, cadastro_produtos!inner(nome)")
      .is("data_entrada", null)
      .is("destino", null)
      .eq("categoria_producao", "Gelato")
      .not("data_producao", "is", null)
      .or("status_revisao.is.null,status_revisao.neq.pending_delete")
      .order("data_producao", { ascending: true })
      .range(from, from + batchSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < batchSize) break;
    from += batchSize;
  }
  return rows;
}

function TemplateOrdemProducaoModal({ open, products = [], onClose, onApply, onApplyTransfer, mode = "ordem", inline = false }: Props) {
  const isTransfer = mode === "transferencia";
  const isView = mode === "visualizacao";
  // Colunas: Sabor + Ahú (2) + XV (2) + Fábrica + ações (Enviar 2 / Produzir 1 / nenhuma)
  const columnCount = 6 + (isTransfer ? 2 : isView ? 0 : 1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [stockByFlavor, setStockByFlavor] = useState<Record<string, FlavorStock>>({});
  const [unmatched, setUnmatched] = useState<Array<{ source: string; name: string; count: number }>>([]);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  // cuba da fábrica (id) -> loja de destino escolhida no template
  const [assignment, setAssignment] = useState<Record<string, "ahu" | "xv">>({});
  const [dragging, setDragging] = useState<{ cubaId: string; flavor: string } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);

  const productByFlavor = useMemo(() => {
    const map: Record<string, TemplateProduct> = {};
    products.filter(product => product.is_sabor).forEach(product => {
      const flavor = matchTemplateFlavor(product.nome);
      if (!flavor) return;
      // Prefere o produto cujo nome bate exatamente com o nome oficial do template
      if (!map[flavor] || normalizeFlavorName(product.nome) === normalizeFlavorName(flavor)) map[flavor] = product;
    });
    return map;
  }, [products]);

  const loadStock = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [ahuResult, xvResult, factoryRows] = await Promise.all([
        supabase.from("cardsahu").select("id, title, status, production_date").in("status", ["vitrine-atual", "freezer-estoque"]),
        supabase.from("cardsaltoxv").select("id, title, status, production_date").in("status", ["vitrine-atual", "freezer-estoque"]),
        fetchFactoryGelato()
      ]);
      if (ahuResult.error) throw ahuResult.error;
      if (xvResult.error) throw xvResult.error;

      const stock: Record<string, FlavorStock> = {};
      const unmatchedCount: Record<string, { source: string; name: string; count: number }> = {};
      const getFlavor = (name: string, source: string) => {
        const flavor = matchTemplateFlavor(name);
        if (!flavor) {
          const key = `${source}|${String(name || "").trim()}`;
          if (!unmatchedCount[key]) unmatchedCount[key] = { source, name: String(name || "").trim() || "(sem nome)", count: 0 };
          unmatchedCount[key].count += 1;
          return null;
        }
        if (!stock[flavor]) stock[flavor] = emptyStock();
        return stock[flavor];
      };

      ([["Ahú", "ahu", ahuResult.data || []], ["XV", "xv", xvResult.data || []]] as const).forEach(([label, store, cards]) => {
        (cards as any[]).forEach(card => {
          const entry = getFlavor(card.title, label);
          if (!entry) return;
          const item = { id: String(card.id), name: card.title, productionDate: card.production_date || null };
          if (card.status === "vitrine-atual") entry[store].vitrine.push(item);
          else entry[store].estoque.push(item);
        });
      });
      factoryRows.forEach(row => {
        const name = row.cadastro_produtos?.nome;
        const entry = getFlavor(name, "Fábrica");
        if (!entry) return;
        entry.fabrica.push({ id: String(row.id), name, productionDate: row.data_producao || null });
      });
      const byDate = (a: StockItem, b: StockItem) => String(a.productionDate || "9999").localeCompare(String(b.productionDate || "9999"));
      Object.values(stock).forEach(entry => {
        entry.ahu.vitrine.sort(byDate); entry.ahu.estoque.sort(byDate);
        entry.xv.vitrine.sort(byDate); entry.xv.estoque.sort(byDate);
        entry.fabrica.sort(byDate);
      });
      setStockByFlavor(stock);
      setUnmatched(Object.values(unmatchedCount).sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name)));
      setLoadedAt(new Date());
    } catch (loadError: any) {
      console.error("Erro ao carregar estoque do template:", loadError);
      setError(loadError?.message || "Erro inesperado ao carregar o estoque.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuantities({});
    setAssignment({});
    setDragging(null);
    setDropTarget(null);
    void loadStock();
  }, [open, loadStock]);

  const totals = useMemo(() => {
    const values = Object.values(stockByFlavor);
    return {
      ahuVitrine: values.reduce((sum, entry) => sum + entry.ahu.vitrine.length, 0),
      ahuEstoque: values.reduce((sum, entry) => sum + entry.ahu.estoque.length, 0),
      xvVitrine: values.reduce((sum, entry) => sum + entry.xv.vitrine.length, 0),
      xvEstoque: values.reduce((sum, entry) => sum + entry.xv.estoque.length, 0),
      fabrica: values.reduce((sum, entry) => sum + entry.fabrica.length, 0)
    };
  }, [stockByFlavor]);

  const totalToProduce = Object.values(quantities).reduce((sum, value) => sum + (Math.max(0, Math.floor(Number(value) || 0))), 0);

  const toInt = (value: any) => Math.max(0, Math.floor(Number(value) || 0));
  const assignedValues = Object.values(assignment);
  const transferTotals = { ahu: assignedValues.filter(store => store === "ahu").length, xv: assignedValues.filter(store => store === "xv").length };
  const totalToTransfer = transferTotals.ahu + transferTotals.xv;

  const assignCuba = (cubaId: string, store: "ahu" | "xv" | null) => {
    setAssignment(current => {
      const next = { ...current };
      if (store) next[cubaId] = store;
      else delete next[cubaId];
      return next;
    });
  };

  // Ajusta pela quantidade digitada: mantém as já escolhidas e completa com as mais antigas livres
  const setStoreCount = (flavor: string, store: "ahu" | "xv", value: string) => {
    const factory = stockByFlavor[flavor]?.fabrica || [];
    setAssignment(current => {
      const next = { ...current };
      const wanted = toInt(value);
      const mine = factory.filter(item => next[item.id] === store);
      if (mine.length > wanted) {
        mine.slice(wanted).reverse().forEach(item => { delete next[item.id]; });
      } else {
        factory.filter(item => !next[item.id]).slice(0, wanted - mine.length).forEach(item => { next[item.id] = store; });
      }
      return next;
    });
  };

  const handleDrop = (event: React.DragEvent, flavor: string, store: "ahu" | "xv" | null) => {
    event.preventDefault();
    setDropTarget(null);
    const cubaId = event.dataTransfer.getData("text/plain") || dragging?.cubaId;
    const cubaFlavor = dragging?.flavor;
    setDragging(null);
    if (!cubaId || (cubaFlavor && cubaFlavor !== flavor)) return;
    assignCuba(cubaId, store);
  };

  const dropProps = (flavor: string, store: "ahu" | "xv" | null) => {
    const key = `${flavor}|${store || "fabrica"}`;
    if (!isTransfer) return {};
    const accepts = Boolean(dragging && dragging.flavor === flavor);
    return {
      onDragOver: (event: React.DragEvent) => { if (accepts) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; if (dropTarget !== key) setDropTarget(key); } },
      onDragLeave: () => { if (dropTarget === key) setDropTarget(null); },
      onDrop: (event: React.DragEvent) => handleDrop(event, flavor, store),
      "data-drop-active": accepts ? (dropTarget === key ? "over" : "ready") : undefined
    } as any;
  };

  const handleApplyTransfer = () => {
    const items: TemplateTransferItem[] = [];
    Object.entries(stockByFlavor).forEach(([flavor, entry]) => entry.fabrica.forEach(item => {
      const store = assignment[item.id];
      if (store) items.push({ cubaId: item.id, flavor, store });
    }));
    if (!items.length) {
      alert("Arraste ou informe ao menos uma cuba para enviar ao Ahú ou à XV.");
      return;
    }
    onApplyTransfer?.(items);
  };

  const handleApply = () => {
    const items = Object.entries(quantities)
      .map(([flavor, value]) => ({ produto_id: productByFlavor[flavor]?.id, quantidade: Math.max(0, Math.floor(Number(value) || 0)) }))
      .filter((item): item is { produto_id: string; quantidade: number } => Boolean(item.produto_id) && item.quantidade > 0);
    if (!items.length) {
      alert("Informe a quantidade de cubas a produzir em pelo menos um sabor.");
      return;
    }
    onApply?.(items);
  };

  if (!open) return null;

  const getAgeTone = (daysOld: number | null) => daysOld === null ? "none" : daysOld <= 7 ? "fresh" : daysOld <= 14 ? "mid" : "old";

  const chipTitle = (item: StockItem, daysOld: number | null) => `${item.name} · produção ${formatDay(item.productionDate)}${daysOld !== null ? ` · ${daysOld} dia(s)` : ""}`;

  const renderChips = (items: StockItem[], options: { draggableFlavor?: string; newItems?: StockItem[] } = {}) => {
    const newItems = options.newItems || [];
    if (items.length === 0 && newItems.length === 0) return <span className="op2-tpl-empty">—</span>;
    return (
      <div className="op2-tpl-chips">
        {items.map(item => {
          const daysOld = getDaysOld(item.productionDate);
          const draggable = Boolean(options.draggableFlavor);
          return (
            <span
              key={item.id}
              className={`op2-tpl-chip op2-tpl-age-${getAgeTone(daysOld)}${draggable ? " op2-tpl-draggable" : ""}`}
              title={draggable ? `${chipTitle(item, daysOld)} · arraste para Ahú ou XV` : chipTitle(item, daysOld)}
              draggable={draggable}
              onDragStart={draggable ? event => { event.dataTransfer.setData("text/plain", item.id); event.dataTransfer.effectAllowed = "move"; setDragging({ cubaId: item.id, flavor: options.draggableFlavor as string }); } : undefined}
              onDragEnd={draggable ? () => { setDragging(null); setDropTarget(null); } : undefined}
            >
              {formatDay(item.productionDate)}
            </span>
          );
        })}
        {newItems.map(item => {
          const daysOld = getDaysOld(item.productionDate);
          const flavor = matchTemplateFlavor(item.name) || "";
          return (
            <span
              key={`new-${item.id}`}
              className={`op2-tpl-chip op2-tpl-chip-new op2-tpl-draggable`}
              title={`${chipTitle(item, daysOld)} · nova (vinda da fábrica). Arraste de volta ou clique no × para desfazer`}
              draggable
              onDragStart={event => { event.dataTransfer.setData("text/plain", item.id); event.dataTransfer.effectAllowed = "move"; setDragging({ cubaId: item.id, flavor }); }}
              onDragEnd={() => { setDragging(null); setDropTarget(null); }}
            >
              + {formatDay(item.productionDate)}
              <button type="button" aria-label="Devolver para a fábrica" onClick={() => assignCuba(item.id, null)}>×</button>
            </span>
          );
        })}
      </div>
    );
  };

  return (
    <div className={inline ? "op2-tpl-inline" : "op2-tpl-backdrop"} onMouseDown={inline ? undefined : event => { if (event.target === event.currentTarget) onClose(); }}>
      <style>{`
        .op2-tpl-backdrop { position: fixed; inset: 0; z-index: 1250; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(15, 23, 42, .52); }
        .op2-tpl-modal { box-sizing: border-box; width: min(1480px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 14px; background: #fff; box-shadow: 0 24px 70px rgba(15,23,42,.25); font-size: 16px; }
        .op2-tpl-inline { width: 100%; }
        .op2-tpl-inline .op2-tpl-modal { width: 100%; max-height: none; overflow: visible; box-shadow: 0 4px 20px rgba(15,23,42,.06); }
        .op2-tpl-inline .op2-tpl-wrap { max-height: calc(100vh - 230px); }
        .op2-tpl-inline .op2-tpl-table { font-size: 17px; }
        .op2-tpl-inline .op2-tpl-table th, .op2-tpl-inline .op2-tpl-table td { padding: 8px 12px !important; }
        .op2-tpl-inline .op2-tpl-table thead th { font-size: 15px !important; }
        .op2-tpl-inline .op2-tpl-table .op2-tpl-flavor { width: 1%; min-width: 0; white-space: nowrap; padding-right: 24px !important; }
        .op2-tpl-inline .op2-tpl-group td { font-size: 14px !important; }
        .op2-tpl-inline .op2-tpl-chip { font-size: 14px; padding: 3px 10px; }
        .op2-tpl-inline .op2-tpl-count { font-size: 12px; }
        .op2-tpl-button { height: 38px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 0 12px; border: 1px solid #d6c4af; border-radius: 8px; background: #fbf7f2; color: #80501f; font-weight: 700; font-size: .88rem; cursor: pointer; white-space: nowrap; }
        .op2-tpl-button:hover { background: #f4eadf; border-color: #c7aa8a; }
        .op2-tpl-over input.op2-tpl-qty { border-color: #f87171 !important; background: #fef2f2; }
        .op2-tpl-wrap { max-height: calc(100vh - 290px); overflow: auto; border: 1px solid #e2e8f0; border-radius: 10px; background: #fff; }
        .op2-tpl-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: .95rem; color: #1e293b; }
        .op2-tpl-table th, .op2-tpl-table td { box-sizing: border-box; padding: 6px 10px !important; border: 0 !important; border-bottom: 1px solid #eef2f6 !important; vertical-align: middle; line-height: 1.25; }
        .op2-tpl-table thead th { position: sticky; z-index: 2; height: 38px; background: #f8fafc; color: #334155; font-size: .88rem !important; font-weight: 700; text-align: center; white-space: nowrap; border-bottom: 1px solid #e2e8f0 !important; }
        .op2-tpl-table thead tr:first-child th { top: 0; }
        .op2-tpl-table thead tr:nth-child(2) th { top: 38px; color: #64748b; font-weight: 600; }
        .op2-tpl-table thead th[rowspan="2"] { height: 76px; }
        .op2-tpl-table .op2-tpl-flavor { position: sticky; left: 0; z-index: 1; min-width: 240px; background: #fff; font-weight: 600; text-align: left; }
        .op2-tpl-table thead .op2-tpl-flavor { z-index: 3; background: #f8fafc; text-align: left; }
        .op2-tpl-table tbody tr:not(.op2-tpl-group):nth-child(even) td { background: #fbfcfd; }
        .op2-tpl-table tbody tr:not(.op2-tpl-group):hover td { background: #f1f5f9; }
        .op2-tpl-table .op2-tpl-sep { border-left: 2px solid #e2e8f0 !important; }
        .op2-tpl-store-ahu { box-shadow: inset 0 3px 0 #c2410c; color: #9a3412 !important; letter-spacing: .06em; }
        .op2-tpl-store-xv { box-shadow: inset 0 3px 0 #0e7490; color: #155e75 !important; letter-spacing: .06em; }
        .op2-tpl-store-send { box-shadow: inset 0 3px 0 #16a34a; color: #166534 !important; letter-spacing: .06em; }
        .op2-tpl-store-fab { box-shadow: inset 0 3px 0 #475569; color: #334155 !important; letter-spacing: .06em; }
        .op2-tpl-group td { padding: 8px 12px !important; background: #f8fafc; font-size: .82rem !important; font-weight: 800; letter-spacing: .08em; text-align: left; border-bottom: 1px solid #e2e8f0 !important; }
        .op2-tpl-table .op2-tpl-group-label { text-align: left !important; background: #f8fafc; }
        .op2-tpl-group td span { display: inline-flex; align-items: center; gap: 8px; }
        .op2-tpl-group td span::before { content: ""; width: 10px; height: 10px; border-radius: 50%; background: currentColor; }
        .op2-tpl-chips { display: flex; flex-wrap: wrap; gap: 4px; justify-content: center; }
        .op2-tpl-chip { padding: 2px 8px; border-radius: 999px; border: 1px solid transparent; font-size: .8rem; font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
        .op2-tpl-age-fresh { background: #dcfce7; border-color: #bbf7d0; color: #166534; }
        .op2-tpl-age-mid { background: #fef3c7; border-color: #fde68a; color: #92400e; }
        .op2-tpl-age-old { background: #fee2e2; border-color: #fecaca; color: #991b1b; }
        .op2-tpl-age-none { background: #f1f5f9; border-color: #e2e8f0; color: #475569; }
        .op2-tpl-empty { color: #cbd5e1; }
        .op2-tpl-draggable { cursor: grab; user-select: none; }
        .op2-tpl-draggable:active { cursor: grabbing; }
        .op2-tpl-chip-new { display: inline-flex; align-items: center; gap: 4px; background: #fff; border: 1px dashed #16a34a; color: #15803d; }
        .op2-tpl-chip-new button { padding: 0 2px; border: 0; background: transparent; color: #dc2626; font-weight: 800; line-height: 1; cursor: pointer; }
        .op2-tpl-table td[data-drop-active="ready"] { outline: 2px dashed #86efac; outline-offset: -4px; }
        .op2-tpl-table td[data-drop-active="over"] { outline: 2px solid #16a34a; outline-offset: -4px; background: #f0fdf4 !important; }
        .op2-tpl-table td:not(.op2-tpl-flavor) { text-align: center; }
        .op2-tpl-count { display: inline-block; min-width: 20px; margin-left: 6px; padding: 1px 6px; border-radius: 999px; background: #e2e8f0; color: #334155; font-size: .78rem; font-weight: 800; }
        .op2-tpl-table input.op2-tpl-qty { box-sizing: border-box; width: 64px !important; height: 30px !important; min-height: 0 !important; margin: 0 !important; padding: 2px 6px !important; border: 1px solid #cbd5e1 !important; border-radius: 6px !important; text-align: center; font-size: .95rem !important; }
        .op2-tpl-qty:focus { outline: 2px solid #93c5fd; border-color: #60a5fa !important; }
        .op2-tpl-qty:disabled { background: #f1f5f9; cursor: not-allowed; }
        .op2-tpl-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 10px; color: #64748b; font-size: .85rem; }
      `}</style>
      <section className="op2-tpl-modal" role={inline ? undefined : "dialog"} aria-modal={inline ? undefined : true} aria-labelledby="op2-template-title">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, marginBottom: 14 }}>
          <div>
            <h2 id="op2-template-title" style={{ margin: 0, display: "flex", alignItems: "center", gap: 10, color: "#334155", fontSize: "1.6rem" }}><Icons.BsTable style={{ color: "#80501f" }} /> {isTransfer ? "Transferir pelo template" : isView ? "Estoque de cubas" : "Criar pelo template"}</h2>
            <p style={{ margin: "4px 0 0", color: "#64748b", fontSize: ".92rem" }}>Estoque atual de cada sabor nas lojas (vitrine e freezer) e na fábrica. As datas são as datas de produção de cada cuba.{isTransfer ? " Arraste as cubas da Fábrica para o estoque do Ahú ou da XV, ou digite a quantidade em Enviar (nesse caso as mais antigas são escolhidas primeiro)." : ""}{loadedAt ? ` Atualizado às ${loadedAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.` : ""}</p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button type="button" className="op2-tpl-button" onClick={() => void loadStock()} disabled={loading}>{loading ? <Icons.BsArrowClockwise className="spin" /> : <Icons.BsArrowClockwise />} Atualizar</button>
            {!inline && <button type="button" aria-label="Fechar template" onClick={onClose} style={{ border: 0, background: "transparent", color: "#64748b", fontSize: "1.7rem", cursor: "pointer" }}><Icons.BsX /></button>}
          </div>
        </div>

        {error && <div role="alert" style={{ marginBottom: 12, padding: "10px 12px", border: "1px solid #fecaca", borderRadius: 6, background: "#fef2f2", color: "#b91c1c" }}>Não foi possível carregar o estoque: {error}</div>}

        <div className="op2-tpl-legend">
          <span>Idade da cuba (data de produção):</span>
          <span className="op2-tpl-chip op2-tpl-age-fresh">até 7 dias</span>
          <span className="op2-tpl-chip op2-tpl-age-mid">8 a 14 dias</span>
          <span className="op2-tpl-chip op2-tpl-age-old">15 dias ou mais</span>
        </div>

        <div className="op2-tpl-wrap">
          <table className="op2-tpl-table">
            <thead>
              <tr>
                <th className="op2-tpl-flavor" rowSpan={2}>Sabor</th>
                <th className="op2-tpl-sep op2-tpl-store-ahu" colSpan={2}>AHÚ</th>
                <th className="op2-tpl-sep op2-tpl-store-xv" colSpan={2}>XV</th>
                <th className="op2-tpl-sep op2-tpl-store-fab" rowSpan={2}>FÁBRICA <span className="op2-tpl-count">{totals.fabrica}</span></th>
                {isTransfer ? (
                  <th className="op2-tpl-sep op2-tpl-store-send" colSpan={2}>ENVIAR</th>
                ) : isView ? null : (
                  <th className="op2-tpl-sep" rowSpan={2} style={{ minWidth: 96 }}>Produzir<br /><span style={{ fontSize: ".78rem", color: "#64748b", fontWeight: 600 }}>{totalToProduce} cuba(s)</span></th>
                )}
              </tr>
              <tr>
                <th className="op2-tpl-sep">Vitrine <span className="op2-tpl-count">{totals.ahuVitrine}</span></th>
                <th>Estoque <span className="op2-tpl-count">{totals.ahuEstoque}</span></th>
                <th className="op2-tpl-sep">Vitrine <span className="op2-tpl-count">{totals.xvVitrine}</span></th>
                <th>Estoque <span className="op2-tpl-count">{totals.xvEstoque}</span></th>
                {isTransfer && <>
                  <th className="op2-tpl-sep" style={{ minWidth: 92 }}>→ Ahú <span className="op2-tpl-count">{transferTotals.ahu}</span></th>
                  <th style={{ minWidth: 92 }}>→ XV <span className="op2-tpl-count">{transferTotals.xv}</span></th>
                </>}
              </tr>
            </thead>
            <tbody>
              {loading && Object.keys(stockByFlavor).length === 0 ? (
                <tr><td colSpan={columnCount} style={{ padding: 24, textAlign: "center", color: "#64748b" }}><Icons.BsArrowClockwise className="spin" /> Carregando estoque...</td></tr>
              ) : TEMPLATE_GROUPS.map(group => (
                <React.Fragment key={group.group}>
                  <tr className="op2-tpl-group"><td className="op2-tpl-flavor op2-tpl-group-label" style={{ color: group.color }}><span>{group.group}</span></td><td colSpan={columnCount - 1} /></tr>
                  {group.flavors.map(flavor => {
                    const entry = stockByFlavor[flavor.name] || emptyStock();
                    const product = productByFlavor[flavor.name];
                    const factoryCount = entry.fabrica.length;
                    const toAhu = isTransfer ? entry.fabrica.filter(item => assignment[item.id] === "ahu") : [];
                    const toXv = isTransfer ? entry.fabrica.filter(item => assignment[item.id] === "xv") : [];
                    const factoryLeft = isTransfer ? entry.fabrica.filter(item => !assignment[item.id]) : entry.fabrica;
                    const sendAhu = toAhu.length ? String(toAhu.length) : "";
                    const sendXv = toXv.length ? String(toXv.length) : "";
                    return (
                      <tr key={flavor.name}>
                        <td className="op2-tpl-flavor">{flavor.name}</td>
                        <td className="op2-tpl-sep" {...dropProps(flavor.name, "ahu")}>{renderChips(entry.ahu.vitrine)}</td>
                        <td {...dropProps(flavor.name, "ahu")}>{renderChips(entry.ahu.estoque, { newItems: toAhu })}</td>
                        <td className="op2-tpl-sep" {...dropProps(flavor.name, "xv")}>{renderChips(entry.xv.vitrine)}</td>
                        <td {...dropProps(flavor.name, "xv")}>{renderChips(entry.xv.estoque, { newItems: toXv })}</td>
                        <td className="op2-tpl-sep" {...dropProps(flavor.name, null)}>{renderChips(factoryLeft, { draggableFlavor: isTransfer ? flavor.name : undefined })}</td>
                        {isTransfer ? <>
                          <td className="op2-tpl-sep">
                            <input className="op2-tpl-qty" type="number" min="0" max={factoryCount} step="1" aria-label={`Cubas de ${flavor.name} para Ahú`} disabled={factoryCount === 0} title={factoryCount === 0 ? "Sem cubas deste sabor na fábrica" : `${factoryCount} cuba(s) na fábrica`} value={sendAhu} onChange={event => setStoreCount(flavor.name, "ahu", event.target.value)} />
                          </td>
                          <td>
                            <input className="op2-tpl-qty" type="number" min="0" max={factoryCount} step="1" aria-label={`Cubas de ${flavor.name} para XV`} disabled={factoryCount === 0} title={factoryCount === 0 ? "Sem cubas deste sabor na fábrica" : `${factoryCount} cuba(s) na fábrica`} value={sendXv} onChange={event => setStoreCount(flavor.name, "xv", event.target.value)} />
                          </td>
                        </> : isView ? null : <td className="op2-tpl-sep">
                          <input
                            className="op2-tpl-qty"
                            type="number"
                            min="0"
                            step="1"
                            aria-label={`Cubas a produzir de ${flavor.name}`}
                            disabled={!product}
                            title={product ? `Produto: ${product.nome}` : "Sabor não encontrado no cadastro de produtos (is_sabor)"}
                            value={quantities[flavor.name] || ""}
                            onChange={event => setQuantities(current => ({ ...current, [flavor.name]: event.target.value }))}
                          />
                        </td>}
                      </tr>
                    );
                  })}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>

        {unmatched.length > 0 && (
          <details style={{ marginTop: 10, color: "#475569", fontSize: ".9rem" }}>
            <summary style={{ cursor: "pointer", fontWeight: 700 }}>{unmatched.reduce((sum, item) => sum + item.count, 0)} cuba(s) em estoque com sabor fora do template</summary>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
              {unmatched.map(item => <span key={`${item.source}|${item.name}`} style={{ padding: "3px 8px", borderRadius: 10, background: "#f1f5f9" }}>{item.source}: {item.name} ({item.count})</span>)}
            </div>
          </details>
        )}

        {!inline && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 16, paddingTop: 14, borderTop: "1px solid #e2e8f0" }}>
          <button type="button" onClick={onClose} style={{ padding: "10px 16px", border: "1px solid #cbd5e1", borderRadius: 6, background: "#fff", color: "#475569", fontWeight: 700, cursor: "pointer" }}>Fechar</button>
          {isTransfer ? (
            <button type="button" onClick={handleApplyTransfer} disabled={totalToTransfer === 0} style={{ minWidth: 200, padding: "10px 16px", border: 0, borderRadius: 6, background: "#16a34a", color: "#fff", fontWeight: 700, cursor: totalToTransfer === 0 ? "not-allowed" : "pointer", opacity: totalToTransfer === 0 ? .6 : 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8 }}><Icons.BsTruck /> Separar {totalToTransfer} cuba(s)</button>
          ) : isView ? null : (
            <button type="button" onClick={handleApply} disabled={totalToProduce === 0} style={{ minWidth: 170, padding: "10px 16px", border: 0, borderRadius: 6, background: "var(--primary-color)", color: "#fff", fontWeight: 700, cursor: totalToProduce === 0 ? "not-allowed" : "pointer", opacity: totalToProduce === 0 ? .6 : 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8 }}><Icons.BsPlusCircleFill /> Adicionar à ordem</button>
          )}
        </div>
        )}
      </section>
    </div>
  );
}

export default TemplateOrdemProducaoModal;
