import React, { useCallback, useEffect, useRef, useState } from "react";
import * as Icons from "react-icons/bs";
import supabase from "../services/supabase-client";
import { PERGUNTAS, TEXTOS, type Pergunta } from "../utils/roteiroEntrevista.ts";
import "../css/CadastroPessoas.css";

/*
 * Modal da entrevista: textos prontos + perguntas com a resposta do candidato.
 * As respostas ficam em entrevistas.respostas (jsonb: { id da pergunta: resposta }) e são salvas sozinhas:
 * 1 segundo depois de parar de digitar e ao fechar (botões ou clique fora). Se o salvamento falhar, o modal não fecha sem avisar.
 */

type Respostas = Record<string, string>;
type Status = "salvo" | "pendente" | "salvando" | "erro";

interface Props {
  entrevista: { id: number; nome: string; telefone: string | null; data: string };
  onClose: () => void;
}

const STATUS_INFO: Record<Status, { texto: string; cor: string }> = {
  salvo: { texto: "Respostas salvas", cor: "#065f46" },
  pendente: { texto: "Alterações não salvas", cor: "#92400e" },
  salvando: { texto: "Salvando...", cor: "#92400e" },
  erro: { texto: "Não foi possível salvar as respostas", cor: "#b91c1c" },
};

const campoStyle: React.CSSProperties = {
  padding: "10px",
  border: "1px solid var(--border-color)",
  borderRadius: "6px",
  fontFamily: "inherit",
  fontSize: "14px",
  lineHeight: 1.5,
  backgroundColor: "#fff",
  color: "var(--text-dark)",
};

