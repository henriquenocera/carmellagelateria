import React, { useEffect, useRef, useState } from "react";
import { Helmet } from "react-helmet";
import * as Icons from "react-icons/bs";
import { Link } from "react-router-dom";
import "../css/Frequencia.css";
import supabase from "../services/supabase-client";
import { useAuth } from "../AuthProvider";
import { generateFrequenciaPdf } from "../utils/frequenciaPdf.ts";

interface Profile {
  id: string;
  short_id: string | null;
  name: string;
  email: string;
  is_admin: boolean | null;
  controlar_frequencia?: boolean | null;
  folgas_fixas?: string | null;
  ativo?: boolean | null;
  data_registro?: string | null;
}

interface AttendanceMap {
  [key: string]: string; // key: employeeId_dateStr, value: status
}

// Os 4 horários anotados por dia (colunas da tabela frequencia), na ordem em que acontecem
const HORARIOS = [
  { key: "hora_entrada", label: "Entrada", short: "Entrada" },
  { key: "hora_saida_intervalo", label: "Saída pro intervalo", short: "Saída int." },
  { key: "hora_retorno_intervalo", label: "Retorno do intervalo", short: "Retorno int." },
  { key: "hora_saida", label: "Saída", short: "Saída" },
] as const;

type HorarioKey = (typeof HORARIOS)[number]["key"];
type HorariosDia = { [K in HorarioKey]: string }; // "HH:MM" ou "" se não anotado

interface HorariosMap {
  [key: string]: HorariosDia; // key: employeeId_dateStr (só dias com algum horário anotado)
}

const HORARIOS_VAZIOS: HorariosDia = { hora_entrada: "", hora_saida_intervalo: "", hora_retorno_intervalo: "", hora_saida: "" };

// Horários preenchidos pelo botão de raio na visualização de horários
const HORARIOS_PADRAO: HorariosDia = { hora_entrada: "11:20", hora_saida_intervalo: "14:30", hora_retorno_intervalo: "15:30", hora_saida: "19:40" };

const STATUS_OPTIONS = [
  { value: "Trabalhado", label: "Trabalhado", className: "status-trabalhado" },
  { value: "Falta Não Justificada", label: "Falta Não Justificada", className: "status-falta-n-just" },
  { value: "Atestado", label: "Atestado", className: "status-atestado" },
  { value: "Declaração de Horas", label: "Declaração de Horas", className: "status-declaracao-horas" },
  { value: "Saída Antecipada", label: "Saída Antecipada", className: "status-saida-antecipada" },
  { value: "Atraso", label: "Atraso", className: "status-atraso" },
  { value: "Folga Fixa Semanal", label: "Folga", className: "status-folga-fixa" },
  { value: "Domingo de Folga", label: "Domingo de Folga", className: "status-folga-dom" },
  { value: "Folga Compensatória", label: "Folga Compensatória", className: "status-folga-comp" },
  { value: "Férias", label: "Férias", className: "status-ferias" },
  { value: "Período de Teste", label: "Período de Teste", className: "status-periodo-teste" },
  { value: "Registro Formal", label: "Registro Formal", className: "status-registro-formal" },
  { value: "Rescisão de Contrato", label: "Rescisão de Contrato", className: "status-rescisao-contrato" },
  { value: "Outro", label: "Outro", className: "status-outro" },
];

// Dias sem expediente: na visualização de horários, o texto do status ocupa o lugar dos horários vazios
const STATUS_SEM_EXPEDIENTE = ["Falta Não Justificada", "Atestado", "Folga Fixa Semanal", "Domingo de Folga", "Folga Compensatória", "Férias"];

// Aceita "8", "830", "0830", "8:30" ou "8h30" e devolve "HH:MM"; "" se vazio e null se inválido
const parseHorario = (text: string): string | null => {
  const t = text.trim();
  if (!t) return "";
  const m = t.match(/^(\d{1,2})(?:[:h.]?(\d{2}))?h?$/i);
  if (!m || Number(m[1]) > 23 || Number(m[2] || 0) > 59) return null;
  return `${m[1].padStart(2, "0")}:${m[2] || "00"}`;
};

