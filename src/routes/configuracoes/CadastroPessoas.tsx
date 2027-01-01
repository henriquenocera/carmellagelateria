import React, { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Link, useLocation } from "react-router-dom";
import * as Icons from "react-icons/bs";
import "../../css/CadastroPessoas.css";
import supabase from "../../services/supabase-client";
import { createClient } from "@supabase/supabase-js";

import { useAuth } from "../../AuthProvider";

// Instância secundária para não sobrescrever a sessão atual ao criar um novo usuário
const supabaseAdmin = createClient(
  process.env.REACT_APP_SUPABASE_URL as string,
  process.env.REACT_APP_SUPABASE_KEY as string,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
      storage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
    },
  }
);

const WEEKDAYS = [
  { value: "1", label: "Seg" },
  { value: "2", label: "Ter" },
  { value: "3", label: "Qua" },
  { value: "4", label: "Qui" },
  { value: "5", label: "Sex" },
  { value: "6", label: "Sáb" },
  { value: "0", label: "Dom" }
];

// Mesmas unidades usadas em Análise de Vales
const LOJAS = ["Alto da XV", "Batel", "Ahu", "Fábrica"];

const selectStyle = { padding: "10px", border: "1px solid var(--border-color)", borderRadius: "6px", fontFamily: "inherit", fontSize: "14px", width: "100%", backgroundColor: "#fff" };

// 00.000.000/0000-00 (aceita letras: CNPJs novos podem ser alfanuméricos)
const formatCnpj = (value: string) => {
  const c = value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 14);
  return [c.slice(0, 2), c.slice(2, 5), c.slice(5, 8)].filter(Boolean).join(".")
    + (c.length > 8 ? `/${c.slice(8, 12)}` : "")
    + (c.length > 12 ? `-${c.slice(12)}` : "");
};

// name = Nome Abreviado (usado em todo o sistema) | unidade_registrada = Loja | data_registro = Admissão
interface Profile {
  id: string;
  short_id: string | null;
  name: string;
  nome_completo?: string | null;
  cnpj_registrado?: string | null;
  email: string;
  updated_at: string;
  is_admin: boolean | null;
  is_lider?: boolean | null;
  controlar_frequencia?: boolean | null;
  folgas_fixas?: string | null;
  ativo?: boolean | null;
  data_registro?: string | null;
  passagens_urbs?: number | null;
  passagens_metrocard?: number | null;
  data_demissao?: string | null;
  cpf?: string | null;
  rg?: string | null;
  cargo?: string | null;
  telefone?: string | null;
  endereco?: string | null;
  sexo?: string | null;
  data_nascimento?: string | null;
  cidade_nascimento?: string | null;
  estado_civil?: string | null;
  dependentes?: number | null;
  ctps?: string | null;
  unidade_registrada?: string | null;
  chaves?: string | null;
  uniformes?: string | null;
}