function CampoResposta({ pergunta, valor, onChange }: { pergunta: Pergunta; valor: string; onChange: (v: string) => void }) {
  const { opcoes, numero } = pergunta;
  const id = `resp-${pergunta.id}`;

  if (opcoes) {
    return (
      <select id={id} value={valor} onChange={(e) => onChange(e.target.value)} style={{ ...campoStyle, width: "200px" }}>
        <option value="">Selecione</option>
        {/* Resposta salva quando o campo ainda era texto livre */}
        {valor && !opcoes.includes(valor) && <option value={valor}>{valor}</option>}
        {opcoes.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }

  if (numero) {
    const textoAntigo = valor !== "" && !/^\d+$/.test(valor);
    return (
      <>
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={numero.min}
          max={numero.max}
          step={1}
          value={textoAntigo ? "" : valor}
          onChange={(e) => {
            const v = e.target.value;
            if (e.target.validity.badInput || !/^\d*$/.test(v) || Number(v) > numero.max) return;
            onChange(v);
          }}
          onWheel={(e) => e.currentTarget.blur()} // rolar o modal não pode mudar o número
          style={{ ...campoStyle, width: "120px" }}
        />
        {textoAntigo && (
          <span style={{ fontSize: "13px", color: "var(--text-muted)" }}>Resposta anotada antes: {valor}</span>
        )}
      </>
    );
  }

  return <textarea id={id} rows={2} value={valor} onChange={(e) => onChange(e.target.value)} style={{ ...campoStyle, width: "100%", resize: "vertical" }} />;
}

export default function EntrevistaModal({ entrevista, onClose }: Props) {
  const { id } = entrevista;
  const [respostas, setRespostas] = useState<Respostas | null>(null);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("salvo");
  const [falhouAoFechar, setFalhouAoFechar] = useState(false);

  const atual = useRef<Respostas>({});
  const salvas = useRef<Respostas>({}); // última versão gravada no banco
  const cliqueComecouFora = useRef(false);
  const fila = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let ativo = true;
    (async () => {
      const { data, error } = await supabase.from("entrevistas").select("respostas").eq("id", id).single();
      if (!ativo) return;
      if (error) {
        console.error("Erro ao carregar respostas:", error);
        // 42703 = coluna não existe
        setErroCarga(
          error.code === "42703"
            ? "Falta atualizar o banco para guardar as respostas. Rode de novo o script supabase/entrevistas.sql no Supabase."
            : "Não foi possível carregar as respostas. Feche e abra de novo."
        );
        return;
      }
      atual.current = salvas.current = data.respostas || {};
      setRespostas(atual.current);
    })();
    return () => {
      ativo = false;
    };
  }, [id]);

  // Um salvamento por vez, sempre com a versão mais recente. Retorna false se falhar.
  const salvar = useCallback((): Promise<boolean> => {
    const tarefa = fila.current.then(async () => {
      const dados = atual.current;
      if (dados === salvas.current) return true;
      setStatus("salvando");
      let error: unknown = null;
      try {
        ({ error } = await supabase.from("entrevistas").update({ respostas: dados }).eq("id", id).select("id").single());
      } catch (e) {
        error = e;
      }
      if (error) {
        console.error("Erro ao salvar respostas:", error);
        setStatus("erro");
        return false;
      }
      salvas.current = dados;
      setStatus(atual.current === dados ? "salvo" : "pendente");
      return true;
    });
    fila.current = tarefa;
    return tarefa;
  }, [id]);

  useEffect(() => {
    if (!respostas || respostas === salvas.current) return;
    const timer = setTimeout(salvar, 1000);
    return () => clearTimeout(timer);
  }, [respostas, salvar]);

  useEffect(() => {
    const avisar = (e: BeforeUnloadEvent) => {
      if (atual.current === salvas.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", avisar);
    return () => {
      window.removeEventListener("beforeunload", avisar);
      salvar(); // saiu da página pelo menu com o modal aberto
    };
  }, [salvar]);

  const responder = (perguntaId: string, texto: string) => {
    atual.current = { ...atual.current, [perguntaId]: texto };
    setRespostas(atual.current);
    setStatus("pendente");
    setFalhouAoFechar(false);
  };

  const fechar = async () => {
    if (await salvar()) onClose();
    else setFalhouAoFechar(true);
  };

  const descartar = () => {
    atual.current = salvas.current;
    onClose();
  };

  return (
    // Clicar fora fecha (salvando antes). Arrastar o mouse de dentro para fora não conta como clique fora.
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        cliqueComecouFora.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (cliqueComecouFora.current && e.target === e.currentTarget) fechar();
      }}
    >
      <div
        className="modal-content"
        role="dialog"
        aria-modal="true"
        aria-labelledby="entrevista-titulo"
        style={{ maxWidth: "760px", maxHeight: "calc(100vh - 32px)", padding: 0, gap: 0, overflow: "hidden", textAlign: "left" }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "16px", padding: "20px 24px", borderBottom: "1px solid var(--border-color)" }}>
          <div>
            <h2 id="entrevista-titulo">{entrevista.nome}</h2>
            <p style={{ fontSize: "14px", color: "var(--text-muted)", marginTop: "4px" }}>
              {entrevista.data.split("-").reverse().join("/")}
              {entrevista.telefone && ` · ${entrevista.telefone}`}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={fechar} title="Fechar" aria-label="Fechar">
            <Icons.BsXLg />
          </button>
        </div>

        <div style={{ padding: "20px 24px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "20px", fontSize: "14px", lineHeight: 1.5 }}>
          {TEXTOS.map((t) => (
            <section key={t.titulo} style={{ padding: "14px 16px", backgroundColor: "#faf7f2", border: "1px solid var(--border-color)", borderRadius: "8px" }}>
              <h3 style={{ fontSize: "15px", color: "var(--secondary-color)", marginBottom: "6px" }}>{t.titulo}</h3>
              <p style={{ whiteSpace: "pre-wrap", color: "var(--text-dark)" }}>{t.texto}</p>
            </section>
          ))}

          {TEXTOS.length === 0 && PERGUNTAS.length === 0 && (
            <p style={{ color: "var(--text-muted)" }}>Os textos e as perguntas da entrevista ainda não foram incluídos.</p>
          )}

          {erroCarga ? (
            <p role="alert" style={{ color: "#b91c1c", fontWeight: 600 }}>{erroCarga}</p>
          ) : !respostas ? (
            <p style={{ color: "var(--text-muted)" }}>Carregando respostas...</p>
          ) : (
            PERGUNTAS.map((p) => (
              <div className="form-group" key={p.id}>
                <label htmlFor={`resp-${p.id}`} style={{ fontSize: "14px" }}>{p.pergunta}</label>
                <CampoResposta pergunta={p} valor={respostas[p.id] || ""} onChange={(v) => responder(p.id, v)} />
              </div>
            ))
          )}
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", flexWrap: "wrap", gap: "12px", padding: "14px 24px", borderTop: "1px solid var(--border-color)" }}>
          {respostas && PERGUNTAS.length > 0 && (
            <span role="status" style={{ marginRight: "auto", fontSize: "13px", fontWeight: 600, color: STATUS_INFO[status].cor }}>
              {STATUS_INFO[status].texto}
            </span>
          )}
          {falhouAoFechar && (
            <button type="button" className="cancel-btn" onClick={descartar}>Fechar sem salvar</button>
          )}
          <button type="button" className="primary-btn" style={{ marginTop: 0 }} onClick={fechar} disabled={status === "salvando"}>
            {status === "erro" ? "Tentar salvar e fechar" : "Fechar"}
          </button>
        </div>
      </div>
    </div>
  );
}