// Campo de um horário: salva ao sair do campo (Tab, Enter ou clique fora)
function HorarioInput({ value, label, onSave }: { value: string; label: string; onSave: (value: string) => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null); // null = mostrando o valor salvo
  const [invalid, setInvalid] = useState(false);

  const commit = async () => {
    if (draft === null) return;
    const parsed = parseHorario(draft);
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    if (parsed === value) {
      setDraft(null);
      return;
    }
    setDraft(parsed);
    await onSave(parsed);
    // Salvou: passa a mostrar o valor novo. Falhou: volta ao anterior. Não apaga o que foi digitado depois.
    setDraft((cur) => (cur === parsed ? null : cur));
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      maxLength={5}
      className={`horario-input ${invalid ? "invalid" : ""}`}
      aria-label={label}
      aria-invalid={invalid}
      title={invalid ? "Horário inválido. Digite, por exemplo, 0830 ou 08:30." : label}
      value={draft ?? value}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        setInvalid(false);
        setDraft(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );
}

function Frequencia() {
  const { user } = useAuth();
  const [isAuthorized, setIsAuthorized] = useState<boolean | null>(null);

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [attendance, setAttendance] = useState<AttendanceMap>({});
  const [globalHolidays, setGlobalHolidays] = useState<{ [date: string]: string }>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Default to current month and year
  const today = new Date();
  const [month, setMonth] = useState<number>(today.getMonth() + 1); // 1-12
  const [year, setYear] = useState<number>(today.getFullYear());
  const [selectedEmployee, setSelectedEmployee] = useState<string>("all");

  // Save status indicator: 'idle' | 'saving' | 'saved' | 'error'
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  
  const [showStatusLegendModal, setShowStatusLegendModal] = useState(false);

  // Visualização invertida: dias como colunas e funcionários como linhas (não é salva, volta ao padrão ao recarregar)
  const [isTransposed, setIsTransposed] = useState(false);

  // Modal de exportação em PDF: funcionários marcados para entrar no arquivo
  const [showPdfModal, setShowPdfModal] = useState(false);
  const [pdfSelectedIds, setPdfSelectedIds] = useState<string[]>([]);
  const [pdfIncludeHorarios, setPdfIncludeHorarios] = useState(true);

  interface CommentData {
    text: string;
    created_by: string;
    created_at: string;
  }
  interface CommentsMap {
    [key: string]: CommentData;
  }

  const [comments, setComments] = useState<CommentsMap>({});
  const [horarios, setHorarios] = useState<HorariosMap>({});
  const [horariosError, setHorariosError] = useState<string | null>(null);
  const savingFields = useRef<Set<string>>(new Set()); // horários com gravação em andamento
  const lastFill = useRef({ key: "", at: 0 }); // último clique no raio

  // Visualização de horários (não é salva, a página sempre abre na visualização padrão)
  const [showHorarios, setShowHorarios] = useState(false);
  const [profileNames, setProfileNames] = useState<{[key: string]: string}>({});
  const [hoveredCell, setHoveredCell] = useState<{ employeeId: string; date: string } | null>(null);
  const [activeCommentModal, setActiveCommentModal] = useState<{ employeeId: string; date: string; text: string } | null>(null);

  const yearsList = Array.from({ length: 5 }, (_, i) => today.getFullYear() - 2 + i);
  const monthsList = [
    { value: 1, label: "Janeiro" },
    { value: 2, label: "Fevereiro" },
    { value: 3, label: "Março" },
    { value: 4, label: "Abril" },
    { value: 5, label: "Maio" },
    { value: 6, label: "Junho" },
    { value: 7, label: "Julho" },
    { value: 8, label: "Agosto" },
    { value: 9, label: "Setembro" },
    { value: 10, label: "Outubro" },
    { value: 11, label: "Novembro" },
    { value: 12, label: "Dezembro" },
  ];

  useEffect(() => {
    checkAccess();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  useEffect(() => {
    if (isAuthorized) {
      fetchAttendanceData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthorized, month, year]);

  // Scroll to today's date once data is loaded
  useEffect(() => {
    if (!loading && profiles.length > 0) {
      setTimeout(() => {
        if (isTransposed && !showHorarios) {
          const todayCol = document.querySelector('.frequencia-table th.today-col');
          if (todayCol) {
            todayCol.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
          }
        } else {
          const todayRow = document.querySelector('.frequencia-table tr.today');
          if (todayRow) {
            todayRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }
      }, 300);
    }
  }, [loading, month, year, profiles.length, isTransposed, showHorarios]);

  async function checkAccess() {
    if (!user) return;
    setIsAuthorized(true);
    fetchProfiles();
    fetchAllProfileNames();
  }

  async function fetchProfiles() {
    try {
      const { data, error: dbError } = await supabase
        .from("profiles")
        .select("id, short_id, name, email, is_admin, controlar_frequencia, folgas_fixas, ativo, data_registro")
        .order("name", { ascending: true });

      if (dbError) throw dbError;

      // Filtra perfis que têm controlar_frequencia ativado (ou não definidos como false) e que estão ativos
      const filteredProfiles = (data || []).filter((p) => p.controlar_frequencia !== false && p.ativo !== false);
      setProfiles(filteredProfiles);
    } catch (err: any) {
      console.error("Erro ao buscar perfis:", err);
      setError("Falha ao carregar a lista de funcionários.");
    }
  }

  async function fetchAllProfileNames() {
    try {
      const { data } = await supabase
        .from("profiles")
        .select("id, name");
      if (data) {
        const map: {[key: string]: string} = {};
        data.forEach(p => {
          map[p.id] = p.name || "";
        });
        setProfileNames(map);
      }
    } catch (err) {
      console.error("Erro ao buscar nomes dos perfis:", err);
    }
  }

  const formatCommentDate = (dateStr: string) => {
    if (!dateStr) return "";
    const d = new Date(dateStr);
    const today = new Date();
    
    const isToday = d.getDate() === today.getDate() &&
                    d.getMonth() === today.getMonth() &&
                    d.getFullYear() === today.getFullYear();
                    
    const timeStr = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    
    if (isToday) {
      return `${timeStr} Hoje`;
    }
    
    const dateFormatted = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
    return `${timeStr} ${dateFormatted}`;
  };

  async function fetchAttendanceData() {
    try {
      setLoading(true);
      setError(null);

      // Generate date range for 3 months: prev, current, next
      const startOfPrevMonth = new Date(year, month - 2, 1);
      const endOfNextMonth = new Date(year, month + 1, 0);

      const startOfMonthStr = `${startOfPrevMonth.getFullYear()}-${String(startOfPrevMonth.getMonth() + 1).padStart(2, "0")}-01`;
      const endOfMonthStr = `${endOfNextMonth.getFullYear()}-${String(endOfNextMonth.getMonth() + 1).padStart(2, "0")}-${String(endOfNextMonth.getDate()).padStart(2, "0")}`;

      // O Supabase devolve no máximo 1000 linhas por consulta, então busca em partes
      const PAGE_SIZE = 1000;
      const data: any[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data: pageData, error: dbError } = await supabase
          .from("frequencia")
          .select("*")
          .gte("date", startOfMonthStr)
          .lte("date", endOfMonthStr)
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);

        if (dbError) throw dbError;
        data.push(...(pageData || []));
        if (!pageData || pageData.length < PAGE_SIZE) break;
      }

      // Map rows to map key: 'employeeId_date'
      const attMap: AttendanceMap = {};
      const commMap: CommentsMap = {};
      const horMap: HorariosMap = {};
      data.forEach((row: any) => {
        const key = `${row.employee_id}_${row.date}`;
        attMap[key] = row.status;
        if (row.observacao) {
          commMap[key] = {
            text: row.observacao,
            created_by: row.observacao_by || "",
            created_at: row.observacao_at || ""
          };
        }
        if (HORARIOS.some((h) => row[h.key])) {
          const dia = { ...HORARIOS_VAZIOS };
          // O banco devolve "HH:MM:SS"
          HORARIOS.forEach((h) => { dia[h.key] = (row[h.key] || "").slice(0, 5); });
          horMap[key] = dia;
        }
      });
      setAttendance(attMap);
      setComments(commMap);
      setHorarios(horMap);
      const { data: feriadosData, error: feriadosError } = await supabase
        .from("feriados_globais")
        .select("*")
        .gte("date", startOfMonthStr)
        .lte("date", endOfMonthStr);

      if (feriadosError) throw feriadosError;

      const hMap: { [date: string]: string } = {};
      if (feriadosData) {
        feriadosData.forEach((f: any) => {
          hMap[f.date] = f.name;
        });
      }
      setGlobalHolidays(hMap);

    } catch (err: any) {
      console.error("Erro ao buscar frequência:", err);
      setError("Erro ao carregar os dados de frequência.");
    } finally {
      setLoading(false);
    }
  }

  const handleSaveComment = async (employeeId: string, dateStr: string, text: string) => {
    if (!user) return;
    setSaveStatus("saving");

    const key = `${employeeId}_${dateStr}`;
    const prevComment = comments[key];
    const now = new Date().toISOString();

    setComments((prev) => ({
      ...prev,
      [key]: {
        text,
        created_by: user.id,
        created_at: now,
      },
    }));

    try {
      const currentStatus = attendance[key] || "Trabalhado";
      const { error } = await supabase
        .from("frequencia")
        .upsert(
          {
            employee_id: employeeId,
            date: dateStr,
            status: currentStatus,
            observacao: text,
            observacao_by: user.id,
            observacao_at: now,
            updated_at: now,
          },
          { onConflict: "employee_id,date" }
        );

      if (error) throw error;
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2000);
      setActiveCommentModal(null);
    } catch (err) {
      console.error("Erro ao salvar comentário:", err);
      setSaveStatus("error");
      if (prevComment) {
        setComments((prev) => ({ ...prev, [key]: prevComment }));
      } else {
        setComments((prev) => {
          const copy = { ...prev };
          delete copy[key];
          return copy;
        });
      }
    }
  };

  const handleDeleteComment = async (employeeId: string, dateStr: string) => {
    if (!user) return;
    if (!window.confirm("Deseja realmente remover este comentário?")) return;
    setSaveStatus("saving");

    const key = `${employeeId}_${dateStr}`;
    const prevComment = comments[key];

    setComments((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });

    try {
      const currentStatus = attendance[key] || "Trabalhado";
      const { error } = await supabase
        .from("frequencia")
        .upsert(
          {
            employee_id: employeeId,
            date: dateStr,
            status: currentStatus,
            observacao: null,
            observacao_by: null,
            observacao_at: null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "employee_id,date" }
        );

      if (error) throw error;
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2000);
      setActiveCommentModal(null);
    } catch (err) {
      console.error("Erro ao deletar comentário:", err);
      setSaveStatus("error");
      if (prevComment) {
        setComments((prev) => ({ ...prev, [key]: prevComment }));
      }
    }
  };

  const handleSaveHorarios = async (p: Profile, dateObj: Date, changes: Partial<HorariosDia>) => {
    const dateStr = getLocalDateString(dateObj);
    const key = `${p.id}_${dateStr}`;

    // Dia ainda sem registro: grava junto o status que a tela já mostra (folga fixa ou trabalhado)
    const isFixedOff = (p.folgas_fixas || "").split(",").includes(String(dateObj.getDay()));
    const currentStatus = attendance[key] || (isFixedOff ? "Folga Fixa Semanal" : "Trabalhado");

    const fields = Object.keys(changes) as HorarioKey[];
    const columns: { [field: string]: string | null } = {};
    fields.forEach((f) => {
      columns[f] = changes[f] || null;
      savingFields.current.add(`${key}_${f}`);
    });

    setSaveStatus("saving");
    setHorariosError(null);

    try {
      // Envia só os horários alterados, para não mexer nos outros
      const { error } = await supabase
        .from("frequencia")
        .upsert(
          {
            employee_id: p.id,
            date: dateStr,
            status: currentStatus,
            ...columns,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "employee_id,date" }
        );

      if (error) throw error;

      setAttendance((prev) => ({ ...prev, [key]: currentStatus }));
      setHorarios((prev) => {
        const dia = { ...(prev[key] || HORARIOS_VAZIOS), ...changes };
        const copy = { ...prev };
        if (HORARIOS.some((h) => dia[h.key])) copy[key] = dia;
        else delete copy[key];
        return copy;
      });
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2000);
    } catch (err: any) {
      console.error("Erro ao salvar horário:", err);
      setSaveStatus("error");
      // PGRST204: coluna não existe (o SQL dos horários ainda não foi rodado)
      setHorariosError(
        err?.code === "PGRST204"
          ? "As colunas de horário ainda não existem no banco. Rode o arquivo supabase/frequencia_horarios.sql no SQL Editor."
          : `Não foi possível salvar o horário de ${p.name.split(" ")[0]} em ${formatDisplayDate(dateStr)}. Tente de novo.`
      );
    } finally {
      fields.forEach((f) => savingFields.current.delete(`${key}_${f}`));
    }
  };

  // Um clique: preenche com o horário padrão só os campos vazios do dia, sem trocar o que já foi anotado
  const handleFillPadrao = (p: Profile, dateObj: Date) => {
    const key = `${p.id}_${getLocalDateString(dateObj)}`;
    const changes: Partial<HorariosDia> = {};
    HORARIOS.forEach((h) => {
      if (!horarios[key]?.[h.key] && !savingFields.current.has(`${key}_${h.key}`)) changes[h.key] = HORARIOS_PADRAO[h.key];
    });
    if (Object.keys(changes).length > 0) {
      lastFill.current = { key, at: Date.now() };
      handleSaveHorarios(p, dateObj, changes);
    }
  };

  // Apaga os 4 horários do dia (status e comentário ficam). Só pede confirmação se houver algo diferente do padrão.
  const handleClearHorarios = (p: Profile, dateObj: Date, dia: HorariosDia) => {
    // A lixeira aparece no lugar do raio: ignora o segundo clique de um clique duplo, que apagaria o que acabou de preencher
    const key = `${p.id}_${getLocalDateString(dateObj)}`;
    if (lastFill.current.key === key && Date.now() - lastFill.current.at < 700) return;

    const isPadrao = HORARIOS.every((h) => !dia[h.key] || dia[h.key] === HORARIOS_PADRAO[h.key]);
    if (!isPadrao && !window.confirm(`Apagar os horários de ${p.name.split(" ")[0]} em ${formatDisplayDate(getLocalDateString(dateObj))}?`)) return;
    handleSaveHorarios(p, dateObj, HORARIOS_VAZIOS);
  };

  // Generate days array for 3 months (prev, current, next)
  const getDaysArray = () => {
    const dates = [];
    
    // Previous Month
    const prevMonthDays = new Date(year, month - 1, 0).getDate();
    for (let d = 1; d <= prevMonthDays; d++) {
      dates.push(new Date(year, month - 2, d));
    }
    
    // Current Month
    const daysInMonth = new Date(year, month, 0).getDate();
    for (let d = 1; d <= daysInMonth; d++) {
      dates.push(new Date(year, month - 1, d));
    }
    
    // Next Month
    const nextMonthDays = new Date(year, month + 1, 0).getDate();
    for (let d = 1; d <= nextMonthDays; d++) {
      dates.push(new Date(year, month, d));
    }
    
    return dates;
  };

  const datesList = getDaysArray();

  const getWorkedDaysCount = (employeeId: string) => {
    let count = 0;
    const profile = profiles.find((p) => p.id === employeeId);
    const fixedOffDays = profile?.folgas_fixas ? profile.folgas_fixas.split(",") : [];
    const regDate = profile?.data_registro;

    datesList.forEach((dateObj) => {
      // Conta apenas para o mês selecionado no topo
      if (dateObj.getMonth() !== month - 1) {
        return;
      }

      const dateStr = getLocalDateString(dateObj);
      
      // Se a data do dia for anterior à data de admissão, não conta como trabalhado
      if (regDate && dateStr < regDate) {
        return;
      }

      const cellKey = `${employeeId}_${dateStr}`;
      const weekdayVal = String(dateObj.getDay());
      const isFixedOff = fixedOffDays.includes(weekdayVal);
      const defaultStatus = isFixedOff ? "Folga Fixa Semanal" : "Trabalhado";

      const status = attendance[cellKey] || defaultStatus;
      const isWorkedStatus = [
        "Trabalhado",
        "Declaração de Horas",
        "Saída Antecipada",
        "Atraso",
        "Registro Formal",
        "Rescisão de Contrato",
        "Outro"
      ].includes(status);

      if (isWorkedStatus) {
        count++;
      }
    });
    return count;
  };

  // Helper date formatters
  const getLocalDateString = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };

  const formatDisplayDate = (dateStr: string) => {
    const [y, m, d] = dateStr.split("-");
    return `${d}/${m}/${y}`;
  };

  const getWeekdayAbbreviation = (date: Date) => {
    const weekdays = ["dom.", "seg.", "ter.", "qua.", "qui.", "sex.", "sáb."];
    return weekdays[date.getDay()];
  };

  const handleMonthNavigation = (direction: "prev" | "next") => {
    if (direction === "prev") {
      if (month === 1) {
        setMonth(12);
        setYear((prev) => prev - 1);
      } else {
        setMonth((prev) => prev - 1);
      }
    } else {
      if (month === 12) {
        setMonth(1);
        setYear((prev) => prev + 1);
      } else {
        setMonth((prev) => prev + 1);
      }
    }
  };

  const handleGoToToday = () => {
    const currentMonth = today.getMonth() + 1;
    const currentYear = today.getFullYear();
    
    if (month === currentMonth && year === currentYear) {
      // Já está no mês atual, só faz o scroll
      scrollToToday();
    } else {
      // Muda para o mês atual, e o useEffect vai cuidar de fazer o scroll quando carregar
      setMonth(currentMonth);
      setYear(currentYear);
    }
  };

  const handleStatusChange = async (employeeId: string, dateStr: string, newStatus: string) => {
    setSaveStatus("saving");
    const cacheKey = `${employeeId}_${dateStr}`;
    const previousStatus = attendance[cacheKey] || "Trabalhado";

    // Optimistic UI update
    setAttendance((prev) => ({
      ...prev,
      [cacheKey]: newStatus,
    }));

    try {
      const { error } = await supabase
        .from("frequencia")
        .upsert(
          {
            employee_id: employeeId,
            date: dateStr,
            status: newStatus,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "employee_id,date" }
        );

      if (error) throw error;
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2000);
    } catch (err) {
      console.error("Erro ao salvar alteração:", err);
      setSaveStatus("error");
      // Revert optimistic update
      setAttendance((prev) => ({
        ...prev,
        [cacheKey]: previousStatus,
      }));
    }
  };

  const handleExportCSV = () => {
    const displayProfiles = selectedEmployee === "all" ? profiles : profiles.filter(p => p.id === selectedEmployee);
    if (displayProfiles.length === 0) return;

    // Quem tem horário anotado no período ganha mais 4 colunas, logo depois da coluna do status
    const comHorarios = new Set(
      displayProfiles
        .filter((p) => datesList.some((d) => horarios[`${p.id}_${getLocalDateString(d)}`]))
        .map((p) => p.id)
    );

    // Build CSV Headers
    const headers = [
      "Data",
      "Dia",
      ...displayProfiles.flatMap((p) => {
        const name = `${p.short_id ? p.short_id + " - " : ""}${p.name}`;
        return comHorarios.has(p.id) ? [name, ...HORARIOS.map((h) => `${name} - ${h.label}`)] : [name];
      }),
    ];

    // Build CSV Rows
    const rows = datesList.map((dateObj) => {
      const dateStr = getLocalDateString(dateObj);
      const displayDate = formatDisplayDate(dateStr);
      const weekday = getWeekdayAbbreviation(dateObj);

      const empCells = displayProfiles.flatMap((p) => {
        const key = `${p.id}_${dateStr}`;
        const weekdayVal = String(dateObj.getDay());
        const fixedOffDays = p.folgas_fixas ? p.folgas_fixas.split(",") : [];
        const isFixedOff = fixedOffDays.includes(weekdayVal);
        const defaultStatus = isFixedOff ? "Folga Fixa Semanal" : "Trabalhado";

        const status = attendance[key] || defaultStatus;
        // Valor salvo continua "Folga Fixa Semanal"; no CSV exibe apenas "Folga"
        const statusLabel = status === "Folga Fixa Semanal" ? "Folga" : status;
        return comHorarios.has(p.id) ? [statusLabel, ...HORARIOS.map((h) => horarios[key]?.[h.key] || "")] : [statusLabel];
      });

      return [displayDate, weekday, ...empCells];
    });

    // Create CSV content with semicolon separator for direct Excel import in PT-BR
    const csvContent = [
      headers.join(";"),
      ...rows.map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(";")),
    ].join("\r\n");

    // Add BOM for proper UTF-8 decoding in Excel
    const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const monthLabel = monthsList.find((m) => m.value === month)?.label || month;

    link.setAttribute("href", url);
    link.setAttribute("download", `Frequencia_${monthLabel}_${year}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const openPdfModal = () => {
    // Começa com a mesma seleção do filtro da página
    setPdfSelectedIds(selectedEmployee === "all" ? profiles.map((p) => p.id) : [selectedEmployee]);
    setShowPdfModal(true);
  };

  const togglePdfEmployee = (id: string) => {
    setPdfSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleExportPDF = () => {
    const chosen = profiles.filter((p) => pdfSelectedIds.includes(p.id));
    if (chosen.length === 0) return;

    // Só os dias do mês selecionado no topo
    const monthDates = datesList.filter((d) => d.getMonth() === month - 1 && d.getFullYear() === year);
    const monthLabel = monthsList.find((m) => m.value === month)?.label || String(month);

    const employees = chosen.map((p) => {
      const fixedOffDays = p.folgas_fixas ? p.folgas_fixas.split(",") : [];
      const statusByDate: { [date: string]: string | null } = {};
      const horariosByDate: { [date: string]: string[] } = {};
      monthDates.forEach((dateObj) => {
        const dateStr = getLocalDateString(dateObj);
        if (p.data_registro && dateStr < p.data_registro) {
          statusByDate[dateStr] = null;
          return;
        }
        const isFixedOff = fixedOffDays.includes(String(dateObj.getDay()));
        statusByDate[dateStr] = attendance[`${p.id}_${dateStr}`] || (isFixedOff ? "Folga Fixa Semanal" : "Trabalhado");
        const dia = horarios[`${p.id}_${dateStr}`];
        if (pdfIncludeHorarios && dia) horariosByDate[dateStr] = HORARIOS.map((h) => dia[h.key]);
      });
      return {
        id: p.id,
        name: p.name,
        shortId: p.short_id,
        statusByDate,
        horariosByDate,
        workedDays: getWorkedDaysCount(p.id),
      };
    });

    generateFrequenciaPdf({ monthLabel, year, dates: monthDates, holidays: globalHolidays, employees });
    setShowPdfModal(false);
  };

  if (isAuthorized === null) {
    return (
      <div className="frequencia-container" style={{ display: 'flex', justifyContent: 'center', marginTop: '100px' }}>
        <Icons.BsArrowClockwise className="spin" style={{ fontSize: "3rem", color: "var(--primary-color)" }} />
      </div>
    );
  }

  if (isAuthorized === false) {
    return (
      <div className="frequencia-container">
        <div className="error-state">
          <Icons.BsShieldLock style={{ fontSize: "4rem", color: "#ef4444", marginBottom: "16px" }} />
          <h2 style={{ color: "var(--secondary-color)", marginBottom: "8px" }}>Acesso Negado</h2>
          <p>Somente administradores podem acessar a página de Controle de Frequência.</p>
        </div>
      </div>
    );
  }

  const todayStr = getLocalDateString(today);

  // Renderiza uma célula de frequência (dropdown + comentário). Usada nas duas visualizações da tabela.
  const renderAttendanceCell = (p: Profile, dateObj: Date, dateStr: string, isNearBottom: boolean, cellKeyReact: string, extraClassName?: string) => {
    const cellKey = `${p.id}_${dateStr}`;
    const weekdayVal = String(dateObj.getDay());
    const fixedOffDays = p.folgas_fixas ? p.folgas_fixas.split(",") : [];
    const isFixedOff = fixedOffDays.includes(weekdayVal);
    const defaultStatus = isFixedOff ? "Folga Fixa Semanal" : "Trabalhado";

    const currentVal = attendance[cellKey] || defaultStatus;
    const selectedOption = STATUS_OPTIONS.find((opt) => opt.value === currentVal);
    const comment = comments[cellKey];

    const regDate = p.data_registro;
    const isBeforeRegistration = regDate && dateStr < regDate;

    if (isBeforeRegistration) {
      return (
        <td key={cellKeyReact} className={extraClassName} style={{ backgroundColor: "#f3f4f6", color: "#9ca3af", textAlign: "center", verticalAlign: "middle", fontSize: "1.2rem", fontWeight: 500 }}>
          -
        </td>
      );
    }

    return (
      <td key={cellKeyReact} className={extraClassName}>
        <div 
          className="cell-select-wrapper"
          onMouseEnter={() => setHoveredCell({ employeeId: p.id, date: dateStr })}
          onMouseLeave={() => setHoveredCell(null)}
        >
          <select
            className={`cell-select ${selectedOption?.className || "status-trabalhado"}`}
            value={currentVal}
            onChange={(e) => handleStatusChange(p.id, dateStr, e.target.value)}
          >
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          {/* Comment orange indicator */}
          {comment && (
            <div 
              className="comment-indicator" 
              onClick={() => setActiveCommentModal({ employeeId: p.id, date: dateStr, text: comment.text })}
            />
          )}

          {/* Comment hover button to edit/add */}
          <button 
            className="comment-hover-btn" 
            title={comment ? "Editar comentário" : "Adicionar comentário"}
            onClick={() => setActiveCommentModal({ employeeId: p.id, date: dateStr, text: comment ? comment.text : "" })}
          >
            <Icons.BsChatText />
          </button>

          {/* Hover Popover */}
          {hoveredCell?.employeeId === p.id && hoveredCell?.date === dateStr && comment && (
            <div className={`comment-popover ${isNearBottom ? "popover-up" : ""}`}>
              <div className="comment-popover-header">
                <div className="comment-avatar">
                  <Icons.BsPersonFill />
                </div>
                <div className="comment-meta">
                  <span className="comment-author">
                    {profileNames[comment.created_by] || "Usuário"}
                  </span>
                  <span className="comment-time">
                    {formatCommentDate(comment.created_at)}
                  </span>
                </div>
              </div>
              <div className="comment-popover-body">
                {comment.text}
              </div>
            </div>
          )}
        </div>
      </td>
    );
  };

  // Classes de destaque para colunas de data na visualização invertida
  const getDateColumnClass = (dateObj: Date, dateStr: string) => {
    const classes: string[] = [];
    if (dateObj.getDay() === 0 || dateObj.getDay() === 6) classes.push("weekend-col");
    if (dateStr === todayStr) classes.push("today-col");
    if (globalHolidays[dateStr]) classes.push("holiday-col");
    if (dateObj.getMonth() !== month - 1) classes.push("other-month-col");
    if (dateObj.getDate() === 1) classes.push("first-day-col");
    return classes.join(" ");
  };

  // Rola até o dia de hoje (linha na visualização padrão, coluna na invertida)
  const scrollToToday = () => {
    if (isTransposed && !showHorarios) {
      const todayCol = document.querySelector('.frequencia-table th.today-col');
      if (todayCol) {
        todayCol.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      }
    } else {
      const todayRow = document.querySelector('.frequencia-table tr.today');
      if (todayRow) {
        todayRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  };

  const displayProfiles = selectedEmployee === "all" ? profiles : profiles.filter(p => p.id === selectedEmployee);

  return (
    <>
      <Helmet>
        <title>Frequência de Funcionários</title>
      </Helmet>

      <div className="frequencia-container">
        {/* Header */}
        <div className="frequencia-header">
          <div className="frequencia-title-group">
            <h1>Controle de Frequência</h1>
            <p>Monitore e informe a presença, faltas, folgas e atestados da equipe.</p>
          </div>

          <div style={{ display: "flex", gap: "10px", marginTop: 15 }}>
            <button onClick={handleExportCSV} className="primary-btn" style={{ marginTop: 0 }}>
              <Icons.BsDownload />
              Exportar Excel (CSV)
            </button>
            <button onClick={openPdfModal} className="primary-btn" style={{ marginTop: 0 }} disabled={loading || profiles.length === 0}>
              <Icons.BsFilePdf />
              Exportar PDF
            </button>
          </div>
        </div>

        {/* Controls Bar */}
        <div className="frequencia-controls">
          <div className="control-group">
            <button className="nav-btn" onClick={() => handleMonthNavigation("prev")} title="Mês Anterior">
              <Icons.BsChevronLeft />
            </button>

            <select
              className="frequencia-select"
              value={month}
              onChange={(e) => setMonth(Number(e.target.value))}
            >
              {monthsList.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>

            <select
              className="frequencia-select"
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
            >
              {yearsList.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <button className="nav-btn" onClick={() => handleMonthNavigation("next")} title="Próximo Mês">
              <Icons.BsChevronRight />
            </button>
            <button className="nav-btn" onClick={handleGoToToday} title="Ir para o dia de hoje" style={{ marginLeft: "8px", fontWeight: "bold" }}>
              Hoje
            </button>
            <button
              className={`nav-btn transpose-btn ${showHorarios ? "active" : ""}`}
              onClick={() => setShowHorarios((v) => !v)}
              title={showHorarios ? "Voltar para a tabela de frequência" : "Ver e anotar os horários de cada dia"}
              style={{ marginLeft: "8px" }}
            >
              <Icons.BsClock />
              <span style={{ marginLeft: "6px" }}>{showHorarios ? "Ver frequência" : "Ver horários"}</span>
            </button>
            {!showHorarios && <button
              className={`nav-btn transpose-btn ${isTransposed ? "active" : ""}`}
              onClick={() => setIsTransposed((v) => !v)}
              title={isTransposed ? "Voltar para dias nas linhas e funcionários nas colunas" : "Inverter: dias nas colunas e funcionários nas linhas"}
              style={{ marginLeft: "8px" }}
            >
              <Icons.BsArrowLeftRight />
              <span style={{ marginLeft: "6px" }}>{isTransposed ? "Dias nas linhas" : "Dias nas colunas"}</span>
            </button>}

            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <select
                className="frequencia-select"
                style={{ marginLeft: "16px", minWidth: "190px" }}
                value={selectedEmployee}
                onChange={(e) => setSelectedEmployee(e.target.value)}
              >
                <option value="all">Todos os Funcionários</option>
                {profiles.map(p => (
                  <option key={p.id} value={p.id}>{p.name.split(" ")[0]}</option>
                ))}
              </select>

              <div 
                onClick={() => setShowStatusLegendModal(true)}
                title="Clique para ver os detalhes"
                style={{ display: "flex", alignItems: "center", gap: "6px", color: "var(--text-muted)", fontSize: "0.95rem", cursor: "pointer", backgroundColor: "#f8fafc", padding: "6px 12px", borderRadius: "20px", border: "1px solid #e2e8f0" }}
              >
                <Icons.BsInfoCircleFill style={{ color: "var(--primary-color)" }} />
                <span>O que conta como dia trabalhado?</span>
              </div>
            </div>
          </div>

          <div className="actions-group">
            {saveStatus === "saving" && (
              <div className="save-status-indicator salvando">
                <Icons.BsArrowClockwise className="spin" />
                <span>Salvando...</span>
              </div>
            )}
            {saveStatus === "saved" && (
              <div className="save-status-indicator salvo">
                <Icons.BsCheckLg />
                <span>Salvo no banco</span>
              </div>
            )}
            {saveStatus === "error" && (
              <div className="save-status-indicator erro">
                <Icons.BsExclamationTriangle />
                <span>Erro ao salvar</span>
              </div>
            )}
          </div>
        </div>

        {showHorarios && horariosError && <p className="horarios-error" role="alert">{horariosError}</p>}

        {/* Main Grid Sheet */}
        {loading ? (
          <div className="frequencia-table-wrapper" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '300px' }}>
            <div className="loading-state">
              <Icons.BsArrowClockwise className="spin" style={{ fontSize: "3rem", marginBottom: "12px" }} />
              <p>Carregando planilha de frequência...</p>
            </div>
          </div>
        ) : error ? (
          <div className="frequencia-table-wrapper" style={{ padding: '40px' }}>
            <div className="error-state">
              <Icons.BsExclamationTriangle style={{ fontSize: "3rem", color: "#ef4444", marginBottom: "12px" }} />
              <p>{error}</p>
              <button onClick={fetchAttendanceData} className="primary-btn" style={{ marginTop: "16px" }}>Tentar Novamente</button>
            </div>
          </div>
        ) : profiles.length === 0 ? (
          <div className="frequencia-table-wrapper" style={{ padding: '40px' }}>
            <div className="empty-state">
              <Icons.BsPeople style={{ fontSize: "3rem", marginBottom: "12px" }} />
              <p>Nenhum funcionário cadastrado no sistema.</p>
              <p style={{ fontSize: "1.2rem", marginTop: "4px" }}>Cadastre pessoas na aba de Usuários primeiro.</p>
            </div>
          </div>
        ) : showHorarios ? (
          <div className="frequencia-table-wrapper">
            <table className="frequencia-table horarios-table">
              <thead>
                <tr>
                  <th className="sticky-date" rowSpan={2}>Data</th>
                  <th className="sticky-day" rowSpan={2}>Dia</th>
                  {displayProfiles.map((p) => (
                    <th key={p.id} colSpan={HORARIOS.length} className="horarios-name" title={p.name}>{p.name.split(" ")[0]}</th>
                  ))}
                  {selectedEmployee !== "all" && <th rowSpan={2} style={{ width: "100%", background: "transparent", borderRight: "none" }}></th>}
                </tr>
                <tr>
                  {displayProfiles.map((p) => HORARIOS.map((h) => (
                    <th key={`${p.id}_${h.key}`} className={`horarios-sub ${h.key === "hora_saida" ? "horarios-last" : ""}`} title={h.label}>{h.short}</th>
                  )))}
                </tr>
              </thead>
              <tbody>
                {datesList.filter((d) => d.getMonth() === month - 1).map((dateObj) => {
                  const dateStr = getLocalDateString(dateObj);
                  const holiday = globalHolidays[dateStr];
                  return (
                    <tr key={dateStr} className={`${dateStr === todayStr ? "today" : ""} ${holiday ? "holiday-row" : ""}`}>
                      <td className="sticky-date" title={holiday}>{formatDisplayDate(dateStr)}</td>
                      <td className="sticky-day">{getWeekdayAbbreviation(dateObj)}</td>
                      {displayProfiles.map((p) => {
                        if (p.data_registro && dateStr < p.data_registro) {
                          return <td key={p.id} colSpan={HORARIOS.length} className="horarios-last" style={{ backgroundColor: "#f3f4f6", color: "#9ca3af" }}>-</td>;
                        }
                        const isFixedOff = (p.folgas_fixas || "").split(",").includes(String(dateObj.getDay()));
                        const status = attendance[`${p.id}_${dateStr}`] || (isFixedOff ? "Folga Fixa Semanal" : "Trabalhado");
                        const option = STATUS_OPTIONS.find((opt) => opt.value === status);
                        const dia = horarios[`${p.id}_${dateStr}`];
                        const textoNoLugar = !dia && STATUS_SEM_EXPEDIENTE.includes(status);
                        return (
                          <td key={p.id} colSpan={HORARIOS.length} className={`horarios-last ${option?.className || ""}`}>
                            <div className="horarios-dia">
                              {status !== "Trabalhado" && (
                                <span className={`horarios-status ${textoNoLugar ? "no-lugar" : ""}`}>{option?.label || status}</span>
                              )}
                              {HORARIOS.map((h) => (
                                <HorarioInput
                                  key={h.key}
                                  value={dia?.[h.key] || ""}
                                  label={`${p.name.split(" ")[0]}, ${formatDisplayDate(dateStr)} (${option?.label || status}): ${h.label}`}
                                  onSave={(value) => handleSaveHorarios(p, dateObj, { [h.key]: value })}
                                />
                              ))}
                              {dia && (
                                <button
                                  type="button"
                                  className={`horarios-padrao-btn horarios-apagar-btn ${HORARIOS.some((h) => !dia[h.key]) ? "ao-lado" : ""}`}
                                  tabIndex={-1}
                                  title="Apagar os horários deste dia"
                                  aria-label={`Apagar os horários de ${p.name.split(" ")[0]} em ${formatDisplayDate(dateStr)}`}
                                  onClick={() => handleClearHorarios(p, dateObj, dia)}
                                >
                                  <Icons.BsTrash />
                                </button>
                              )}
                              {!textoNoLugar && HORARIOS.some((h) => !dia?.[h.key]) && (
                                <button
                                  type="button"
                                  className="horarios-padrao-btn"
                                  tabIndex={-1}
                                  title={`Preencher horário padrão: ${HORARIOS.map((h) => HORARIOS_PADRAO[h.key]).join(", ")}`}
                                  aria-label={`Preencher horário padrão de ${p.name.split(" ")[0]} em ${formatDisplayDate(dateStr)}`}
                                  onMouseDown={(e) => e.preventDefault()} // mantém o foco no campo que estiver sendo digitado
                                  onClick={() => handleFillPadrao(p, dateObj)}
                                >
                                  <Icons.BsLightningFill />
                                </button>
                              )}
                            </div>
                          </td>
                        );
                      })}
                      {selectedEmployee !== "all" && <td style={{ width: "100%", borderRight: "none" }}></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : isTransposed ? (
          <div className="frequencia-table-wrapper">
            <table className="frequencia-table transposed">
              <thead>
                <tr>
                  <th className="sticky-name">Funcionário</th>
                  {datesList.map((dateObj) => {
                    const dateStr = getLocalDateString(dateObj);
                    const isHoliday = globalHolidays[dateStr];
                    const colClass = getDateColumnClass(dateObj, dateStr);
                    return (
                      <th key={dateStr} className={`date-col ${colClass}`} title={isHoliday || undefined}>
                        <div>
                          {formatDisplayDate(dateStr)}
                          {isHoliday && (
                            <Icons.BsBriefcaseFill
                              style={{ marginLeft: "6px", color: "var(--primary-color)", fontSize: "1.1rem", verticalAlign: "middle" }}
                            />
                          )}
                        </div>
                        <div className="date-col-weekday">{getWeekdayAbbreviation(dateObj)}</div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {displayProfiles.map((p, rowIndex) => {
                  const workedCount = getWorkedDaysCount(p.id);
                  const firstName = p.name.split(" ")[0] || p.name;
                  const isNearBottom = displayProfiles.length > 4 && rowIndex >= displayProfiles.length - 3;
                  return (
                    <tr key={p.id}>
                      <td className="sticky-name" title={p.email}>
                        <Link to={`/configuracoes/cadastro-pessoas/${p.id}`} style={{ color: 'inherit', textDecoration: 'none', cursor: 'pointer' }} title={`Ver perfil de ${firstName}`}>
                          <span style={{ textDecoration: 'underline', textDecorationColor: 'rgba(0,0,0,0.2)' }}>{firstName}</span>
                        </Link>
                        <span style={{ marginLeft: '8px', fontSize: '1.2rem', fontWeight: 700, color: '#ffffff', background: '#784e21', padding: '2px 8px', borderRadius: '20px', display: 'inline-block', verticalAlign: 'middle', boxShadow: '0 2px 4px rgba(0,0,0,0.1)' }}>
                          {workedCount}d
                        </span>
                      </td>
                      {datesList.map((dateObj) => {
                        const dateStr = getLocalDateString(dateObj);
                        return renderAttendanceCell(p, dateObj, dateStr, isNearBottom, dateStr, getDateColumnClass(dateObj, dateStr));
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="frequencia-table-wrapper">
            <table className="frequencia-table">
              <thead>
                <tr>
                  <th className="sticky-date">Data</th>
                  <th className="sticky-day">Dia</th>
                  {displayProfiles.map((p) => {
                    const workedCount = getWorkedDaysCount(p.id);
                    const firstName = p.name.split(" ")[0] || p.name;
                    const displayName = p.short_id ? `${firstName}` : firstName;
                    return (
                      <th key={p.id} title={p.email} style={{ whiteSpace: 'nowrap', width: selectedEmployee !== "all" ? "250px" : "auto", minWidth: selectedEmployee !== "all" ? "250px" : "auto" }}>
                        <Link to={`/configuracoes/cadastro-pessoas/${p.id}`} style={{ color: 'inherit', textDecoration: 'none', cursor: 'pointer' }} title={`Ver perfil de ${displayName}`}>
                          <span style={{ textDecoration: 'underline', textDecorationColor: 'rgba(0,0,0,0.2)' }}>{displayName}</span>
                        </Link>
                        <span style={{ marginLeft: '8px', fontSize: '1.2rem', fontWeight: 700, color: '#ffffff', background: '#784e21', padding: '2px 8px', borderRadius: '20px', display: 'inline-block', verticalAlign: 'middle', boxShadow: '0 2px 4px rgba(0,0,0,0.1)' }}>
                          {workedCount}d
                        </span>
                      </th>
                    );
                  })}
                  {selectedEmployee !== "all" && <th style={{ width: "100%", background: "transparent", borderRight: "none" }}></th>}
                </tr>
              </thead>
              <tbody>
                {datesList.map((dateObj, rowIndex) => {
                  const dateStr = getLocalDateString(dateObj);
                  const displayDate = formatDisplayDate(dateStr);
                  const weekdayStr = getWeekdayAbbreviation(dateObj);
                  const isWeekend = dateObj.getDay() === 0 || dateObj.getDay() === 6; // Sunday or Saturday
                  const isToday = dateStr === todayStr;
                  const isNearBottom = rowIndex > datesList.length - 8;
                  const isHoliday = globalHolidays[dateStr];
                  const isCurrentMonth = dateObj.getMonth() === month - 1;
                  const isFirstDay = dateObj.getDate() === 1;

                  return (
                    <tr
                      key={dateStr}
                      className={`${isWeekend ? "weekend" : ""} ${isToday ? "today" : ""} ${isHoliday ? "holiday-row" : ""} ${!isCurrentMonth ? "other-month-row" : ""} ${isFirstDay ? "first-day-row" : ""}`}
                    >
                      {/* Sticky Date */}
                      <td className="sticky-date">
                        {displayDate}
                        {isHoliday && (
                          <Icons.BsBriefcaseFill 
                            title={isHoliday} 
                            style={{ marginLeft: "8px", color: "var(--primary-color)", fontSize: "1.2rem", verticalAlign: "middle" }} 
                          />
                        )}
                      </td>
                      {/* Sticky Weekday */}
                      <td className="sticky-day">{weekdayStr}</td>

                      {/* Employee Dropdowns */}
                      {displayProfiles.map((p) => renderAttendanceCell(p, dateObj, dateStr, isNearBottom, p.id))}
                      {selectedEmployee !== "all" && <td style={{ width: "100%", borderRight: "none" }}></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

      </div>

      {/* Modal de Comentário */}
      {activeCommentModal && (
        <div className="modal-overlay">
          <div className="modal-content comment-modal">
            <h2>
              {comments[`${activeCommentModal.employeeId}_${activeCommentModal.date}`]
                ? "Editar Comentário"
                : "Adicionar Comentário"}
            </h2>
            <p style={{ fontSize: "12px", color: "var(--text-muted)", margin: "-8px 0 8px 0" }}>
              Colaborador: {profiles.find(p => p.id === activeCommentModal.employeeId)?.name} | Data: {formatDisplayDate(activeCommentModal.date)}
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSaveComment(activeCommentModal.employeeId, activeCommentModal.date, activeCommentModal.text);
              }}
              style={{ display: "flex", flexDirection: "column", gap: "16px" }}
            >
              <div className="form-group">
                <label>Comentário / Observação</label>
                <textarea
                  required
                  rows={4}
                  value={activeCommentModal.text}
                  onChange={(e) => setActiveCommentModal({ ...activeCommentModal, text: e.target.value })}
                  placeholder="Ex: Chegou 15 minutos atrasado devido ao trânsito."
                  style={{
                    padding: "10px",
                    border: "1px solid var(--border-color)",
                    borderRadius: "6px",
                    fontFamily: "inherit",
                    fontSize: "14px",
                    resize: "vertical",
                  }}
                />
              </div>
              <div className="modal-actions" style={{ justifyContent: "space-between" }}>
                {comments[`${activeCommentModal.employeeId}_${activeCommentModal.date}`] ? (
                  <button
                    type="button"
                    className="delete-btn icon-btn"
                    title="Excluir Comentário"
                    onClick={() => handleDeleteComment(activeCommentModal.employeeId, activeCommentModal.date)}
                    style={{ padding: "10px 14px", borderRadius: "8px", display: "flex", alignItems: "center", gap: "6px", backgroundColor: "rgba(239, 68, 68, 0.1)", color: "#ef4444", border: "none", cursor: "pointer" }}
                  >
                    <Icons.BsTrash /> Excluir
                  </button>
                ) : (
                  <div />
                )}
                <div style={{ display: "flex", gap: "12px" }}>
                  <button
                    type="button"
                    className="cancel-btn"
                    onClick={() => setActiveCommentModal(null)}
                  >
                    Cancelar
                  </button>
                  <button type="submit" className="primary-btn" style={{ marginTop: 0 }}>
                    <Icons.BsCheckLg /> Salvar
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal de Exportação em PDF */}
      {showPdfModal && (
        <div className="modal-overlay" onClick={() => setShowPdfModal(false)}>
          <div className="modal-content pdf-export-modal" onClick={(e) => e.stopPropagation()}>
            <h2>Exportar PDF</h2>
            <p className="pdf-export-subtitle">
              {monthsList.find((m) => m.value === month)?.label} de {year} · escolha quem entra no PDF
            </p>

            <div className="pdf-export-toolbar">
              <span>{pdfSelectedIds.length} de {profiles.length} selecionados</span>
              <div>
                <button type="button" className="pdf-link-btn" onClick={() => setPdfSelectedIds(profiles.map((p) => p.id))}>
                  Marcar todos
                </button>
                <button type="button" className="pdf-link-btn" onClick={() => setPdfSelectedIds([])}>
                  Desmarcar todos
                </button>
              </div>
            </div>

            <div className="pdf-export-list">
              {profiles.map((p) => (
                <label key={p.id} className={`pdf-export-item ${pdfSelectedIds.includes(p.id) ? "checked" : ""}`}>
                  <input
                    type="checkbox"
                    checked={pdfSelectedIds.includes(p.id)}
                    onChange={() => togglePdfEmployee(p.id)}
                  />
                  <span>{p.short_id ? `${p.short_id} - ` : ""}{p.name}</span>
                </label>
              ))}
            </div>

            <label className="pdf-export-item">
              <input
                type="checkbox"
                checked={pdfIncludeHorarios}
                onChange={(e) => setPdfIncludeHorarios(e.target.checked)}
              />
              <span>Incluir os horários (uma página para cada funcionário com horário anotado)</span>
            </label>

            <div className="modal-actions">
              <button type="button" className="cancel-btn" onClick={() => setShowPdfModal(false)}>
                Cancelar
              </button>
              <button
                type="button"
                className="primary-btn"
                style={{ marginTop: 0 }}
                disabled={pdfSelectedIds.length === 0}
                onClick={handleExportPDF}
              >
                <Icons.BsFilePdf /> Gerar PDF
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Status de Dias Trabalhados */}
      {showStatusLegendModal && (
        <div style={{
          position: "fixed", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.5)",
          display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000
        }}>
          <div style={{ backgroundColor: "#fff", padding: "32px", borderRadius: "12px", width: "600px", maxWidth: "90%", boxShadow: "0 10px 25px rgba(0,0,0,0.2)" }}>
            <h3 style={{ marginTop: 0, marginBottom: "16px", color: "var(--secondary-color)", display: "flex", alignItems: "center", gap: "10px", fontSize: "1.5rem" }}>
              <Icons.BsInfoCircleFill color="var(--primary-color)" />
              O que conta como dia trabalhado?
            </h3>
            
            <p style={{ color: "#64748b", marginBottom: "24px", lineHeight: "1.6", fontSize: "1.1rem" }}>
              Para o cálculo automático de previsão de <strong>Vale Transporte (VT)</strong> e <strong>Vale Refeição (VR)</strong>, os status de frequência são classificados da seguinte forma:
            </p>

            <div style={{ display: "flex", gap: "32px" }}>
              <div style={{ flex: 1 }}>
                <h4 style={{ color: "#16a34a", marginBottom: "16px", borderBottom: "2px solid #bbf7d0", paddingBottom: "8px", fontSize: "1.35rem", display: "flex", alignItems: "center", gap: "8px" }}>
                  <Icons.BsCheckCircleFill /> Considerados (Sim)
                </h4>
                <ul style={{ paddingLeft: "0", color: "#475569", margin: 0, display: "flex", flexDirection: "column", gap: "12px", listStyle: "none", fontSize: "1.15rem" }}>
                  <li><span style={{ color: "#16a34a", marginRight: "6px" }}>•</span> Trabalhado</li>
                  <li><span style={{ color: "#16a34a", marginRight: "6px" }}>•</span> Declaração de Horas</li>
                  <li><span style={{ color: "#16a34a", marginRight: "6px" }}>•</span> Saída Antecipada</li>
                  <li><span style={{ color: "#16a34a", marginRight: "6px" }}>•</span> Atraso</li>
                  <li><span style={{ color: "#16a34a", marginRight: "6px" }}>•</span> Registro Formal</li>
                  <li><span style={{ color: "#16a34a", marginRight: "6px" }}>•</span> Rescisão de Contrato</li>
                  <li><span style={{ color: "#16a34a", marginRight: "6px" }}>•</span> Período de Teste</li>
                  <li><span style={{ color: "#16a34a", marginRight: "6px" }}>•</span> Outro</li>
                </ul>
              </div>
              <div style={{ flex: 1 }}>
                <h4 style={{ color: "#dc2626", marginBottom: "16px", borderBottom: "2px solid #fecaca", paddingBottom: "8px", fontSize: "1.35rem", display: "flex", alignItems: "center", gap: "8px" }}>
                  <Icons.BsXCircleFill /> Não Considerados (Não)
                </h4>
                <ul style={{ paddingLeft: "0", color: "#475569", margin: 0, display: "flex", flexDirection: "column", gap: "12px", listStyle: "none", fontSize: "1.15rem" }}>
                  <li><span style={{ color: "#dc2626", marginRight: "6px" }}>•</span> Falta Não Justificada</li>
                  <li><span style={{ color: "#dc2626", marginRight: "6px" }}>•</span> Atestado</li>
                  <li><span style={{ color: "#dc2626", marginRight: "6px" }}>•</span> Folga</li>
                  <li><span style={{ color: "#dc2626", marginRight: "6px" }}>•</span> Domingo de Folga</li>
                  <li><span style={{ color: "#dc2626", marginRight: "6px" }}>•</span> Folga Compensatória</li>
                  <li><span style={{ color: "#dc2626", marginRight: "6px" }}>•</span> Férias</li>
                </ul>
              </div>
            </div>

            <div style={{ marginTop: "32px", textAlign: "right", borderTop: "1px solid #e2e8f0", paddingTop: "16px" }}>
              <button 
                onClick={() => setShowStatusLegendModal(false)}
                style={{ backgroundColor: "var(--primary-color)", color: "#fff", border: "none", padding: "10px 24px", borderRadius: "8px", cursor: "pointer", fontWeight: 600, fontSize: "1.1rem" }}
              >
                Entendi
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default Frequencia;