function CadastroPessoas() {
  const { user } = useAuth();
  const location = useLocation();
  const [isAuthorized, setIsAuthorized] = useState<boolean | null>(null);

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"pessoais" | "contratuais">("pessoais");
  const [saving, setSaving] = useState(false);
  
  const initialFormData = {
    id: "", name: "", nome_completo: "", cnpj_registrado: "", email: "", short_id: "", is_admin: false, is_lider: false, controlar_frequencia: true, folgas_fixas: "", ativo: true, data_registro: "", passagens_urbs: 0, passagens_metrocard: 0,
    data_demissao: "", cpf: "", rg: "", cargo: "", telefone: "", endereco: "", sexo: "", data_nascimento: "", cidade_nascimento: "", estado_civil: "", dependentes: 0, ctps: "", unidade_registrada: "", chaves: "", uniformes: ""
  };
  const [formData, setFormData] = useState(initialFormData);
  const [cnpjsContas, setCnpjsContas] = useState<string[]>([]);
  const [createLogin, setCreateLogin] = useState(false);
  const [generatedPassword, setGeneratedPassword] = useState<string | null>(null);

  // Estados para o modal de alterar senha
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [passwordUserId, setPasswordUserId] = useState<string | null>(null);
  const [newPasswordInput, setNewPasswordInput] = useState("");

  const handleWeekdayToggle = (dayVal: string) => {
    let currentDays = formData.folgas_fixas ? formData.folgas_fixas.split(",") : [];
    if (currentDays.includes(dayVal)) {
      currentDays = currentDays.filter((d) => d !== dayVal);
    } else {
      currentDays.push(dayVal);
    }
    setFormData({ ...formData, folgas_fixas: currentDays.join(",") });
  };

  useEffect(() => {
    checkAccess();
  }, [user]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const editId = params.get("edit");
    if (editId && profiles.length > 0) {
      const profileToEdit = profiles.find(p => p.id === editId);
      if (profileToEdit && !isModalOpen) {
        openModal(profileToEdit);
        window.history.replaceState(null, "", "/configuracoes/cadastro-pessoas");
      }
    }
  }, [location.search, profiles]);

  async function checkAccess() {
    if (!user) return;
    try {
      const { data, error } = await supabase.from("profiles").select("is_admin").eq("id", user.id).single();
      if (error) throw error;

      if (data && data.is_admin) {
        setIsAuthorized(true);
        fetchProfiles();
        fetchCnpjs();
      } else {
        setIsAuthorized(false);
      }
    } catch (err) {
      console.error("Erro ao verificar acesso:", err);
      setIsAuthorized(false);
    }
  }

  async function fetchProfiles() {
    try {
      setLoading(true);
      setError(null);
      // Os dados pessoais só saem por esta função, que confere se quem chama é administrador
      let { data, error: dbError } = await supabase.rpc("listar_pessoas_admin");
      if (dbError?.code === "PGRST202") {
        // supabase/seguranca_cadastro_pessoas.sql ainda não foi rodado: lê a tabela direto
        ({ data, error: dbError } = await supabase.from("profiles").select("*"));
      }

      if (dbError) throw dbError;

      const sorted = (data || []).sort((a: Profile, b: Profile) => {
        const aActive = a.ativo !== false;
        const bActive = b.ativo !== false;
        if (aActive && !bActive) return -1;
        if (!aActive && bActive) return 1;

        const aAdmin = a.is_admin === true;
        const bAdmin = b.is_admin === true;
        if (aAdmin && !bAdmin) return -1;
        if (!aAdmin && bAdmin) return 1;

        return (a.name || "").localeCompare(b.name || "");
      });

      setProfiles(sorted);
    } catch (err: any) {
      console.error("Erro ao buscar perfis:", err);
      setError("Falha ao carregar a lista de pessoas.");
    } finally {
      setLoading(false);
    }
  }

  // CNPJs da empresa já cadastrados em Contas, para sugerir no campo
  async function fetchCnpjs() {
    const { data } = await supabase.from("contas").select("cnpj");
    setCnpjsContas((data || []).map((c: any) => formatCnpj(c.cnpj || "")).filter(Boolean));
  }

  // Sugere o próximo ID nunca usado (dá para trocar antes de salvar)
  async function suggestShortId(personId = "") {
    const { data, error } = await supabase.rpc("proximo_id_pessoa");
    if (error || !data) {
      console.error("Erro ao sugerir ID:", error);
      return;
    }
    setFormData((prev) => (prev.id !== personId || prev.short_id ? prev : { ...prev, short_id: data }));
  }

  const openModal = (profile?: Profile) => {
    if (profile) {
      setFormData({
        id: profile.id,
        name: profile.name || "",
        nome_completo: profile.nome_completo || "",
        cnpj_registrado: profile.cnpj_registrado || "",
        email: profile.email || "",
        short_id: profile.short_id || "",
        is_admin: profile.is_admin || false,
        is_lider: profile.is_lider || false,
        controlar_frequencia: profile.controlar_frequencia !== false,
        folgas_fixas: profile.folgas_fixas || "",
        ativo: profile.ativo !== false,
        data_registro: profile.data_registro || "",
        passagens_urbs: profile.passagens_urbs ?? 0,
        passagens_metrocard: profile.passagens_metrocard ?? 0,
        data_demissao: profile.data_demissao || "",
        cpf: profile.cpf || "",
        rg: profile.rg || "",
        cargo: profile.cargo || "",
        telefone: profile.telefone || "",
        endereco: profile.endereco || "",
        sexo: profile.sexo || "",
        data_nascimento: profile.data_nascimento || "",
        cidade_nascimento: profile.cidade_nascimento || "",
        estado_civil: profile.estado_civil || "",
        dependentes: profile.dependentes ?? 0,
        ctps: profile.ctps || "",
        unidade_registrada: profile.unidade_registrada || "",
        chaves: profile.chaves || "",
        uniformes: profile.uniformes || ""
      });
      setCreateLogin(false);
    } else {
      setFormData(initialFormData);
      setCreateLogin(true); // Default to true for new users
      suggestShortId();
    }
    setActiveTab("pessoais");
    setGeneratedPassword(null);
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setFormData(initialFormData);
    setCreateLogin(false);
    setGeneratedPassword(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim() || !formData.email) {
      alert("Preencha nome abreviado e e-mail.");
      return;
    }
    const original = profiles.find((p) => p.id === formData.id);
    const idMudou = formData.short_id !== (original?.short_id || "");
    if ((!formData.id || idMudou) && !/^\d{4}$/.test(formData.short_id)) {
      setActiveTab("contratuais");
      alert("O ID precisa ter exatamente 4 dígitos.");
      return;
    }
    const cnpjMudou = formData.cnpj_registrado !== (original?.cnpj_registrado || "");
    if (cnpjMudou && formData.cnpj_registrado && formData.cnpj_registrado.length !== 18) {
      setActiveTab("contratuais");
      alert("O CNPJ está incompleto.");
      return;
    }

    const dadosPessoa = {
      name: formData.name.trim(),
      nome_completo: formData.nome_completo.trim() || null,
      cnpj_registrado: formData.cnpj_registrado || null,
      email: formData.email,
      short_id: formData.short_id || null,
      is_admin: formData.is_admin,
      is_lider: formData.is_lider,
      controlar_frequencia: formData.controlar_frequencia,
      folgas_fixas: formData.folgas_fixas,
      ativo: formData.ativo,
      data_registro: formData.data_registro || null,
      passagens_urbs: formData.passagens_urbs,
      passagens_metrocard: formData.passagens_metrocard,
      data_demissao: formData.data_demissao || null,
      cpf: formData.cpf || null,
      rg: formData.rg || null,
      cargo: formData.cargo || null,
      telefone: formData.telefone || null,
      endereco: formData.endereco || null,
      sexo: formData.sexo || null,
      data_nascimento: formData.data_nascimento || null,
      cidade_nascimento: formData.cidade_nascimento || null,
      estado_civil: formData.estado_civil || null,
      dependentes: formData.dependentes || 0,
      ctps: formData.ctps || null,
      unidade_registrada: formData.unidade_registrada || null,
      chaves: formData.chaves || null,
      uniformes: formData.uniformes || null,
      updated_at: new Date().toISOString()
    };

    try {
      setSaving(true);
      if (formData.id) {
        // Update
        const { error: updateError } = await supabase
          .from("profiles")
          .update(dadosPessoa)
          .eq("id", formData.id);
        if (updateError) throw updateError;
        closeModal();
      } else {
        // Create
        if (createLogin) {
          // Confere o ID antes, para não criar o login e depois falhar ao gravar os dados
          const { data: idLivre, error: idError } = await supabase.rpc("id_pessoa_livre", { p_short_id: formData.short_id });
          if (idError) throw idError;
          if (!idLivre) throw new Error(`O ID ${formData.short_id} já foi usado por outra pessoa e não pode ser repetido.`);

          // Generate a random 8-character password
          const newPassword = Math.random().toString(36).slice(-8);

          // Sign up using secondary client so we don't log out the admin
          const { data: authData, error: authError } = await supabaseAdmin.auth.signUp({
            email: formData.email,
            password: newPassword,
            options: {
              data: { full_name: formData.name } // Many apps use full_name in user_metadata
            }
          });

          if (authError) {
            if (authError.message.includes("already registered")) {
              throw new Error("Este e-mail já possui um login cadastrado no banco de dados.");
            }
            throw authError;
          }

          // Depending on DB triggers, the profile might be auto-created.
          // To be safe and ensure the profile table matches what the user entered:
          const userId = authData?.user?.id;
          if (userId) {
            // O perfil normalmente já foi criado junto com o login; se não foi, cria agora
            const { data: atualizados, error: updateError } = await supabase
              .from("profiles")
              .update(dadosPessoa)
              .eq("id", userId)
              .select("id");
            let upsertError = updateError;
            if (!updateError && !atualizados?.length) {
              ({ error: upsertError } = await supabase.from("profiles").insert([{ id: userId, ...dadosPessoa }]));
            }

            if (upsertError) {
              console.error("Erro ao gravar os dados do perfil:", upsertError);
              alert(`O login foi criado, mas os dados da pessoa não foram salvos: ${upsertError.message}\nAnote a senha a seguir e depois edite a pessoa na lista para completar o cadastro.`);
            }
          }

          setGeneratedPassword(newPassword);
        } else {
          // Just insert into profiles without creating a login
          const newId = crypto.randomUUID();
          const { error: insertError } = await supabase
            .from("profiles")
            .insert([{ id: newId, ...dadosPessoa }]);
          if (insertError) throw insertError;
          closeModal();
        }
      }

      fetchProfiles();
    } catch (err: any) {
      console.error("Erro ao salvar perfil:", err);
      // Coluna ou função inexistente: o SQL desta página ainda não foi rodado
      if (["PGRST202", "PGRST204", "42703", "42883"].includes(err.code)) {
        alert("Falta atualizar o banco: rode o arquivo supabase/cadastro_pessoas_campos.sql no SQL Editor do Supabase.");
        return;
      }
      alert(`Erro ao salvar: ${err.message || "Verifique se as permissões do banco permitem esta ação."}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string, name: string) => {
    if (!window.confirm(`Tem certeza que deseja remover ${name}?`)) return;

    try {
      const { error: deleteError } = await supabase
        .from("profiles")
        .delete()
        .eq("id", id);
      if (deleteError) throw deleteError;

      fetchProfiles();
    } catch (err: any) {
      console.error("Erro ao deletar perfil:", err);
      alert("Erro ao deletar. Verifique se as permissões permitem esta ação.");
    }
  };

  const openPasswordModal = (id: string) => {
    setPasswordUserId(id);
    setNewPasswordInput("");
    setIsPasswordModalOpen(true);
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPasswordInput || !passwordUserId) return;

    try {
      setSaving(true);
      const { error } = await supabase.rpc("update_user_password", {
        target_user_id: passwordUserId,
        new_password: newPasswordInput,
      });

      if (error) throw error;

      alert("Senha alterada com sucesso!");
      setIsPasswordModalOpen(false);
      setPasswordUserId(null);
    } catch (err: any) {
      console.error("Erro ao alterar senha:", err);
      alert("Erro ao alterar senha. Verifique se a função SQL (update_user_password) foi criada no Supabase.");
    } finally {
      setSaving(false);
    }
  };

  if (isAuthorized === null) {
    return (
      <div className="cadastro-container" style={{ display: 'flex', justifyContent: 'center', marginTop: '100px' }}>
        <Icons.BsArrowClockwise className="spin icon-lg" style={{ fontSize: "2rem", color: "var(--primary-color)" }} />
      </div>
    );
  }

  if (isAuthorized === false) {
    return (
      <div className="cadastro-container">
        <div className="error-state">
          <Icons.BsShieldLock style={{ fontSize: "3rem", color: "#ef4444", marginBottom: "16px" }} />
          <h2 style={{ color: "var(--secondary-color)", marginBottom: "8px" }}>Acesso Negado</h2>
          <p>Somente administradores podem acessar a página de Cadastro de Pessoas.</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <Helmet>
        <title>Cadastro de Pessoas</title>
      </Helmet>

      <div className="cadastro-container">
        <div className="cadastro-header">
          <div className="cadastro-title-group">
            <h1>Usuários e Pessoas</h1>
            <p>Gerencie as pessoas cadastradas na plataforma.</p>
          </div>
          <button onClick={() => openModal()} className="primary-btn">
            <Icons.BsPlusLg />
            Novo Usuário
          </button>
        </div>

        <div className="table-wrapper">
          {loading ? (
            <div className="loading-state">
              <Icons.BsArrowClockwise className="spin icon-lg" style={{ fontSize: "2rem" }} />
              <p>Carregando pessoas...</p>
            </div>
          ) : error ? (
            <div className="error-state">
              <Icons.BsExclamationTriangle style={{ fontSize: "2rem", color: "red" }} />
              <p>{error}</p>
              <button onClick={fetchProfiles} className="primary-btn" style={{ marginTop: 10 }}>Tentar Novamente</button>
            </div>
          ) : profiles.length === 0 ? (
            <div className="empty-state">
              <Icons.BsPeople style={{ fontSize: "2rem" }} />
              <p>Nenhuma pessoa cadastrada.</p>
            </div>
          ) : (
            <table className="pessoas-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Nome</th>
                  <th>E-mail</th>
                  <th style={{ width: "100px", textAlign: "center" }}>Ações</th>
                </tr>
              </thead>
              <tbody>
                {profiles.map((p) => (
                  <tr key={p.id} className={p.ativo === false ? "inactive-row" : ""}>
                    <td style={{ fontFamily: "monospace", fontSize: "14px", color: "var(--primary-color)", fontWeight: "bold" }}>
                      {p.short_id || "-"}
                    </td>
                    <td style={{ fontWeight: 600 }}>
                      {p.name || "-"}
                      {p.is_admin && <span style={{ marginLeft: "8px", background: "#fef3c7", color: "#d97706", fontSize: "11px", padding: "2px 6px", borderRadius: "10px", fontWeight: "bold" }}>Admin</span>}
                      {p.is_lider && <span style={{ marginLeft: "8px", background: "#dbeafe", color: "#2563eb", fontSize: "11px", padding: "2px 6px", borderRadius: "10px", fontWeight: "bold" }}>Líder</span>}
                      {p.ativo === false && <span style={{ marginLeft: "8px", background: "#fee2e2", color: "#ef4444", fontSize: "11px", padding: "2px 6px", borderRadius: "10px", fontWeight: "bold" }}>Inativo</span>}
                      {p.nome_completo && p.nome_completo !== p.name && <div style={{ fontWeight: 400, fontSize: "12px", color: "var(--text-muted)" }}>{p.nome_completo}</div>}
                    </td>
                    <td>{p.email || "-"}</td>
                    <td>
                      <div className="actions-cell">
                        <Link className="icon-btn" title="Histórico e Ocorrências" to={`/configuracoes/cadastro-pessoas/${p.id}`} style={{ backgroundColor: "rgba(139, 92, 246, 0.1)", color: "#8b5cf6" }}>
                          <Icons.BsFolder2Open />
                        </Link>
                        <Link className="icon-btn" title="Onboarding" to={`/configuracoes/cadastro-pessoas/${p.id}/onboarding`} style={{ backgroundColor: "rgba(245, 158, 11, 0.1)", color: "#f59e0b" }}>
                          <Icons.BsRocketTakeoff />
                        </Link>
                        <button className="icon-btn" title="Alterar Senha" onClick={() => openPasswordModal(p.id)} style={{ backgroundColor: "rgba(16, 185, 129, 0.1)", color: "#10b981" }}>
                          <Icons.BsKey />
                        </button>
                        <button className="icon-btn edit-btn" title="Editar" onClick={() => openModal(p)}>
                          <Icons.BsPencil />
                        </button>
                        <button className="icon-btn delete-btn" title="Deletar" onClick={() => handleDelete(p.id, p.name || p.email)}>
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

      {isPasswordModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content">
            <h2>Alterar Senha</h2>
            <form onSubmit={handleUpdatePassword} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              <div className="form-group">
                <label>Nova Senha</label>
                <input
                  type="text"
                  required
                  value={newPasswordInput}
                  onChange={(e) => setNewPasswordInput(e.target.value)}
                  placeholder="Digite a nova senha"
                  minLength={4}
                />
              </div>
              <div className="modal-actions">
                <button type="button" className="cancel-btn" onClick={() => setIsPasswordModalOpen(false)} disabled={saving}>
                  Cancelar
                </button>
                <button type="submit" className="primary-btn" disabled={saving}>
                  {saving ? <Icons.BsArrowClockwise className="spin" /> : <Icons.BsCheckLg />}
                  Salvar Nova Senha
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content" style={{ maxWidth: generatedPassword ? "400px" : "900px" }}>
            <h2>{formData.id ? "Editar Pessoa" : "Nova Pessoa"}</h2>

            {generatedPassword ? (
              <div style={{ background: "#d1fae5", padding: "16px", borderRadius: "8px", border: "1px solid #34d399", color: "#065f46" }}>
                <h3 style={{ margin: "0 0 8px 0", fontSize: "16px" }}>Login Criado com Sucesso!</h3>
                <p style={{ margin: "0 0 12px 0", fontSize: "14px" }}>Copie a senha abaixo e envie para o usuário:</p>
                <div style={{ background: "#fff", padding: "10px", borderRadius: "6px", fontWeight: "bold", fontSize: "18px", textAlign: "center", border: "1px dashed #10b981", letterSpacing: "2px" }}>
                  {generatedPassword}
                </div>
                <button type="button" className="primary-btn" onClick={closeModal} style={{ width: "100%", marginTop: "16px", justifyContent: "center" }}>
                  Concluir
                </button>
              </div>
            ) : (
              <form onSubmit={handleSave} className="pessoa-form" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                <div className="tabs-header" style={{ display: "flex", gap: "16px", borderBottom: "1px solid var(--border-color)", marginBottom: "12px" }}>
                  <button type="button" onClick={() => setActiveTab("pessoais")} style={{ background: "none", border: "none", borderBottom: activeTab === "pessoais" ? "2px solid var(--primary-color)" : "2px solid transparent", color: activeTab === "pessoais" ? "var(--primary-color)" : "var(--text-muted)", padding: "8px 16px", cursor: "pointer", fontWeight: "bold", fontSize: "14px", transition: "all 0.2s" }}>Dados Pessoais</button>
                  <button type="button" onClick={() => setActiveTab("contratuais")} style={{ background: "none", border: "none", borderBottom: activeTab === "contratuais" ? "2px solid var(--primary-color)" : "2px solid transparent", color: activeTab === "contratuais" ? "var(--primary-color)" : "var(--text-muted)", padding: "8px 16px", cursor: "pointer", fontWeight: "bold", fontSize: "14px", transition: "all 0.2s" }}>Dados Contratuais</button>
                </div>
                
                {activeTab === "pessoais" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px", animation: "popoverFadeIn 0.2s ease-out" }}>
                    <div style={{ display: "flex", gap: "12px", alignItems: "flex-end" }}>
                      <div className="form-group" style={{ flex: 2 }}>
                        <label>Nome Completo</label>
                        <input type="text" value={formData.nome_completo} onChange={(e) => setFormData({ ...formData, nome_completo: e.target.value })} placeholder="Ex: João da Silva Santos" />
                      </div>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label style={{ whiteSpace: "nowrap" }}>Nome Abreviado</label>
                        <input type="text" required value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} placeholder="Ex: João" title="Nome usado no sistema (Frequência, Escala, Vales). Os vales são ligados à pessoa por este nome." />
                      </div>
                      <div className="form-group" style={{ flex: 2 }}>
                        <label>E-mail</label>
                        <input type="email" required value={formData.email} onChange={(e) => setFormData({ ...formData, email: e.target.value })} placeholder="joao@exemplo.com" />
                      </div>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label>Telefone / WhatsApp</label>
                        <input type="text" value={formData.telefone || ""} onChange={(e) => setFormData({ ...formData, telefone: e.target.value })} placeholder="(00) 00000-0000" />
                      </div>
                    </div>
                    
                    <div style={{ display: "flex", gap: "12px", alignItems: "flex-end" }}>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label>CPF</label>
                        <input type="text" value={formData.cpf || ""} onChange={(e) => setFormData({ ...formData, cpf: e.target.value })} placeholder="000.000.000-00" />
                      </div>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label>RG</label>
                        <input type="text" value={formData.rg || ""} onChange={(e) => setFormData({ ...formData, rg: e.target.value })} />
                      </div>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label>Data de Nascimento</label>
                        <input type="date" value={formData.data_nascimento || ""} onChange={(e) => setFormData({ ...formData, data_nascimento: e.target.value })} style={{ padding: "10px", border: "1px solid var(--border-color)", borderRadius: "6px", fontFamily: "inherit", fontSize: "14px", width: "100%" }} />
                      </div>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label>Sexo</label>
                        <select value={formData.sexo || ""} onChange={(e) => setFormData({ ...formData, sexo: e.target.value })} style={{ padding: "10px", border: "1px solid var(--border-color)", borderRadius: "6px", fontFamily: "inherit", fontSize: "14px", width: "100%", backgroundColor: "#fff" }}>
                          <option value="">Selecione</option>
                          <option value="Masculino">Masculino</option>
                          <option value="Feminino">Feminino</option>
                          <option value="Outro">Outro</option>
                        </select>
                      </div>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label>Estado Civil</label>
                        <select value={formData.estado_civil || ""} onChange={(e) => setFormData({ ...formData, estado_civil: e.target.value })} style={{ padding: "10px", border: "1px solid var(--border-color)", borderRadius: "6px", fontFamily: "inherit", fontSize: "14px", width: "100%", backgroundColor: "#fff" }}>
                          <option value="">Selecione</option>
                          <option value="Solteiro(a)">Solteiro(a)</option>
                          <option value="Casado(a)">Casado(a)</option>
                          <option value="Divorciado(a)">Divorciado(a)</option>
                          <option value="Viúvo(a)">Viúvo(a)</option>
                        </select>
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: "12px", alignItems: "flex-end" }}>
                      <div className="form-group" style={{ flex: 2 }}>
                        <label>Endereço Completo</label>
                        <input type="text" value={formData.endereco || ""} onChange={(e) => setFormData({ ...formData, endereco: e.target.value })} placeholder="Rua, Número, Bairro, CEP" />
                      </div>
                      <div className="form-group" style={{ flex: 1.5 }}>
                        <label style={{ whiteSpace: "nowrap" }}>Cidade de Nascimento</label>
                        <input type="text" value={formData.cidade_nascimento || ""} onChange={(e) => setFormData({ ...formData, cidade_nascimento: e.target.value })} />
                      </div>
                      <div className="form-group" style={{ flex: 0.5 }}>
                        <label>Dependentes</label>
                        <input type="number" min={0} value={formData.dependentes || 0} onChange={(e) => setFormData({ ...formData, dependentes: parseInt(e.target.value) || 0 })} />
                      </div>
                    </div>
                  </div>
                )}

                {activeTab === "contratuais" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px", animation: "popoverFadeIn 0.2s ease-out" }}>
                    <div style={{ display: "flex", gap: "12px", alignItems: "flex-end", flexWrap: "wrap" }}>
                      <div className="form-group" style={{ flex: "1 1 200px" }}>
                        <label>Cargo</label>
                        <input type="text" value={formData.cargo || ""} onChange={(e) => setFormData({ ...formData, cargo: e.target.value })} />
                      </div>
                      <div className="form-group" style={{ flex: "1 1 130px" }}>
                        <label>Loja</label>
                        <select value={formData.unidade_registrada || ""} onChange={(e) => setFormData({ ...formData, unidade_registrada: e.target.value })} style={selectStyle}>
                          <option value="">Selecione</option>
                          {formData.unidade_registrada && !LOJAS.includes(formData.unidade_registrada) && (
                            <option value={formData.unidade_registrada}>{formData.unidade_registrada}</option>
                          )}
                          {LOJAS.map((loja) => <option key={loja} value={loja}>{loja}</option>)}
                        </select>
                      </div>
                      <div className="form-group" style={{ flex: "1 1 180px" }}>
                        <label>CNPJ Registrado</label>
                        <input type="text" list="cnpjsRegistrados" value={formData.cnpj_registrado} onChange={(e) => setFormData({ ...formData, cnpj_registrado: formatCnpj(e.target.value) })} placeholder="00.000.000/0000-00" />
                        <datalist id="cnpjsRegistrados">
                          {Array.from(new Set([...cnpjsContas, ...profiles.map((p) => p.cnpj_registrado || "")])).filter(Boolean).map((c) => <option key={c} value={c} />)}
                        </datalist>
                      </div>
                      <div className="form-group" style={{ flex: "1 1 150px" }}>
                        <label>Nº CTPS</label>
                        <input type="text" value={formData.ctps || ""} onChange={(e) => setFormData({ ...formData, ctps: e.target.value })} />
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: "12px", alignItems: "flex-end", flexWrap: "wrap" }}>
                      <div className="form-group" style={{ flex: "1 1 180px" }}>
                        <label>Data Admissão</label>
                        <input type="date" value={formData.data_registro || ""} onChange={(e) => setFormData({ ...formData, data_registro: e.target.value })} style={{ padding: "10px", border: "1px solid var(--border-color)", borderRadius: "6px", fontFamily: "inherit", fontSize: "14px", width: "100%" }} />
                      </div>
                      <div className="form-group" style={{ flex: "1 1 180px" }}>
                        <label>Data Demissão</label>
                        <input type="date" value={formData.data_demissao || ""} onChange={(e) => setFormData({ ...formData, data_demissao: e.target.value })} style={{ padding: "10px", border: "1px solid var(--border-color)", borderRadius: "6px", fontFamily: "inherit", fontSize: "14px", width: "100%" }} />
                      </div>
                      <div className="form-group" style={{ flex: "1 1 200px" }}>
                        <label>Uniformes</label>
                        <input type="text" value={formData.uniformes || ""} onChange={(e) => setFormData({ ...formData, uniformes: e.target.value })} placeholder="Ex: 2 camisas, 1 boné" />
                      </div>
                      <div className="form-group" style={{ flex: "1 1 200px" }}>
                        <label>Chaves</label>
                        <input type="text" value={formData.chaves || ""} onChange={(e) => setFormData({ ...formData, chaves: e.target.value })} placeholder="Ex: Chave da porta G" />
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: "12px", alignItems: "flex-end", flexWrap: "wrap" }}>
                      <div className="form-group" style={{ flex: "1 1 150px" }}>
                        <label style={{ textTransform: "none", whiteSpace: "nowrap" }}>Passagens URBS/Dia</label>
                        <input type="number" min={0} value={formData.passagens_urbs || 0} onChange={(e) => setFormData({ ...formData, passagens_urbs: parseInt(e.target.value) || 0 })} />
                      </div>
                      <div className="form-group" style={{ flex: "1 1 150px" }}>
                        <label style={{ textTransform: "none", whiteSpace: "nowrap" }}>Metrocard/Dia</label>
                        <input type="number" min={0} value={formData.passagens_metrocard || 0} onChange={(e) => setFormData({ ...formData, passagens_metrocard: parseInt(e.target.value) || 0 })} />
                      </div>
                      <div className="form-group" style={{ flex: "1 1 150px" }}>
                        <label>Status</label>
                        <select value={formData.ativo ? "ativo" : "inativo"} onChange={(e) => setFormData({ ...formData, ativo: e.target.value === "ativo" })} style={selectStyle}>
                          <option value="ativo">Ativo</option>
                          <option value="inativo">Inativo</option>
                        </select>
                      </div>
                      <div className="form-group" style={{ flex: "1 1 150px" }}>
                        <label>ID (4 dígitos)</label>
                        <input type="text" maxLength={4} value={formData.short_id || ""} onChange={(e) => setFormData({ ...formData, short_id: e.target.value.replace(/\D/g, '') })} placeholder="1234" />
                        {formData.id && !formData.short_id && (
                          <button type="button" onClick={() => suggestShortId(formData.id)} style={{ background: "none", border: "none", padding: 0, color: "var(--primary-color)", fontSize: "12px", fontWeight: 600, cursor: "pointer", textAlign: "left" }}>Gerar ID livre</button>
                        )}
                      </div>
                    </div>

                    <div className="form-group" style={{ marginTop: "4px" }}>
                      <label style={{ fontSize: "13px", fontWeight: 600, color: "var(--secondary-color)", display: "block", marginBottom: "6px" }}>Dias Fixos de Folga Semanal</label>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                        {WEEKDAYS.map((day) => {
                          const isChecked = (formData.folgas_fixas || "").split(",").includes(day.value);
                          return (
                            <label key={day.value} style={{ display: "flex", alignItems: "center", padding: "6px 10px", borderRadius: "20px", fontSize: "12px", fontWeight: 700, cursor: "pointer", userSelect: "none", transition: "all 0.2s ease", background: isChecked ? "#f5ede4" : "#f3f4f6", border: isChecked ? "1.5px solid #784e21" : "1.5px solid #e5e7eb", color: isChecked ? "#784e21" : "#4b5563" }}>
                              <input type="checkbox" checked={isChecked} onChange={() => handleWeekdayToggle(day.value)} style={{ display: "none" }} />
                              {day.label}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", marginTop: "8px", padding: "12px", background: "#f8fafc", borderRadius: "8px", border: "1px solid #e2e8f0" }}>
                  <div className="checkbox-group">
                    <input type="checkbox" id="controlarFrequenciaCheckbox" checked={formData.controlar_frequencia} onChange={(e) => setFormData({ ...formData, controlar_frequencia: e.target.checked })} />
                    <label htmlFor="controlarFrequenciaCheckbox">Controlar Frequência</label>
                  </div>
                  <div className="checkbox-group">
                    <input type="checkbox" id="isAdminCheckbox" checked={formData.is_admin} onChange={(e) => setFormData({ ...formData, is_admin: e.target.checked })} />
                    <label htmlFor="isAdminCheckbox">Administrador</label>
                  </div>
                  <div className="checkbox-group">
                    <input type="checkbox" id="isLiderCheckbox" checked={formData.is_lider} onChange={(e) => setFormData({ ...formData, is_lider: e.target.checked })} />
                    <label htmlFor="isLiderCheckbox">Líder</label>
                  </div>
                  {!formData.id && (
                    <div className="checkbox-group">
                      <input type="checkbox" id="createLoginCheckbox" checked={createLogin} onChange={(e) => setCreateLogin(e.target.checked)} />
                      <label htmlFor="createLoginCheckbox">Gerar senha de acesso (Login)</label>
                    </div>
                  )}
                </div>

                <div className="modal-actions" style={{ marginTop: "12px", borderTop: "1px solid var(--border-color)", paddingTop: "12px" }}>
                  <button type="button" className="cancel-btn" onClick={closeModal} disabled={saving}>
                    Cancelar
                  </button>
                  <button type="submit" className="primary-btn" disabled={saving}>
                    {saving ? <Icons.BsArrowClockwise className="spin" /> : <Icons.BsCheckLg />}
                    Salvar
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export default CadastroPessoas;
