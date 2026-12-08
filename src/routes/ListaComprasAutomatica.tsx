import React, { useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import * as Icons from "react-icons/bs";
import supabase from "../services/supabase-client";
import { useAuth } from "../AuthProvider";
import "../css/Frequencia.css";

/**
 * Lista de Compras - Automática
 *
 * Mostra o estoque atual das lojas e a sugestão de compra com base na
 * Configuração de Estoque (cadastro_insumos.config_estoque[loja].minimo / desejado).
 *
 * Para adicionar um novo filtro, basta incluir um item em FILTROS:
 *   - id: identificador único
 *   - label: texto do botão
 *   - icon: ícone do botão
 *   - match: função que diz se um insumo pertence ao filtro
 */

type Insumo = {
  id: string;
  nome: string;
  tipo?: string | null;
  estoque_nome?: string | null;
  unidade_conversao?: string | null;
  inventario_especial?: boolean | null;
  config_estoque?: Record<string, { ativo?: boolean; minimo?: number | null; desejado?: number | null }> | null;
};

type Filtro = {
  id: string;
  label: string;
  icon: React.ReactNode;
  match: (insumo: Insumo) => boolean;
};

const FILTROS: Filtro[] = [
  {
    id: "bebidas",
    label: "Bebidas",
    icon: <Icons.BsCupStraw />,
    match: insumo => (insumo.tipo || "").trim().toLowerCase() === "bebidas",
  },
  // Próximos filtros entram aqui, por exemplo:
  // { id: "salgados", label: "Salgados", icon: <Icons.BsBasket />, match: i => i.tipo === "Salgados" },
];

// Lojas consideradas na sugestão. `id` é a chave em config_estoque; `name` é a unidade usada no estoque.
const LOJAS = [
  { id: "ahu", name: "Loja Ahú", bgHeader: "#e6f5ea" },
  { id: "altoxv", name: "Loja Alto XV", bgHeader: "#efebff" },
];

type StoreStock = { estoque: Record<string, number>; ultimoInventario: string | null };

const PAGE_SIZE = 1000;

const getToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const formatDateBR = (isoStr: string | null) => {
  if (!isoStr) return "";
  const [y, m, d] = isoStr.split("-");
  return `${d}/${m}/${y}`;
};

const formatQty = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(2).replace(".", ",");

async function fetchAllPages<T>(buildQuery: (from: number, to: number) => any): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await buildQuery(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

// Mesma regra da tela Estoque Insumos: último inventário + movimentações a partir da data do inventário.
async function calcularEstoqueLoja(unitName: string, insumoIds: string[], ate: string): Promise<StoreStock> {
  if (!insumoIds.length) return { estoque: {}, ultimoInventario: null };

  const invData = await fetchAllPages<any>((from, to) =>
    supabase
      .from("inventario_insumos")
      .select("insumo_id, data_inventario, quantidade")
      .eq("unidade", unitName)
      .in("insumo_id", insumoIds)
      .lte("data_inventario", ate)
      .order("data_inventario", { ascending: false })
      .range(from, to)
  );

  const latestInv: Record<string, { data: string; quantidade: number }> = {};
  let maxDate = "";
  invData.forEach(inv => {
    if (!latestInv[inv.insumo_id] || inv.data_inventario > latestInv[inv.insumo_id].data) {
      latestInv[inv.insumo_id] = { data: inv.data_inventario, quantidade: Number(inv.quantidade) };
    }
    if (inv.data_inventario > maxDate) maxDate = inv.data_inventario;
  });

  const movData = await fetchAllPages<any>((from, to) =>
    supabase
      .from("movimentacoes_estoque")
      .select("insumo_id, data_movimentacao, quantidade, origem, destino")
      .or(`origem.eq.${unitName},destino.eq.${unitName}`)
      .in("insumo_id", insumoIds)
      .lte("data_movimentacao", ate)
      .order("data_movimentacao", { ascending: true })
      .range(from, to)
  );

  const estoque: Record<string, number> = {};
  Object.keys(latestInv).forEach(id => { estoque[id] = latestInv[id].quantidade; });

  movData.forEach(mov => {
    const inv = latestInv[mov.insumo_id];
    if (inv && mov.data_movimentacao < inv.data) return;
    if (estoque[mov.insumo_id] === undefined) estoque[mov.insumo_id] = 0;
    if (mov.destino === unitName) estoque[mov.insumo_id] += Number(mov.quantidade);
    if (mov.origem === unitName) estoque[mov.insumo_id] -= Number(mov.quantidade);
  });

  return { estoque, ultimoInventario: maxDate || null };
}

function ListaComprasAutomatica() {
  const { user } = useAuth();
  const [insumos, setInsumos] = useState<Insumo[]>([]);
  const [filtrosAtivos, setFiltrosAtivos] = useState<string[]>([]);
  const [estoques, setEstoques] = useState<Record<string, StoreStock>>({});
  const [loadingInsumos, setLoadingInsumos] = useState(true);
  const [loadingEstoque, setLoadingEstoque] = useState(false);
  const [somenteComSugestao, setSomenteComSugestao] = useState(false);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        setLoadingInsumos(true);
        const { data, error } = await supabase
          .from("cadastro_insumos")
          .select("id, nome, tipo, estoque_nome, unidade_conversao, inventario_especial, config_estoque")
          .eq("ativo", true)
          .order("ordem", { ascending: true })
          .order("nome", { ascending: true });
        if (error) throw error;
        setInsumos(data || []);
      } catch (err) {
        console.error("Erro ao buscar insumos:", err);
        alert("Erro ao carregar os insumos.");
      } finally {
        setLoadingInsumos(false);
      }
    })();
  }, []);

  // Insumos que pertencem a algum filtro marcado e estão ativos em pelo menos uma das lojas.
  const insumosFiltrados = useMemo(() => {
    const filtros = FILTROS.filter(f => filtrosAtivos.includes(f.id));
    if (!filtros.length) return [];
    return insumos.filter(insumo =>
      filtros.some(f => f.match(insumo)) &&
      LOJAS.some(loja => insumo.config_estoque?.[loja.id]?.ativo === true)
    );
  }, [insumos, filtrosAtivos]);

  useEffect(() => {
    const ids = insumosFiltrados.map(i => i.id);
    if (!ids.length) { setEstoques({}); return; }
    let cancelado = false;
    (async () => {
      try {
        setLoadingEstoque(true);
        const hoje = getToday();
        const resultados = await Promise.all(LOJAS.map(loja => calcularEstoqueLoja(loja.name, ids, hoje)));
        if (cancelado) return;
        const mapa: Record<string, StoreStock> = {};
        LOJAS.forEach((loja, idx) => { mapa[loja.id] = resultados[idx]; });
        setEstoques(mapa);
      } catch (err) {
        console.error("Erro ao calcular estoque:", err);
        if (!cancelado) alert("Erro ao calcular o estoque das lojas.");
      } finally {
        if (!cancelado) setLoadingEstoque(false);
      }
    })();
    return () => { cancelado = true; };
  }, [insumosFiltrados]);

  const toggleFiltro = (id: string) =>
    setFiltrosAtivos(prev => prev.includes(id) ? prev.filter(f => f !== id) : [...prev, id]);

  // Linhas calculadas: estoque atual, mínimo, desejado e sugestão por loja.
  const linhas = useMemo(() => insumosFiltrados.map(insumo => {
    const porLoja = LOJAS.map(loja => {
      const config = insumo.config_estoque?.[loja.id] || {};
      const ativo = config.ativo === true;
      const atual = estoques[loja.id]?.estoque[insumo.id] || 0;
      const minimo = config.minimo ?? null;
      const desejado = config.desejado ?? null;
      const sugestao = ativo && desejado != null ? Math.max(0, Number(desejado) - atual) : 0;
      let status: "critico" | "atencao" | "ok" | "inativo" = "ok";
      if (!ativo) status = "inativo";
      else if (minimo != null && atual < Number(minimo)) status = "critico";
      else if (desejado != null && atual < Number(desejado)) status = "atencao";
      return { loja, ativo, atual, minimo, desejado, sugestao, status };
    });
    const total = porLoja.reduce((acc, l) => acc + l.sugestao, 0);
    return { insumo, porLoja, total };
  }), [insumosFiltrados, estoques]);

  const linhasVisiveis = somenteComSugestao ? linhas.filter(l => l.total > 0) : linhas;
  const totalItensComSugestao = linhas.filter(l => l.total > 0).length;

  async function enviarParaListaDeCompras() {
    const itens = linhas.filter(l => l.total > 0);
    if (!itens.length) {
      alert("Nenhum item com sugestão de compra.");
      return;
    }
    const filtrosLabel = FILTROS.filter(f => filtrosAtivos.includes(f.id)).map(f => f.label).join(", ");
    if (!window.confirm(`Enviar ${itens.length} item(ns) de ${filtrosLabel} para a Lista de Compras aberta?`)) return;

    setEnviando(true);
    try {
      let { data: lista, error } = await supabase.from("lista_compras_manual")
        .select("id").eq("status", "Aberta").order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      if (!lista) {
        const result = await supabase.from("lista_compras_manual")
          .insert({ nome: "Lista de Compras", user_id: user?.id || null, criado_por: `Criado pela Lista Automática - ${filtrosLabel}` })
          .select("id").single();
        if (result.error) throw result.error;
        lista = result.data;
      }

      const inserts: any[] = [];
      itens.forEach(({ insumo, porLoja }) => {
        porLoja.filter(l => l.sugestao > 0).forEach(l => {
          inserts.push({ lista_id: lista!.id, insumo_id: insumo.id, quantidade: l.sugestao, origem: l.loja.name });
        });
      });
      const { error: insertError } = await supabase.from("lista_compras_manual_itens").insert(inserts);
      if (insertError) throw insertError;
      alert("Itens enviados para a Lista de Compras.");
    } catch (err: any) {
      console.error("Erro ao enviar para a lista de compras:", err);
      alert(`Não foi possível enviar os itens: ${err.message || "erro inesperado"}`);
    } finally {
      setEnviando(false);
    }
  }

  const statusIcon = (status: string) => {
    switch (status) {
      case "critico": return <Icons.BsXCircleFill style={{ color: "#dc2626" }} title="Abaixo do mínimo" />;
      case "atencao": return <Icons.BsExclamationCircleFill style={{ color: "#eab308" }} title="Abaixo do desejado" />;
      case "ok": return <Icons.BsCheckCircleFill style={{ color: "#16a34a" }} title="Estoque ideal" />;
      default: return null;
    }
  };

  const fmt = (value: number | null, especial?: boolean | null) =>
    value == null ? "-" : `${formatQty(Number(value))}${especial ? "%" : ""}`;

  const carregando = loadingInsumos || loadingEstoque;

  return (
    <>
      <Helmet>
        <title>Lista de Compras - Automática</title>
      </Helmet>

      <div className="frequencia-container">
        <div className="frequencia-header">
          <div className="frequencia-title-group">
            <h1>Lista de Compras - Automática</h1>
            <p>Estoque atual das lojas e sugestão de compra com base na Configuração de Estoque (desejado − atual).</p>
          </div>
        </div>

        <div style={{ margin: "20px auto", maxWidth: "100%", padding: "0 20px" }}>
          {/* Filtros */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 16, marginBottom: 24, borderBottom: "2px solid #e2e8f0", paddingBottom: 16 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ fontWeight: 700, color: "#475569", fontSize: "1.2rem" }}>Filtros:</span>
              {FILTROS.map(filtro => {
                const ativo = filtrosAtivos.includes(filtro.id);
                return (
                  <label
                    key={filtro.id}
                    style={{
                      display: "inline-flex", alignItems: "center", gap: 8, padding: "10px 18px",
                      borderRadius: 8, cursor: "pointer", fontWeight: 700, fontSize: "1.2rem",
                      backgroundColor: ativo ? "#a17550" : "#f1f5f9", color: ativo ? "#fff" : "#64748b",
                      transition: "all 0.2s", userSelect: "none",
                    }}
                  >
                    <input type="checkbox" checked={ativo} onChange={() => toggleFiltro(filtro.id)} style={{ width: 18, height: 18, cursor: "pointer" }} />
                    {filtro.icon}
                    {filtro.label}
                  </label>
                );
              })}
            </div>

            {filtrosAtivos.length > 0 && (
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() => setSomenteComSugestao(v => !v)}
                  style={{ padding: "10px 16px", borderRadius: 8, border: "1px solid #cbd5e1", backgroundColor: somenteComSugestao ? "#f1f5f9" : "#fff", color: "#475569", fontWeight: 600, fontSize: "1.1rem", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 8 }}
                >
                  <Icons.BsFilter />
                  {somenteComSugestao ? "Mostrar todos" : "Só itens para comprar"}
                </button>
                <button
                  type="button"
                  onClick={() => void enviarParaListaDeCompras()}
                  disabled={enviando || carregando || totalItensComSugestao === 0}
                  style={{ padding: "10px 16px", border: 0, borderRadius: 8, background: "#16a34a", color: "#fff", fontWeight: 700, fontSize: "1.1rem", cursor: enviando ? "wait" : "pointer", display: "inline-flex", alignItems: "center", gap: 8, opacity: totalItensComSugestao === 0 ? 0.5 : 1 }}
                >
                  <Icons.BsCartCheck /> {enviando ? "Enviando..." : "Enviar para Lista de Compras"}
                </button>
              </div>
            )}
          </div>

          {filtrosAtivos.length > 0 && !carregando && (
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
              {LOJAS.map(loja => {
                const data = estoques[loja.id]?.ultimoInventario || null;
                return (
                  <div key={loja.id} style={{ backgroundColor: data ? "#eef2ff" : "#fff7ed", color: data ? "#4338ca" : "#c2410c", padding: "10px 16px", borderRadius: 8, fontSize: "1.1rem", fontWeight: 600, border: `1px solid ${data ? "#e0e7ff" : "#ffedd5"}`, display: "flex", alignItems: "center", gap: 8 }}>
                    {data ? <Icons.BsInfoCircleFill /> : <Icons.BsExclamationTriangleFill />}
                    {loja.name}: {data ? `inventário de ${formatDateBR(data)}` : "sem inventário base"}
                  </div>
                );
              })}
            </div>
          )}

          {filtrosAtivos.length === 0 ? (
            <div style={{ textAlign: "center", padding: 40, backgroundColor: "#f8fafc", borderRadius: 8 }}>
              <Icons.BsCart3 style={{ fontSize: "3rem", color: "#cbd5e1", marginBottom: 16 }} />
              <p style={{ color: "var(--text-muted)", fontSize: "1.2rem", margin: 0 }}>
                Marque um filtro acima para ver o estoque e a sugestão de compra.
              </p>
            </div>
          ) : carregando ? (
            <div style={{ display: "flex", justifyContent: "center", padding: 40 }}>
              <Icons.BsArrowClockwise className="spin" style={{ fontSize: "2rem", color: "var(--primary-color)" }} />
            </div>
          ) : linhasVisiveis.length === 0 ? (
            <div style={{ textAlign: "center", padding: 40, backgroundColor: "#f8fafc", borderRadius: 8 }}>
              <Icons.BsBoxSeam style={{ fontSize: "3rem", color: "#cbd5e1", marginBottom: 16 }} />
              <p style={{ color: "var(--text-muted)", fontSize: "1.2rem", margin: 0 }}>
                {somenteComSugestao ? "Nenhum item precisa de compra no momento." : "Nenhum item deste filtro está ativo nas lojas (veja Configuração de Estoque)."}
              </p>
            </div>
          ) : (
            <div className="freq-table-wrapper" style={{ overflowX: "auto", boxShadow: "0 4px 6px rgba(0,0,0,0.05)" }}>
              <table className="freq-table" style={{ minWidth: 1100 }}>
                <thead>
                  <tr>
                    <th rowSpan={2} style={{ width: 260, textAlign: "left", paddingLeft: 16, backgroundColor: "#f8fafc" }}>Item</th>
                    {LOJAS.map(loja => (
                      <th key={loja.id} colSpan={5} style={{ textAlign: "center", backgroundColor: loja.bgHeader }}>{loja.name}</th>
                    ))}
                    <th rowSpan={2} style={{ textAlign: "center", width: 120, backgroundColor: "#fef3c7" }}>Total a<br />Comprar</th>
                  </tr>
                  <tr>
                    {LOJAS.map(loja => (
                      <React.Fragment key={`sub-${loja.id}`}>
                        <th style={{ textAlign: "center", backgroundColor: loja.bgHeader }}>Atual</th>
                        <th style={{ textAlign: "center", backgroundColor: loja.bgHeader }}>Mínimo</th>
                        <th style={{ textAlign: "center", backgroundColor: loja.bgHeader }}>Desejado</th>
                        <th style={{ textAlign: "center", backgroundColor: loja.bgHeader }}>Status</th>
                        <th style={{ textAlign: "center", backgroundColor: loja.bgHeader }}>Sugestão</th>
                      </React.Fragment>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {linhasVisiveis.map(({ insumo, porLoja, total }) => (
                    <tr key={insumo.id}>
                      <td style={{ fontWeight: 600, paddingLeft: 16, fontSize: "1.2rem" }}>
                        {insumo.estoque_nome || insumo.nome}
                        {insumo.unidade_conversao && <span style={{ marginLeft: 6, color: "#94a3b8", fontSize: "1rem", fontWeight: 500 }}>({insumo.unidade_conversao})</span>}
                      </td>
                      {porLoja.map(l => l.ativo ? (
                        <React.Fragment key={l.loja.id}>
                          <td style={{ textAlign: "center", fontWeight: 700, fontSize: "1.3rem", borderLeft: "2px solid #f1f5f9" }}>{fmt(l.atual, insumo.inventario_especial)}</td>
                          <td style={{ textAlign: "center", color: "var(--text-muted)" }}>{fmt(l.minimo, insumo.inventario_especial)}</td>
                          <td style={{ textAlign: "center", color: "var(--text-muted)" }}>{fmt(l.desejado, insumo.inventario_especial)}</td>
                          <td style={{ textAlign: "center", fontSize: "1.4rem" }}>{statusIcon(l.status)}</td>
                          <td style={{ textAlign: "center", fontWeight: 700, fontSize: "1.3rem", color: l.sugestao > 0 ? "var(--primary-color)" : "var(--text-muted)" }}>{formatQty(l.sugestao)}</td>
                        </React.Fragment>
                      ) : (
                        <td key={l.loja.id} colSpan={5} style={{ textAlign: "center", color: "#94a3b8", fontStyle: "italic", borderLeft: "2px solid #f1f5f9" }}>Não ativo nesta loja</td>
                      ))}
                      <td style={{ textAlign: "center", fontWeight: 800, fontSize: "1.4rem", backgroundColor: total > 0 ? "#fffbeb" : undefined, color: total > 0 ? "#b45309" : "var(--text-muted)" }}>
                        {formatQty(total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export default ListaComprasAutomatica;
