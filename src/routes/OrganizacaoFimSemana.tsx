import React, { useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import * as Icons from "react-icons/bs";
import { Navigate } from "react-router-dom";
import "../css/Frequencia.css";
import "../css/GeradorEscala.css";
import "../css/OrganizacaoFimSemana.css";
import supabase from "../services/supabase-client";
import { useAuth } from "../AuthProvider";

/*
 * Organização Fim de Semana (RH, só admins)
 * Escala fixa de sábado e domingo, sem datas: quem trabalha em cada loja em cada dia.
 * Um painel por loja, com uma coluna para sábado e outra para domingo.
 * Cada funcionário pode estar em só uma loja por dia. Pessoas avulsas (sem cadastro) também podem ser incluídas.
 * Abaixo, uma tabela de folgas por loja (estilo planilha): horários de 12:00 a 19:00 em meias horas nas linhas,
 * Sáb e Dom em blocos, e colunas com o nome de quem está de folga em cada horário. Num bloco marcado, o primeiro
 * horário é a saída e o último é a volta (não conta como fora); bloco de um horário só = 30 min fora. A coluna "Na loja" mostra quantas pessoas ficam trabalhando em cada horário (1 = sozinha, 0 = loja vazia).
 * A escala é montada na tela e gravada ao clicar em "Salvar".
 * Tabela: fim_semana_escala (dia, loja, employee_id, nome_avulso, intervalos).
 */

const LOJAS = ["Loja Ahu", "Loja Alto XV"];

type Dia = "sabado" | "domingo";

// Altura de uma linha de pessoa e espaço entre linhas (precisa bater com .fds-row / .fds-dia-lista no CSS)
const ROW_HEIGHT = 40;
const ROW_GAP = 8;

const DIAS: { id: Dia; label: string }[] = [
  { id: "sabado", label: "Sábado" },
  { id: "domingo", label: "Domingo" },
];

// Início de cada meia hora entre 12:00 e 19:00
const SLOTS: string[] = Array.from({ length: 14 }, (_, i) => {
  const min = 12 * 60 + i * 30;
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${min % 60 === 0 ? "00" : "30"}`;
});

const slotEnd = (slot: string) => {
  const [h, m] = slot.split(":").map(Number);
  const min = h * 60 + m + 30;
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
};

// Junta slots seguidos: ["14:00","14:30","16:00"] -> ["14:00–15:00", "16:00–16:30"]
const juntarFaixas = (slots: string[]) => {
  const idx = slots
    .map((s) => SLOTS.indexOf(s))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b);
  const faixas: string[] = [];
  let start = -1;
  let prev = -1;
  idx.forEach((i) => {
    if (start === -1) {
      start = i;
    } else if (i !== prev + 1) {
      faixas.push(`${SLOTS[start]}–${slotEnd(SLOTS[prev])}`);
      start = i;
    }
    prev = i;
  });
  if (start !== -1) faixas.push(`${SLOTS[start]}–${slotEnd(SLOTS[prev])}`);
  return faixas;
};

// Blocos de slots seguidos marcados: [[início, fim], ...] em índices de SLOTS
const blocosFolga = (slots: string[]) => {
  const idx = slots
    .map((s) => SLOTS.indexOf(s))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b);
  const blocos: [number, number][] = [];
  idx.forEach((i) => {
    const ultimo = blocos[blocos.length - 1];
    if (ultimo && i === ultimo[1] + 1) ultimo[1] = i;
    else blocos.push([i, i]);
  });
  return blocos;
};

// Slots em que a pessoa está realmente fora da loja.
// Num bloco marcado, o último horário é o da volta (não conta como fora).
// Bloco de um único horário = 30 min fora naquele horário.
const slotsFora = (slots: string[]) => {
  const fora: string[] = [];
  blocosFolga(slots).forEach(([ini, fim]) => {
    const ate = fim > ini ? fim - 1 : fim;
    for (let i = ini; i <= ate; i++) fora.push(SLOTS[i]);
  });
  return fora;
};

// Texto "saída–volta" de cada bloco: ["13:00–13:30", "15:00–15:30"]
const faixasSaidaVolta = (slots: string[]) =>
  blocosFolga(slots).map(([ini, fim]) =>
    fim > ini ? `${SLOTS[ini]}–${SLOTS[fim]}` : `${SLOTS[ini]}–${slotEnd(SLOTS[ini])}`
  );

const ordenarSlots = (slots: string[]) => [...slots].sort((a, b) => SLOTS.indexOf(a) - SLOTS.indexOf(b));

interface Profile {
  id: string;
  name: string;
  ativo?: boolean | null;
}

interface Escala {
  key: string;
  dia: Dia;
  loja: string;
  employee_id: string | null;
  nome_avulso: string | null;
  intervalos: string[]; // slots de folga (início de cada meia hora)
}

let keySeq = 0;
const newKey = () => `n${Date.now()}_${keySeq++}`;

const snapshotOf = (rows: Escala[]) =>
  JSON.stringify(
    rows
      .map((r) => [r.dia, r.loja, r.employee_id, r.nome_avulso, ordenarSlots(r.intervalos || [])])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  );

export default function OrganizacaoFimSemana() {
  const { user, isAdmin, loading: authLoading } = useAuth();

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [rows, setRows] = useState<Escala[]>([]);
  const [savedSnapshot, setSavedSnapshot] = useState("[]");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Modal da mensagem de folgas (null = fechado)
  const [msgFolgas, setMsgFolgas] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [msgTitulo, setMsgTitulo] = useState("Mensagem de folgas");

  // Formulário de pessoa avulsa por coluna (key: dia_loja)
  const [avulsoInput, setAvulsoInput] = useState<Record<string, string>>({});

  const dirty = useMemo(() => snapshotOf(rows) !== savedSnapshot, [rows, savedSnapshot]);

  const profileName = (id: string | null) => profiles.find((p) => p.id === id)?.name || "(funcionário inativo)";

  // ---------- Carregamento ----------

  async function fetchEscala(): Promise<Escala[]> {
    const { data, error: err } = await supabase
      .from("fim_semana_escala")
      .select("id, dia, loja, employee_id, nome_avulso, intervalos")
      .order("id", { ascending: true });
    if (err) throw err;
    return (data || []).map((r: any) => ({
      key: `db${r.id}`,
      dia: r.dia,
      loja: r.loja,
      employee_id: r.employee_id,
      nome_avulso: r.nome_avulso,
      intervalos: Array.isArray(r.intervalos) ? r.intervalos : [],
    }));
  }

  async function loadEscala() {
    const list = await fetchEscala();
    setRows(list);
    setSavedSnapshot(snapshotOf(list));
  }

  useEffect(() => {
    if (!isAdmin) return;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        const profilesRes = await supabase.from("profiles").select("id, name, ativo").order("name", { ascending: true });
        if (profilesRes.error) throw profilesRes.error;
        setProfiles((profilesRes.data || []).filter((p: any) => p.ativo !== false));
        await loadEscala();
      } catch (e: any) {
        setError(`Erro ao carregar dados: ${e.message || e}`);
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  // Aviso ao fechar a aba com alterações não salvas
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  // ---------- Escala ----------

  const novaLinha = (dia: Dia, loja: string, employeeId: string | null, nomeAvulso: string | null): Escala => ({
    key: newKey(),
    dia,
    loja,
    employee_id: employeeId,
    nome_avulso: nomeAvulso,
    intervalos: [],
  });

  const addEmployee = (dia: Dia, loja: string, employeeId: string) => {
    if (!employeeId) return;
    if (rows.some((r) => r.dia === dia && r.employee_id === employeeId)) return; // uma loja por dia
    setRows((prev) => [...prev, novaLinha(dia, loja, employeeId, null)]);
  };

  const addAvulso = (dia: Dia, loja: string) => {
    const k = `${dia}_${loja}`;
    const nome = (avulsoInput[k] || "").trim();
    if (!nome) return;
    setRows((prev) => [...prev, novaLinha(dia, loja, null, nome)]);
    setAvulsoInput((prev) => ({ ...prev, [k]: "" }));
  };


  const removeRow = (key: string) => setRows((prev) => prev.filter((r) => r.key !== key));

  // ---------- Grade de folgas ----------

  // Clicar e arrastar na coluna de uma pessoa: o primeiro clique define se está marcando ou desmarcando
  const [pintando, setPintando] = useState<{ key: string; folga: boolean } | null>(null);

  useEffect(() => {
    const stop = () => setPintando(null);
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  const setFolga = (key: string, slot: string, folga: boolean) =>
    setRows((prev) =>
      prev.map((r) => {
        if (r.key !== key) return r;
        const tem = r.intervalos.includes(slot);
        if (folga === tem) return r;
        const intervalos = folga ? [...r.intervalos, slot] : r.intervalos.filter((s) => s !== slot);
        return { ...r, intervalos: ordenarSlots(intervalos) };
      })
    );

  const clearEscala = () => {
    if (rows.length === 0) return;
    if (!window.confirm("Remover todas as pessoas da escala? (só é gravado ao clicar em Salvar)")) return;
    setRows([]);
  };

  const discardChanges = async () => {
    if (!window.confirm("Descartar as alterações e voltar ao que está salvo?")) return;
    try {
      await loadEscala();
    } catch (e: any) {
      setError(`Erro ao recarregar: ${e.message || e}`);
    }
  };

  const saveEscala = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    const backup = await fetchEscala().catch(() => null);
    const toInsert = (list: Escala[]) =>
      list.map((r) => ({
        dia: r.dia,
        loja: r.loja,
        employee_id: r.employee_id,
        nome_avulso: r.employee_id ? null : r.nome_avulso,
        intervalos: ordenarSlots(r.intervalos || []),
        user_id: user?.id ?? null,
      }));
    try {
      const del = await supabase.from("fim_semana_escala").delete().gte("id", 0);
      if (del.error) throw del.error;
      if (rows.length > 0) {
        const ins = await supabase.from("fim_semana_escala").insert(toInsert(rows));
        if (ins.error) {
          // Devolve o que estava salvo antes
          if (backup && backup.length > 0) {
            await supabase.from("fim_semana_escala").insert(toInsert(backup));
          }
          throw ins.error;
        }
      }
      await loadEscala();
      setMessage("Escala do fim de semana salva.");
    } catch (e: any) {
      setError(`Erro ao salvar: ${e.message || e}`);
    } finally {
      setSaving(false);
    }
  };

  const rowName = (r: Escala) => (r.employee_id ? profileName(r.employee_id) : r.nome_avulso || "Avulso");

  const copyText = async () => {
    const lines: string[] = ["*Escala Fim de Semana*"];
    DIAS.forEach(({ id, label }) => {
      lines.push("", `*${label}*`);
      LOJAS.forEach((loja) => {
        const list = rows.filter((r) => r.dia === id && r.loja === loja);
        lines.push(`${loja}:`);
        if (list.length === 0) lines.push("  (ninguém)");
        list.forEach((r) => {
          const folga = faixasSaidaVolta(r.intervalos || []);
          lines.push(`  • ${rowName(r)}${folga.length > 0 ? ` (folga ${folga.join(", ")})` : ""}`);
        });
      });
    });
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setMessage("Texto copiado. É só colar no WhatsApp.");
    } catch {
      setError("Não foi possível copiar o texto.");
    }
  };

  // ---------- Mensagem de folgas (WhatsApp) ----------

  // Sem loja = mensagem geral (todas as lojas); com loja = só daquela loja
  const montarMensagemFolgas = (lojaUnica?: string) => {
    const faixa = ([ini, fim]: [number, number]) =>
      fim > ini ? `${SLOTS[ini]} às ${SLOTS[fim]}` : `${SLOTS[ini]} às ${slotEnd(SLOTS[ini])}`;

    const lojas = lojaUnica ? [lojaUnica] : LOJAS;
    const lines: string[] = [`*Horários de folga – ${lojaUnica || "Fim de semana"}*`];
    let temFolga = false;
    let temEscala = false;

    lojas.forEach((loja) => {
      const blocosLoja: string[] = [];
      DIAS.forEach(({ id, label }) => {
        const list = rows.filter((r) => r.dia === id && r.loja === loja);
        if (list.length === 0) return;
        temEscala = true;
        const pessoas = list
          .map((r) => ({ nome: rowName(r), blocos: blocosFolga(r.intervalos || []) }))
          .sort((a, b) => {
            const sa = a.blocos.length ? a.blocos[0][0] : Infinity;
            const sb = b.blocos.length ? b.blocos[0][0] : Infinity;
            return sa - sb || a.nome.localeCompare(b.nome);
          });
        blocosLoja.push(`_${label}_`);
        pessoas.forEach((p) => {
          if (p.blocos.length > 0) temFolga = true;
          blocosLoja.push(
            `• ${p.nome}: ${p.blocos.length > 0 ? p.blocos.map(faixa).join(" e ") : "sem folga marcada"}`
          );
        });
      });
      if (blocosLoja.length === 0) return;
      // Na mensagem de uma loja só, o nome da loja já está no título
      if (lojaUnica) lines.push(...blocosLoja);
      else lines.push("", `*${loja}*`, ...blocosLoja);
    });

    if (!temEscala) lines.push("", lojaUnica ? "Ninguém escalado nesta loja no fim de semana." : "Ninguém escalado no fim de semana.");
    else if (!temFolga) lines.push("", "Nenhuma folga marcada ainda.");
    return lines.join("\n");
  };

  const abrirMensagemFolgas = (lojaUnica?: string) => {
    setCopiado(false);
    setMsgTitulo(lojaUnica ? `Mensagem de folgas – ${lojaUnica}` : "Mensagem de folgas");
    setMsgFolgas(montarMensagemFolgas(lojaUnica));
  };

  const copiarMensagemFolgas = async () => {
    try {
      await navigator.clipboard.writeText(msgFolgas || "");
      setCopiado(true);
    } catch {
      setError("Não foi possível copiar o texto.");
    }
  };

  const abrirWhatsApp = () => {
    window.open(`https://wa.me/?text=${encodeURIComponent(msgFolgas || "")}`, "_blank", "noopener,noreferrer");
  };

  // Funcionários ativos que ainda não estão em nenhuma loja, por dia
  const semEscala = useMemo(() => {
    const result: Record<Dia, Profile[]> = { sabado: [], domingo: [] };
    DIAS.forEach(({ id }) => {
      const escalados = new Set(rows.filter((r) => r.dia === id).map((r) => r.employee_id));
      result[id] = profiles.filter((p) => !escalados.has(p.id));
    });
    return result;
  }, [rows, profiles]);

  // Resumo por pessoa: onde cada uma está no sábado e no domingo
  const resumo = useMemo(() => {
    const map: Record<string, { nome: string; porDia: Partial<Record<Dia, string>> }> = {};
    rows.forEach((r) => {
      const id = r.employee_id || `avulso:${(r.nome_avulso || "").toLowerCase()}`;
      if (!map[id]) map[id] = { nome: rowName(r), porDia: {} };
      const atual = map[id].porDia[r.dia];
      map[id].porDia[r.dia] = atual ? `${atual}, ${r.loja}` : r.loja;
    });
    return Object.values(map).sort((a, b) => a.nome.localeCompare(b.nome));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, profiles]);

  // ---------- Render ----------

  if (authLoading) return null;
  if (!isAdmin) return <Navigate to="/" replace />;

  // Tabela de folgas de uma loja: horários nas linhas, uma coluna por pessoa escalada naquele dia
  const renderFolgasLoja = (loja: string) => {
    const porDia = DIAS.map(({ id, label }) => ({
      id,
      label,
      list: rows.filter((r) => r.dia === id && r.loja === loja),
    }));
    const nCols = Math.max(1, ...porDia.map((d) => d.list.length));
    const totalCols = 2 + nCols + 1;

    return (
      <div className="fds-folgas-wrap" key={loja}>
        <div className="fds-folgas-scroll">
          <table className="fds-folgas">
            <thead>
              <tr>
                <th className="fds-folgas-titulo" colSpan={totalCols}>
                  <div className="fds-folgas-titulo-inner">
                    <span>{loja}</span>
                    <button
                      className="fds-wa-btn"
                      onClick={() => abrirMensagemFolgas(loja)}
                      title={`Mensagem de folgas só da ${loja}`}
                    >
                      <Icons.BsWhatsapp /> WhatsApp {loja}
                    </button>
                  </div>
                </th>
              </tr>
            </thead>
            {porDia.map(({ id, label, list }) => {
              const diaCurto = label.slice(0, 3);
              if (list.length === 0) {
                return (
                  <tbody className="fds-folgas-dia" key={id}>
                    <tr>
                      <td className="fds-folgas-diacell">{diaCurto}</td>
                      <td className="fds-folgas-vazio" colSpan={totalCols - 1}>
                        Ninguém escalado no {label.toLowerCase()}.
                      </td>
                    </tr>
                  </tbody>
                );
              }

              const sobra = nCols - list.length;
              const foraPorPessoa = list.map((r) => new Set(slotsFora(r.intervalos)));
              const naLoja = SLOTS.map((s) => foraPorPessoa.filter((fora) => !fora.has(s)).length);
              // Quem fica sozinha em cada slot (quando só 1 pessoa está na loja)
              const sozinhaEm = SLOTS.map((s, i) =>
                naLoja[i] === 1 ? list.find((_, pi) => !foraPorPessoa[pi].has(s)) || null : null
              );
              // Junta slots seguidos com a mesma pessoa sozinha
              const sozinha: { faixa: string; nome: string }[] = [];
              let ini = -1;
              SLOTS.forEach((_, i) => {
                const pessoa = sozinhaEm[i];
                if (pessoa && ini === -1) ini = i;
                const proxima = i + 1 < SLOTS.length ? sozinhaEm[i + 1] : null;
                if (pessoa && proxima !== pessoa) {
                  sozinha.push({ faixa: `${SLOTS[ini]}–${slotEnd(SLOTS[i])}`, nome: rowName(pessoa) });
                  ini = -1;
                }
              });
              const vazia = juntarFaixas(SLOTS.filter((_, i) => naLoja[i] === 0));

              return (
                <tbody className="fds-folgas-dia" key={id}>
                  <tr className="fds-folgas-cab">
                    <td className="fds-folgas-diacell" rowSpan={SLOTS.length + 1}>
                      {diaCurto}
                    </td>
                    <th>Horário</th>
                    {list.map((r) => (
                      <th key={r.key} className="fds-folgas-pessoa" title={rowName(r)}>
                        {rowName(r)}
                      </th>
                    ))}
                    {sobra > 0 && <th colSpan={sobra}></th>}
                    <th>Na loja</th>
                  </tr>
                  {SLOTS.map((s, si) => {
                    const n = naLoja[si];
                    return (
                      <tr key={s}>
                        <td className="fds-folgas-hora">{s}</td>
                        {list.map((r) => {
                          const folga = r.intervalos.includes(s);
                          return (
                            <td
                              key={r.key}
                              className={`fds-folgas-cell ${folga ? "marcada" : ""}`}
                              title={`${rowName(r)} · ${s}${folga ? " · folga" : ""}`}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                setPintando({ key: r.key, folga: !folga });
                                setFolga(r.key, s, !folga);
                              }}
                              onMouseEnter={() => {
                                if (pintando && pintando.key === r.key) setFolga(r.key, s, pintando.folga);
                              }}
                            >
                              {folga ? rowName(r) : ""}
                            </td>
                          );
                        })}
                        {sobra > 0 && <td className="fds-folgas-sobra" colSpan={sobra}></td>}
                        <td
                          className={`fds-folgas-count ${n === 0 ? "vazia" : n === 1 ? "sozinha" : ""}`}
                          title={
                            n === 0
                              ? "loja vazia"
                              : n === 1 && sozinhaEm[si]
                              ? `sozinha: ${rowName(sozinhaEm[si] as Escala)}`
                              : `${n} pessoas`
                          }
                        >
                          {n}
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="fds-folgas-resumo">
                    <td colSpan={totalCols}>
                      {sozinha.length === 0 && vazia.length === 0 ? (
                        <span className="fds-folgas-ok">{label}: sempre 2 ou mais pessoas na loja.</span>
                      ) : (
                        <>
                          {sozinha.length > 0 && (
                            <div className="fds-alerta fds-alerta-sozinha">
                              <div className="fds-alerta-titulo">{label} · Sozinha na loja</div>
                              <ul className="fds-alerta-lista">
                                {sozinha.map((item) => (
                                  <li key={item.faixa}>
                                    <strong>{item.faixa}</strong>: só {item.nome} na loja
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {vazia.length > 0 && (
                            <div className="fds-alerta fds-alerta-vazia">
                              <div className="fds-alerta-titulo">{label} · Loja vazia</div>
                              <ul className="fds-alerta-lista">
                                {vazia.map((faixa) => (
                                  <li key={faixa}>
                                    <strong>{faixa}</strong>: ninguém na loja
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                </tbody>
              );
            })}
          </table>
        </div>
      </div>
    );
  };

  // Maior número de pessoas em qualquer loja/dia (mínimo 1) -> altura mínima das listas
  const maxPessoas = Math.max(
    1,
    ...LOJAS.flatMap((loja) => DIAS.map(({ id }) => rows.filter((r) => r.dia === id && r.loja === loja).length))
  );
  const alturaLista = maxPessoas * ROW_HEIGHT + (maxPessoas - 1) * ROW_GAP;

  const renderDiaColuna = (loja: string, dia: Dia, label: string) => {
    const list = rows.filter((r) => r.dia === dia && r.loja === loja);
    const disponiveis = semEscala[dia];
    const avulsoKey = `${dia}_${loja}`;

    return (
      <div className="fds-dia" key={dia}>
        {/* Lista de quem já está escalado */}
        <div className="fds-dia-col">
          <div className="fds-dia-header">
            <span className="fds-dia-name">{label}</span>
            <span className="fds-dia-meta">{list.length} pessoa(s)</span>
          </div>

          {/* Altura mínima igual em todas as lojas/dias, para os campos de adicionar ficarem alinhados */}
          <div className="fds-dia-lista" style={{ minHeight: alturaLista }}>
            {list.length === 0 && <p className="fds-empty">Ninguém escalado.</p>}

            {list.map((r) => (
              <div className="fds-row" key={r.key}>
                <span className="fds-row-name" title={rowName(r)}>
                  <span className="fds-row-nome-txt">{rowName(r)}</span>
                  {!r.employee_id && <span className="escala-temp-badge">avulso</span>}
                </span>
                <button className="fds-icon-btn fds-icon-danger" title="Remover" onClick={() => removeRow(r.key)}>
                  <Icons.BsTrash />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Controles de adicionar, fora da lista */}
        <div className="fds-add">
          <span className="fds-add-label">Adicionar no {label.toLowerCase()}</span>
          <select
            className="fds-input"
            value=""
            onChange={(e) => addEmployee(dia, loja, e.target.value)}
            disabled={disponiveis.length === 0}
          >
            <option value="">
              {disponiveis.length === 0 ? "Todos já escalados neste dia" : "+ Adicionar funcionário"}
            </option>
            {disponiveis.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <form
            className="fds-avulso-form"
            onSubmit={(e) => {
              e.preventDefault();
              addAvulso(dia, loja);
            }}
          >
            <input
              className="fds-input"
              placeholder="Pessoa avulsa (nome)"
              value={avulsoInput[avulsoKey] || ""}
              onChange={(e) => setAvulsoInput((prev) => ({ ...prev, [avulsoKey]: e.target.value }))}
            />
            <button
              type="submit"
              className="escala-btn"
              disabled={!(avulsoInput[avulsoKey] || "").trim()}
              title="Adicionar pessoa avulsa"
            >
              <Icons.BsPlus />
            </button>
          </form>
        </div>
      </div>
    );
  };

  return (
    <>
      <Helmet>
        <title>Organização Fim de Semana</title>
      </Helmet>

      <div className="frequencia-container escala-container fds-container">
        <div className="frequencia-header">
          <div className="frequencia-title-group">
            <h1>Organização Fim de Semana</h1>
            <p>Monte quem trabalha em cada loja no sábado e no domingo.</p>
          </div>
          <div className="escala-header-actions">
            <span className={`escala-draft-badge ${dirty ? "pending" : "synced"}`}>
              {dirty ? (
                <>
                  <Icons.BsPencil /> Alterações não salvas
                </>
              ) : (
                <>
                  <Icons.BsCheckCircle /> Salvo
                </>
              )}
            </span>
            {dirty && (
              <button className="escala-btn" onClick={discardChanges} disabled={saving}>
                <Icons.BsArrowCounterclockwise /> Descartar
              </button>
            )}
            <button className="escala-btn escala-btn-primary" onClick={saveEscala} disabled={saving || !dirty}>
              <Icons.BsSave /> {saving ? "Salvando..." : "Salvar"}
            </button>
          </div>
        </div>

        {error && (
          <div className="escala-alert error">
            <span>{error}</span>
            <button className="escala-alert-close" onClick={() => setError(null)} title="Fechar">
              <Icons.BsX />
            </button>
          </div>
        )}
        {message && (
          <div className="escala-alert ok">
            <span>{message}</span>
            <button className="escala-alert-close" onClick={() => setMessage(null)} title="Fechar">
              <Icons.BsX />
            </button>
          </div>
        )}

        {loading ? (
          <div className="fds-loading">Carregando...</div>
        ) : (
          <>
            <div className="fds-toolbar">
              <span className="fds-sem-escala">
                Sem escala no sábado: <strong>{semEscala.sabado.length}</strong> · no domingo:{" "}
                <strong>{semEscala.domingo.length}</strong>
              </span>
              <div className="fds-toolbar-actions">
                <button className="escala-btn" onClick={copyText} disabled={rows.length === 0}>
                  <Icons.BsWhatsapp /> Copiar texto
                </button>
                <button className="escala-btn" onClick={clearEscala} disabled={rows.length === 0}>
                  <Icons.BsEraser /> Limpar
                </button>
              </div>
            </div>

            <div className="fds-lojas-grid">
              {LOJAS.map((loja) => (
                <div className="escala-panel fds-loja" key={loja}>
                  <h3>
                    <span className="fds-loja-name">
                      <Icons.BsShop /> {loja}
                    </span>
                    <span className="fds-loja-meta">{rows.filter((r) => r.loja === loja).length} escalação(ões)</span>
                  </h3>
                  <div className="fds-loja-dias">
                    {DIAS.map(({ id, label }) => renderDiaColuna(loja, id, label))}
                  </div>
                </div>
              ))}
            </div>

            <div className="escala-panel fds-folgas-panel">
              <h3>
                <span className="fds-loja-name">
                  <Icons.BsCupHot /> Folgas
                </span>
                <span className="fds-folgas-topo">
                  <span className="fds-loja-meta">
                    Marque a pessoa do horário em que sai até o horário em que volta.
                  </span>
                  <button className="escala-btn" onClick={() => abrirMensagemFolgas()}>
                    <Icons.BsWhatsapp /> Mensagem de folgas
                  </button>
                </span>
              </h3>
              <div className="fds-folgas-grid">{LOJAS.map((loja) => renderFolgasLoja(loja))}</div>
            </div>

            <div className="escala-panel fds-resumo">
              <h3>Pessoas na escala</h3>
              {resumo.length === 0 ? (
                <p className="fds-empty">Ninguém na escala ainda.</p>
              ) : (
                <table className="fds-table">
                  <thead>
                    <tr>
                      <th>Pessoa</th>
                      <th>Sábado</th>
                      <th>Domingo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resumo.map((p) => (
                      <tr key={p.nome}>
                        <td>{p.nome}</td>
                        <td>{p.porDia.sabado || "—"}</td>
                        <td>{p.porDia.domingo || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>

      {/* Modal da mensagem de folgas */}
      {msgFolgas !== null && (
        <div className="escala-modal-overlay" onClick={() => setMsgFolgas(null)}>
          <div className="escala-modal fds-msg-modal" onClick={(e) => e.stopPropagation()}>
            <h2>
              <Icons.BsWhatsapp /> {msgTitulo}
            </h2>
            <p className="escala-modal-note">Confira e edite se precisar antes de copiar ou enviar.</p>
            <textarea
              className="fds-msg-textarea"
              value={msgFolgas}
              onChange={(e) => {
                setMsgFolgas(e.target.value);
                setCopiado(false);
              }}
              rows={16}
            />
            <div className="escala-modal-actions">
              <button className="escala-btn" onClick={() => setMsgFolgas(null)}>
                Fechar
              </button>
              <button className="escala-btn" onClick={abrirWhatsApp}>
                <Icons.BsWhatsapp /> Abrir no WhatsApp
              </button>
              <button className="escala-btn escala-btn-primary" onClick={copiarMensagemFolgas}>
                {copiado ? (
                  <>
                    <Icons.BsCheck2 /> Copiado!
                  </>
                ) : (
                  <>
                    <Icons.BsClipboard /> Copiar
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
