import React, { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import * as Icons from "react-icons/bs";
import supabase from "../services/supabase-client";
import { useAuth } from "../AuthProvider";
import ConfirmModal from "../components/ConfirmModal";
import EntrevistaModal from "../components/EntrevistaModal.tsx";
import "../css/CadastroPessoas.css";

/*
 * Entrevistas (RH, só admins)
 * Tabela simples de entrevistas com candidatos: cadastrar, editar e excluir.
 * Clicar na linha abre a entrevista (EntrevistaModal); textos e perguntas ficam em utils/roteiroEntrevista.ts.
 * Tabela: entrevistas (script em supabase/entrevistas.sql).
 */

interface Entrevista {
  id: number;
  nome: string;
  telefone: string | null;
  data: string;
}

const FORM_VAZIO = { nome: "", telefone: "", data: "" };

// Dia de hoje no fuso local (toISOString usaria UTC e viraria o dia à noite)
const hoje = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const campoStyle: React.CSSProperties = {
  width: "100%",
  padding: "10px",
  border: "1px solid var(--border-color)",
  borderRadius: "6px",
  fontFamily: "inherit",
  fontSize: "14px",
  backgroundColor: "#fff",
  color: "var(--text-dark)",
};

const formatarData = (data: string) => data.split("-").reverse().join("/");

export default function Entrevistas() {
  const { user, isAdmin } = useAuth();

  const [entrevistas, setEntrevistas] = useState<Entrevista[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  const [modalAberto, setModalAberto] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState(FORM_VAZIO);
  const [salvando, setSalvando] = useState(false);
  const [erroForm, setErroForm] = useState<string | null>(null);
  const [excluir, setExcluir] = useState<Entrevista | null>(null);
  const [aberta, setAberta] = useState<Entrevista | null>(null);

  async function carregar() {
    setLoading(true);
    setErro(null);
    const { data, error } = await supabase
      .from("entrevistas")
      .select("id, nome, telefone, data")
      .order("data", { ascending: false })
      .order("id", { ascending: false });
    if (error) {
      console.error("Erro ao carregar entrevistas:", error);
      // 42P01 / PGRST205 = tabela não existe
      setErro(
        error.code === "42P01" || error.code === "PGRST205"
          ? "A tabela de entrevistas ainda não existe. Rode o script supabase/entrevistas.sql no Supabase."
          : "Não foi possível carregar as entrevistas."
      );
    } else {
      setEntrevistas(data || []);
    }
    setLoading(false);
  }

  useEffect(() => {
    if (isAdmin) carregar();
  }, [isAdmin]);

  const mudar = (campo: keyof typeof FORM_VAZIO, valor: string) =>
    setForm((prev) => ({ ...prev, [campo]: valor }));

  const abrirNova = () => {
    setEditId(null);
    setForm({ ...FORM_VAZIO, data: hoje() });
    setErroForm(null);
    setModalAberto(true);
  };

  const abrirEdicao = (e: Entrevista) => {
    setEditId(e.id);
    setForm({ nome: e.nome, telefone: e.telefone || "", data: e.data });
    setErroForm(null);
    setModalAberto(true);
  };

  async function salvar(ev: React.FormEvent) {
    ev.preventDefault();
    if (!form.nome.trim()) {
      setErroForm("Informe o nome do candidato.");
      return;
    }
    setSalvando(true);
    setErroForm(null);

    const dados = {
      nome: form.nome.trim(),
      telefone: form.telefone.trim() || null,
      data: form.data,
    };

    // O .select().single() garante erro se nenhuma linha for gravada
    const { error } = editId
      ? await supabase.from("entrevistas").update(dados).eq("id", editId).select("id").single()
      : await supabase.from("entrevistas").insert({ ...dados, user_id: user?.id ?? null }).select("id").single();

    setSalvando(false);
    if (error) {
      console.error("Erro ao salvar entrevista:", error);
      setErroForm("Não foi possível salvar a entrevista. Tente novamente.");
      return;
    }
    setModalAberto(false);
    carregar();
  }

  async function confirmarExclusao() {
    if (!excluir) return;
    const { id } = excluir;
    setExcluir(null);
    const { error } = await supabase.from("entrevistas").delete().eq("id", id);
    if (error) {
      console.error("Erro ao excluir entrevista:", error);
      setErro("Não foi possível excluir a entrevista.");
      return;
    }
    carregar();
  }

  if (!isAdmin) {
    return (
      <div className="cadastro-container" style={{ display: "flex", justifyContent: "center", alignItems: "center", minHeight: "80vh" }}>
        <div style={{ padding: "40px", textAlign: "center", backgroundColor: "#fff", borderRadius: "12px", border: "1px solid #e2e8f0" }}>
          <Icons.BsShieldLock size={50} color="#dc2626" style={{ marginBottom: 20 }} />
          <h2>Acesso Negado</h2>
          <p style={{ fontSize: "1.4rem", color: "var(--text-muted)" }}>Você não tem permissão para acessar as Entrevistas.</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <Helmet>
        <title>Entrevistas</title>
      </Helmet>

      <div className="cadastro-container">
        <div className="cadastro-header">
          <div className="cadastro-title-group">
            <h1>Entrevistas</h1>
            <p>Cadastre e acompanhe as entrevistas com candidatos.</p>
          </div>
          <button type="button" className="primary-btn" onClick={abrirNova}>
            <Icons.BsPlusLg /> Nova entrevista
          </button>
        </div>

        {erro && (
          <p role="alert" style={{ padding: "14px", marginBottom: "16px", fontSize: "14px", fontWeight: 600, color: "#b91c1c", backgroundColor: "#fef2f2", border: "1px solid #fecaca", borderRadius: "8px" }}>
            {erro}
          </p>
        )}

        <div className="table-wrapper">
          {loading ? (
            <div className="loading-state">
              <Icons.BsArrowClockwise className="spin" size={28} />
            </div>
          ) : entrevistas.length === 0 ? (
            !erro && (
              <div className="empty-state" style={{ fontSize: "14px" }}>
                <p>Nenhuma entrevista cadastrada.</p>
              </div>
            )
          ) : (
            <table className="pessoas-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Candidato</th>
                  <th>Telefone</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {entrevistas.map((e) => (
                  <tr key={e.id} onClick={() => setAberta(e)} style={{ cursor: "pointer" }}>
                    <td style={{ whiteSpace: "nowrap" }}>{formatarData(e.data)}</td>
                    <td>
                      <button type="button" title="Abrir entrevista" style={{ background: "none", font: "inherit", fontWeight: 600, color: "inherit", textAlign: "left", cursor: "pointer" }}>
                        {e.nome}
                      </button>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>{e.telefone || "-"}</td>
                    <td onClick={(ev) => ev.stopPropagation()} style={{ cursor: "default" }}>
                      <div className="actions-cell">
                        <button type="button" className="icon-btn edit-btn" onClick={() => abrirEdicao(e)} title="Editar" aria-label={`Editar entrevista de ${e.nome}`}>
                          <Icons.BsPencil />
                        </button>
                        <button type="button" className="icon-btn delete-btn" onClick={() => setExcluir(e)} title="Excluir" aria-label={`Excluir entrevista de ${e.nome}`}>
                          <Icons.BsTrash />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {modalAberto && (
        <div className="modal-overlay">
          <form className="modal-content" onSubmit={salvar} style={{ maxWidth: "440px", maxHeight: "calc(100vh - 32px)", overflowY: "auto", textAlign: "left" }}>
            <h2>{editId ? "Editar entrevista" : "Nova entrevista"}</h2>

            <div className="form-group">
              <label htmlFor="ent-data">Data *</label>
              <input id="ent-data" type="date" style={campoStyle} value={form.data} onChange={(e) => mudar("data", e.target.value)} required />
            </div>

            <div className="form-group">
              <label htmlFor="ent-nome">Nome do candidato *</label>
              <input id="ent-nome" style={campoStyle} value={form.nome} onChange={(e) => mudar("nome", e.target.value)} required autoFocus />
            </div>

            <div className="form-group">
              <label htmlFor="ent-telefone">Telefone</label>
              <input id="ent-telefone" type="tel" style={campoStyle} value={form.telefone} onChange={(e) => mudar("telefone", e.target.value)} />
            </div>

            {erroForm && <p role="alert" style={{ fontSize: "14px", color: "#b91c1c" }}>{erroForm}</p>}

            <div className="modal-actions">
              <button type="button" className="cancel-btn" onClick={() => setModalAberto(false)} disabled={salvando}>Cancelar</button>
              <button type="submit" className="primary-btn" style={{ marginTop: 0 }} disabled={salvando}>
                {salvando ? "Salvando..." : "Salvar"}
              </button>
            </div>
          </form>
        </div>
      )}

      {aberta && <EntrevistaModal key={aberta.id} entrevista={aberta} onClose={() => setAberta(null)} />}

      <ConfirmModal
        isOpen={!!excluir}
        message={`Excluir a entrevista de ${excluir?.nome}? Isso não pode ser desfeito.`}
        confirmText="Excluir"
        onConfirm={confirmarExclusao}
        onCancel={() => setExcluir(null)}
      />
    </>
  );
}
