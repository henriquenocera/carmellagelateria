import React, { useEffect, useMemo, useRef, useState } from "react";
import { Helmet } from "react-helmet";
import * as Icons from "react-icons/bs";
import { Link } from "react-router-dom";
import "../css/Frequencia.css";
import "../css/GeradorEscala.css";
import supabase from "../services/supabase-client";
import { useAuth } from "../AuthProvider";

/*
 * Gerador de Escala
 * Monta a escala (dias trabalhados e folgas) de um mês para todos os funcionários
 * que têm controle de frequência. Enquanto não é aprovada, a escala fica como
 * rascunho neste navegador (localStorage). Ao aprovar, grava dia a dia na tabela
 * `frequencia`, com os mesmos valores de status usados na página Frequência.
 */

interface Profile {
  id: string;
  short_id: string | null;
  name: string;
  email: string;
  controlar_frequencia?: boolean | null;
  folgas_fixas?: string | null;
  ativo?: boolean | null;
  data_registro?: string | null;
}

type StatusMap = { [key: string]: string }; // key: employeeId_dateStr

// Valores gravados no banco (iguais aos da página Frequência)
const ST_TRABALHADO = "Trabalhado";
const ST_FOLGA = "Folga Fixa Semanal"; // exibido como "Folga"
const ST_DOMINGO = "Domingo de Folga";
const ST_COMPENSATORIA = "Folga Compensatória";

// Status que a escala pode definir. Qualquer outro status já lançado na Frequência
// (Atestado, Férias, Falta etc.) fica travado e não é alterado pela escala.
const ESCALA_STATUSES = [ST_TRABALHADO, ST_FOLGA, ST_DOMINGO, ST_COMPENSATORIA];

const STATUS_INFO: { [status: string]: { short: string; label: string; className: string } } = {
  "Trabalhado": { short: "T", label: "Trabalhado", className: "status-trabalhado" },
  "Falta Não Justificada": { short: "FNJ", label: "Falta Não Justificada", className: "status-falta-n-just" },
  "Atestado": { short: "AT", label: "Atestado", className: "status-atestado" },
  "Declaração de Horas": { short: "DH", label: "Declaração de Horas", className: "status-declaracao-horas" },
  "Saída Antecipada": { short: "SA", label: "Saída Antecipada", className: "status-saida-antecipada" },
  "Atraso": { short: "ATR", label: "Atraso", className: "status-atraso" },
  "Folga Fixa Semanal": { short: "F", label: "Folga", className: "status-folga-fixa" },
  "Domingo de Folga": { short: "DF", label: "Domingo de Folga", className: "status-folga-dom" },
  "Folga Compensatória": { short: "FC", label: "Folga Compensatória", className: "status-folga-comp" },
  "Férias": { short: "FÉR", label: "Férias", className: "status-ferias" },
  "Período de Teste": { short: "PT", label: "Período de Teste", className: "status-periodo-teste" },
  "Registro Formal": { short: "RF", label: "Registro Formal", className: "status-registro-formal" },
  "Rescisão de Contrato": { short: "RC", label: "Rescisão de Contrato", className: "status-rescisao-contrato" },
  "Outro": { short: "OUT", label: "Outro", className: "status-outro" },
};

// Mesma regra de "dia trabalhado" da página Frequência
const WORKED_STATUSES = [
  "Trabalhado",
  "Declaração de Horas",
  "Saída Antecipada",
  "Atraso",
  "Registro Formal",
  "Rescisão de Contrato",
  "Outro",
];

const OFF_STATUSES = [ST_FOLGA, ST_DOMINGO, ST_COMPENSATORIA];

const BRUSHES = [
  { value: ST_FOLGA, label: "Folga", hint: "No domingo vira \"Domingo de Folga\"" },
  { value: ST_COMPENSATORIA, label: "Folga Compensatória", hint: "" },
  { value: ST_TRABALHADO, label: "Trabalhado", hint: "" },
];

const WEEKDAYS_SHORT = ["dom.", "seg.", "ter.", "qua.", "qui.", "sex.", "sáb."];

const MONTHS = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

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

// Folga no domingo é registrada como "Domingo de Folga"; fora do domingo, como "Folga"
const normalizeForDay = (status: string, dateObj: Date) => {
  const isSunday = dateObj.getDay() === 0;
  if (status === ST_FOLGA && isSunday) return ST_DOMINGO;
  if (status === ST_DOMINGO && !isSunday) return ST_FOLGA;
  return status;
};

interface GeradorConfig {
  folgasPorSemana?: string;
  garantirDomingo?: boolean;
  maxDomingos?: string;
  domingoExclusivo?: boolean;
  semTresSeguidos?: boolean;
  segundaAposDomingo?: boolean;
  minPessoas?: string;
  diasEvitar?: number[];
}

const CONFIG_STORAGE_KEY = "gerador-escala-config";

const loadConfig = (): GeradorConfig => {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
};

// "" ou valor inválido = null (regra desligada)
const parseIntOrNull = (v: string) => {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const n = parseInt(String(v), 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

type Day = { dateObj: Date; dateStr: string };

// Semanas de segunda a domingo (mesma divisão usada na geração automática).
// O separador visual fica antes de cada segunda-feira, exceto no dia 1.
const isWeekStart = (dateObj: Date) => dateObj.getDay() === 1 && dateObj.getDate() !== 1;

const draftStorageKey = (year: number, month: number) =>
  `gerador-escala-rascunho-${year}-${String(month).padStart(2, "0")}`;

interface StoredDraft {
  draft: StatusMap;
  savedAt: string;
  selectedIds?: string[]; // funcionários escolhidos para a escala do mês
  placeholders?: { id: string; name: string }[]; // funcionários temporários (só simulação)
  diasBloqueados?: string[]; // dias em que ninguém pode folgar
  pedidos?: { [employeeId: string]: string[] }; // dias de folga pedidos por funcionário
}

// Funcionários temporários existem só no rascunho: nunca são gravados na Frequência
const TEMP_PREFIX = "temp-";
const isTemp = (p: { id: string }) => p.id.startsWith(TEMP_PREFIX);
const displayName = (p: { id: string; name: string }) => (isTemp(p) ? p.name : p.name.split(" ")[0] || p.name);

const makePlaceholder = (id: string, name: string): Profile => ({
  id,
  name,
  short_id: null,
  email: "",
  controlar_frequencia: true,
  folgas_fixas: null,
  ativo: true,
  data_registro: null,
});

function GeradorEscala() {
  const { user } = useAuth();
  const today = new Date();
  // Por padrão abre no mês seguinte, que é o mês que normalmente está sendo planejado
  const [month, setMonth] = useState<number>(today.getMonth() === 11 ? 1 : today.getMonth() + 2);
  const [year, setYear] = useState<number>(today.getMonth() === 11 ? today.getFullYear() + 1 : today.getFullYear());

  // Funcionários que podem entrar na escala (ativos, com frequência e sem folga fixa)
  const [realProfiles, setRealProfiles] = useState<Profile[]>([]);
  // Funcionários temporários adicionados só para simular a escala
  const [placeholders, setPlaceholders] = useState<Profile[]>([]);
  const [newPlaceholderName, setNewPlaceholderName] = useState("");
  // Restrições e pedidos do mês (ficam no rascunho)
  const [diasBloqueados, setDiasBloqueados] = useState<string[]>([]);
  const [pedidos, setPedidos] = useState<{ [employeeId: string]: string[] }>({});
  const [pedidoEmployeeId, setPedidoEmployeeId] = useState<string>("");
  const allProfiles = useMemo(() => [...realProfiles, ...placeholders], [realProfiles, placeholders]);
  // Funcionários escolhidos para montar a escala deste mês
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const profiles = useMemo(
    () => allProfiles.filter((p) => selectedIds.includes(p.id)),
    [allProfiles, selectedIds]
  );
  const [dbStatus, setDbStatus] = useState<StatusMap>({});
  const [holidays, setHolidays] = useState<{ [date: string]: string }>({});
  const [draft, setDraft] = useState<StatusMap>({});
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Parâmetros da geração automática
  // (salvos neste navegador para não precisar digitar de novo a cada mês)
  const savedConfig = useMemo(() => loadConfig(), []);
  const [folgasPorSemana, setFolgasPorSemana] = useState<string>(savedConfig.folgasPorSemana ?? "1");
  const [garantirDomingo, setGarantirDomingo] = useState<boolean>(savedConfig.garantirDomingo ?? true);
  const [maxDomingos, setMaxDomingos] = useState<string>(savedConfig.maxDomingos ?? ""); // vazio = sem limite
  const [domingoExclusivo, setDomingoExclusivo] = useState<boolean>(savedConfig.domingoExclusivo ?? false);
  const [semTresSeguidos, setSemTresSeguidos] = useState<boolean>(savedConfig.semTresSeguidos ?? false);
  const [segundaAposDomingo, setSegundaAposDomingo] = useState<boolean>(savedConfig.segundaAposDomingo ?? false);
  const [minPessoas, setMinPessoas] = useState<string>(savedConfig.minPessoas ?? ""); // vazio = sem mínimo
  const [diasEvitar, setDiasEvitar] = useState<number[]>(savedConfig.diasEvitar ?? []);

  useEffect(() => {
    try {
      const cfg: GeradorConfig = {
        folgasPorSemana,
        garantirDomingo,
        maxDomingos,
        domingoExclusivo,
        semTresSeguidos,
        segundaAposDomingo,
        minPessoas,
        diasEvitar,
      };
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
    } catch (e) {
      // sem localStorage: apenas não guarda as preferências
    }
  }, [folgasPorSemana, garantirDomingo, maxDomingos, domingoExclusivo, semTresSeguidos, segundaAposDomingo, minPessoas, diasEvitar]);

  // Regras numéricas já interpretadas (null = regra desligada)
  const rules = useMemo(
    () => ({
      folgasPorSemana: Math.max(0, Math.min(7, parseIntOrNull(folgasPorSemana) ?? 0)),
      maxDomingos: parseIntOrNull(maxDomingos),
      minPessoas: parseIntOrNull(minPessoas),
      garantirDomingo,
      domingoExclusivo,
      semTresSeguidos,
      segundaAposDomingo,
    }),
    [folgasPorSemana, maxDomingos, minPessoas, garantirDomingo, domingoExclusivo, semTresSeguidos, segundaAposDomingo]
  );

  const [brush, setBrush] = useState<string>(ST_FOLGA);
  const paintingRef = useRef<{ active: boolean; value: string | null }>({ active: false, value: null });

  const [showApproveModal, setShowApproveModal] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approveMessage, setApproveMessage] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  const yearsList = Array.from({ length: 5 }, (_, i) => today.getFullYear() - 2 + i);

  // Dias do mês selecionado
  const days = useMemo(() => {
    const total = new Date(year, month, 0).getDate();
    return Array.from({ length: total }, (_, i) => {
      const dateObj = new Date(year, month - 1, i + 1);
      return { dateObj, dateStr: getLocalDateString(dateObj) };
    });
  }, [year, month]);

  // Semanas de segunda a domingo (as das pontas do mês podem ser incompletas)
  const weeks = useMemo(() => {
    const list: Day[][] = [];
    days.forEach((d) => {
      if (list.length === 0 || d.dateObj.getDay() === 1) list.push([]);
      list[list.length - 1].push(d);
    });
    return list;
  }, [days]);

  // Folgas esperadas para um funcionário numa semana (proporcional nos dias ativos)
  const expectedOffInWeek = (p: Profile, week: Day[]) => {
    const activeDays = week.filter((d) => !isBeforeAdmission(p, d.dateStr)).length;
    return Math.round((rules.folgasPorSemana * activeDays) / 7);
  };

  useEffect(() => {
    if (user) fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, month, year]);

  // Para de pintar ao soltar o mouse em qualquer lugar da tela
  useEffect(() => {
    const stop = () => {
      paintingRef.current = { active: false, value: null };
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  // ---------- Regras de célula ----------

  const isBeforeAdmission = (p: Profile, dateStr: string) => !!p.data_registro && dateStr < p.data_registro;

  // Célula travada: já tem na Frequência um status que não é de escala (Atestado, Férias, Falta...)
  const isLocked = (p: Profile, dateStr: string, db: StatusMap = dbStatus) => {
    if (isBeforeAdmission(p, dateStr)) return true;
    const existing = db[`${p.id}_${dateStr}`];
    return !!existing && !ESCALA_STATUSES.includes(existing);
  };

  // O que a página Frequência mostra hoje para a célula (registro salvo ou padrão pela folga fixa)
  const frequenciaDisplay = (p: Profile, dateObj: Date, dateStr: string, db: StatusMap = dbStatus) => {
    const existing = db[`${p.id}_${dateStr}`];
    if (existing) return existing;
    const fixed = p.folgas_fixas ? p.folgas_fixas.split(",") : [];
    return fixed.includes(String(dateObj.getDay())) ? ST_FOLGA : ST_TRABALHADO;
  };

  const buildFromFrequencia = (list: Profile[], db: StatusMap) => {
    const map: StatusMap = {};
    list.forEach((p) => {
      days.forEach(({ dateObj, dateStr }) => {
        if (isBeforeAdmission(p, dateStr)) return;
        map[`${p.id}_${dateStr}`] = normalizeForDay(frequenciaDisplay(p, dateObj, dateStr, db), dateObj);
      });
    });
    return map;
  };

  // ---------- Carregamento ----------

  async function fetchData() {
    try {
      setLoading(true);
      setError(null);
      setApproveMessage(null);

      const startStr = `${year}-${String(month).padStart(2, "0")}-01`;
      const endStr = getLocalDateString(new Date(year, month, 0));

      const [profilesRes, freqRes, feriadosRes] = await Promise.all([
        supabase
          .from("profiles")
          .select("id, short_id, name, email, controlar_frequencia, folgas_fixas, ativo, data_registro")
          .order("name", { ascending: true }),
        supabase.from("frequencia").select("employee_id, date, status").gte("date", startStr).lte("date", endStr),
        supabase.from("feriados_globais").select("*").gte("date", startStr).lte("date", endStr),
      ]);

      if (profilesRes.error) throw profilesRes.error;
      if (freqRes.error) throw freqRes.error;
      if (feriadosRes.error) throw feriadosRes.error;

      // Mesmo filtro da página Frequência, e só quem não tem folga fixa marcada
      // (quem tem folga fixa continua seguindo a folga fixa e fica fora da escala)
      const list: Profile[] = (profilesRes.data || []).filter(
        (p: any) =>
          p.controlar_frequencia !== false &&
          p.ativo !== false &&
          !(p.folgas_fixas && String(p.folgas_fixas).trim() !== "")
      );

      const db: StatusMap = {};
      (freqRes.data || []).forEach((row: any) => {
        db[`${row.employee_id}_${row.date}`] = row.status;
      });

      const hMap: { [date: string]: string } = {};
      (feriadosRes.data || []).forEach((f: any) => {
        hMap[f.date] = f.name;
      });

      // Começa pelo que a Frequência mostra hoje e aplica o rascunho salvo por cima
      let savedAt: string | null = null;
      let phs: Profile[] = [];
      let stored: StoredDraft | null = null;
      try {
        const raw = localStorage.getItem(draftStorageKey(year, month));
        if (raw) stored = JSON.parse(raw);
        if (stored && Array.isArray(stored.placeholders)) {
          phs = stored.placeholders
            .filter((ph) => ph && typeof ph.id === "string" && ph.id.startsWith(TEMP_PREFIX))
            .map((ph) => makePlaceholder(ph.id, ph.name || "Temporário"));
        }
      } catch (e) {
        console.warn("Rascunho de escala inválido, ignorando.", e);
        stored = null;
      }
      const combined = [...list, ...phs];
      const base = buildFromFrequencia(combined, db);
      let selected: string[] = combined.map((p) => p.id); // por padrão, todos selecionados
      let bloqueados: string[] = [];
      const peds: { [employeeId: string]: string[] } = {};
      try {
        if (stored) {
          combined.forEach((p) => {
            days.forEach(({ dateStr }) => {
              const key = `${p.id}_${dateStr}`;
              const value = stored.draft?.[key];
              if (value && ESCALA_STATUSES.includes(value) && !isLocked(p, dateStr, db)) {
                base[key] = value;
              }
            });
          });
          savedAt = stored.savedAt || null;
          if (Array.isArray(stored.diasBloqueados)) {
            bloqueados = stored.diasBloqueados.filter((d) => days.some((x) => x.dateStr === d));
          }
          if (stored.pedidos && typeof stored.pedidos === "object") {
            Object.entries(stored.pedidos).forEach(([id, list]) => {
              if (!combined.some((p) => p.id === id) || !Array.isArray(list)) return;
              const valid = list.filter((d) => days.some((x) => x.dateStr === d));
              if (valid.length > 0) peds[id] = valid;
            });
          }
          if (Array.isArray(stored.selectedIds)) {
            selected = stored.selectedIds.filter((id) => combined.some((p) => p.id === id));
          }
        }
      } catch (e) {
        console.warn("Rascunho de escala inválido, ignorando.", e);
      }

      setRealProfiles(list);
      setPlaceholders(phs);
      setSelectedIds(selected);
      setDiasBloqueados(bloqueados);
      setPedidos(peds);
      setDbStatus(db);
      setHolidays(hMap);
      setDraft(base);
      setDraftSavedAt(savedAt);
    } catch (err: any) {
      console.error("Erro ao carregar dados da escala:", err);
      setError("Erro ao carregar funcionários e frequência do mês.");
    } finally {
      setLoading(false);
    }
  }

  // ---------- Rascunho ----------

  const saveToStorage = (
    nextDraft: StatusMap,
    nextSelected: string[],
    nextPlaceholders: Profile[] = placeholders,
    extras: { diasBloqueados?: string[]; pedidos?: { [employeeId: string]: string[] } } = {}
  ) => {
    const savedAt = new Date().toISOString();
    try {
      const payload: StoredDraft = {
        draft: nextDraft,
        savedAt,
        selectedIds: nextSelected,
        placeholders: nextPlaceholders.map((ph) => ({ id: ph.id, name: ph.name })),
        diasBloqueados: extras.diasBloqueados ?? diasBloqueados,
        pedidos: extras.pedidos ?? pedidos,
      };
      localStorage.setItem(draftStorageKey(year, month), JSON.stringify(payload));
      setDraftSavedAt(savedAt);
    } catch (e) {
      console.warn("Não foi possível salvar o rascunho no navegador.", e);
    }
  };

  const updateDraft = (next: StatusMap) => {
    setDraft(next);
    saveToStorage(next, selectedIds);
  };

  // ---------- Seleção de funcionários ----------

  const updateSelection = (next: string[]) => {
    setSelectedIds(next);
    saveToStorage(draft, next);
  };

  const toggleEmployee = (id: string) => {
    updateSelection(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };

  // ---------- Funcionários temporários ----------

  const addPlaceholder = () => {
    const name = newPlaceholderName.trim() || `Temporário ${placeholders.length + 1}`;
    const ph = makePlaceholder(`${TEMP_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name);
    const nextPhs = [...placeholders, ph];
    const nextSelected = [...selectedIds, ph.id];
    setPlaceholders(nextPhs);
    setSelectedIds(nextSelected);
    setNewPlaceholderName("");
    saveToStorage(draft, nextSelected, nextPhs);
  };

  const removePlaceholder = (id: string) => {
    const nextPhs = placeholders.filter((ph) => ph.id !== id);
    const nextSelected = selectedIds.filter((x) => x !== id);
    const nextDraft: StatusMap = {};
    Object.keys(draft).forEach((k) => {
      if (!k.startsWith(`${id}_`)) nextDraft[k] = draft[k];
    });
    setPlaceholders(nextPhs);
    setSelectedIds(nextSelected);
    setDraft(nextDraft);
    saveToStorage(nextDraft, nextSelected, nextPhs);
  };

  // ---------- Dias sem folga e pedidos de folga ----------

  const toggleDiaBloqueado = (dateStr: string) => {
    const next = diasBloqueados.includes(dateStr)
      ? diasBloqueados.filter((d) => d !== dateStr)
      : [...diasBloqueados, dateStr].sort();
    setDiasBloqueados(next);
    saveToStorage(draft, selectedIds, placeholders, { diasBloqueados: next });
  };

  const savePedidos = (next: { [employeeId: string]: string[] }) => {
    setPedidos(next);
    saveToStorage(draft, selectedIds, placeholders, { pedidos: next });
  };

  const togglePedido = (employeeId: string, dateStr: string) => {
    const current = pedidos[employeeId] || [];
    const list = current.includes(dateStr) ? current.filter((d) => d !== dateStr) : [...current, dateStr].sort();
    const next = { ...pedidos };
    if (list.length > 0) next[employeeId] = list;
    else delete next[employeeId];
    savePedidos(next);
  };

  const removePedidos = (employeeId: string) => {
    const next = { ...pedidos };
    delete next[employeeId];
    savePedidos(next);
  };

  const discardDraft = () => {
    localStorage.removeItem(draftStorageKey(year, month));
    setDraftSavedAt(null);
    setDiasBloqueados([]);
    setPedidos({});
    setPlaceholders([]);
    setDraft(buildFromFrequencia(realProfiles, dbStatus));
    setSelectedIds(realProfiles.map((p) => p.id));
  };

  // ---------- Edição manual ----------

  const valueForBrush = (current: string, dateObj: Date) => {
    const target = normalizeForDay(brush, dateObj);
    // Clicar numa célula que já está com o status do pincel volta para Trabalhado
    return current === target ? ST_TRABALHADO : target;
  };

  const applyToCell = (p: Profile, dateObj: Date, dateStr: string, value: string, base: StatusMap) => {
    if (isLocked(p, dateStr)) return base;
    const key = `${p.id}_${dateStr}`;
    const normalized = normalizeForDay(value, dateObj);
    if (base[key] === normalized) return base;
    return { ...base, [key]: normalized };
  };

  const handleCellMouseDown = (p: Profile, dateObj: Date, dateStr: string) => {
    if (isLocked(p, dateStr)) return;
    const key = `${p.id}_${dateStr}`;
    const value = valueForBrush(draft[key] || ST_TRABALHADO, dateObj);
    paintingRef.current = { active: true, value };
    updateDraft(applyToCell(p, dateObj, dateStr, value, draft));
  };

  const handleCellMouseEnter = (p: Profile, dateObj: Date, dateStr: string) => {
    const { active, value } = paintingRef.current;
    if (!active || !value) return;
    updateDraft(applyToCell(p, dateObj, dateStr, value, draft));
  };

  // ---------- Ações em massa ----------

  const resetEditable = (fill: (p: Profile, dateObj: Date, dateStr: string) => string) => {
    const next: StatusMap = { ...draft };
    profiles.forEach((p) => {
      days.forEach(({ dateObj, dateStr }) => {
        if (isLocked(p, dateStr)) return;
        next[`${p.id}_${dateStr}`] = normalizeForDay(fill(p, dateObj, dateStr), dateObj);
      });
    });
    return next;
  };

  const handleClearAll = () => {
    updateDraft(resetEditable(() => ST_TRABALHADO));
  };

  /*
   * Geração automática (gulosa, respeitando as regras configuradas):
   * 1. Zera as células editáveis para Trabalhado e atende primeiro os pedidos de folga
   *    que couberem nas regras (sem passar das folgas da semana).
   * 2. Se "garantir domingo" estiver ligado, dá primeiro um domingo de folga para cada
   *    funcionário, no domingo com menos gente de folga.
   * 3. Completa as folgas de cada semana (segunda a domingo), uma rodada por vez entre
   *    todos os funcionários, sempre no dia com mais gente trabalhando e evitando os
   *    dias marcados em "Evitar folga em" quando der.
   * Em todos os passos uma folga só é dada se:
   *   - o dia não está marcado como "dia sem folga";
   *   - o dia continua com pelo menos o mínimo de pessoas trabalhando;
   *   - no domingo, o funcionário não passa do limite de domingos do mês;
   *   - no domingo, com "impedir 2 no mesmo domingo", ninguém mais folga nesse domingo.
   * Dias travados sem trabalho (Atestado, Férias...) contam como folga da semana.
   * O que não der para cumprir aparece nos avisos.
   */
  const handleAutoGenerate = () => {
    const next: StatusMap = resetEditable(() => ST_TRABALHADO);
    const keyOf = (p: Profile, d: Day) => `${p.id}_${d.dateStr}`;
    const statusOf = (p: Profile, d: Day) =>
      isLocked(p, d.dateStr) ? dbStatus[keyOf(p, d)] : next[keyOf(p, d)] || ST_TRABALHADO;

    // Contadores do mês
    const working: { [dateStr: string]: number } = {};
    const sundayOffs: { [dateStr: string]: number } = {}; // folgas de escala por domingo
    const employeeSundays: { [id: string]: number } = {};
    days.forEach((d) => {
      working[d.dateStr] = profiles.filter((p) => {
        if (isBeforeAdmission(p, d.dateStr)) return false;
        const st = statusOf(p, d);
        return !!st && WORKED_STATUSES.includes(st);
      }).length;
      sundayOffs[d.dateStr] = 0;
    });
    profiles.forEach((p) => (employeeSundays[p.id] = 0));

    const dayIndex: { [dateStr: string]: number } = {};
    days.forEach((d, i) => (dayIndex[d.dateStr] = i));
    const nextDay = (d: Day): Day | null => days[dayIndex[d.dateStr] + 1] || null;

    // É folga (de escala) neste dia, considerando também dias que estamos testando
    const isOffDay = (p: Profile, d: Day, assumed: string[]) => {
      if (assumed.includes(d.dateStr)) return true;
      if (isBeforeAdmission(p, d.dateStr)) return false;
      const st = statusOf(p, d);
      return !!st && OFF_STATUSES.includes(st);
    };

    // Tamanho da sequência de folgas que passa pelo dia d, se os dias "assumed" virarem folga
    const offRunWith = (p: Profile, d: Day, assumed: string[]) => {
      const idx = dayIndex[d.dateStr];
      let run = 1;
      for (let i = idx - 1; i >= 0 && isOffDay(p, days[i], assumed); i--) run++;
      for (let i = idx + 1; i < days.length && isOffDay(p, days[i], assumed); i++) run++;
      return run;
    };

    const canTakeOffSingle = (p: Profile, d: Day, assumed: string[] = []) => {
      if (diasBloqueados.includes(d.dateStr)) return false; // dia em que ninguém folga
      if (isLocked(p, d.dateStr)) return false;
      if (next[keyOf(p, d)] !== ST_TRABALHADO) return false;
      if (rules.minPessoas !== null && working[d.dateStr] - 1 < rules.minPessoas) return false;
      if (d.dateObj.getDay() === 0) {
        if (rules.maxDomingos !== null && employeeSundays[p.id] >= rules.maxDomingos) return false;
        if (rules.domingoExclusivo && sundayOffs[d.dateStr] > 0) return false;
      }
      if (rules.semTresSeguidos && offRunWith(p, d, [...assumed, d.dateStr]) >= 3) return false;
      return true;
    };

    // Segunda que precisa acompanhar uma folga de domingo (null = não precisa / já resolvida)
    const pairedMonday = (p: Profile, d: Day): Day | null => {
      if (!rules.segundaAposDomingo || d.dateObj.getDay() !== 0) return null;
      const mon = nextDay(d);
      if (!mon || isBeforeAdmission(p, mon.dateStr)) return null;
      const st = statusOf(p, mon);
      if (st && !WORKED_STATUSES.includes(st)) return null; // segunda já é folga/férias/atestado
      return mon;
    };

    const canTakeOff = (p: Profile, d: Day) => {
      const mon = pairedMonday(p, d);
      if (!mon) return canTakeOffSingle(p, d);
      // Domingo + segunda precisam caber juntos
      return canTakeOffSingle(p, d, [mon.dateStr]) && canTakeOffSingle(p, mon, [d.dateStr]);
    };

    const markOff = (p: Profile, d: Day) => {
      next[keyOf(p, d)] = normalizeForDay(ST_FOLGA, d.dateObj);
      working[d.dateStr]--;
      if (d.dateObj.getDay() === 0) {
        sundayOffs[d.dateStr]++;
        employeeSundays[p.id]++;
      }
    };

    const giveOff = (p: Profile, d: Day) => {
      const mon = pairedMonday(p, d);
      markOff(p, d);
      if (mon) markOff(p, mon);
    };

    // Dia com mais gente trabalhando primeiro (desempate aleatório)
    const pickDay = (candidates: Day[]) => {
      let best: Day | null = null;
      let bestScore = -Infinity;
      candidates.forEach((c) => {
        const score = working[c.dateStr] + Math.random() * 0.5;
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      });
      return best as Day | null;
    };

    const shuffled = [...profiles].sort(() => Math.random() - 0.5);

    // A semana ainda comporta mais uma folga para o funcionário?
    const weekOf = (d: Day) => weeks.find((w) => w.some((x) => x.dateStr === d.dateStr)) || [];
    const weekHasRoom = (p: Profile, d: Day) => {
      const week = weekOf(d);
      const offs = week.filter((x) => {
        if (isBeforeAdmission(p, x.dateStr)) return false;
        const st = statusOf(p, x);
        return !!st && !WORKED_STATUSES.includes(st);
      }).length;
      return offs < expectedOffInWeek(p, week);
    };
    const canTakeOffWithinWeek = (p: Profile, d: Day) => {
      if (!canTakeOff(p, d) || !weekHasRoom(p, d)) return false;
      const mon = pairedMonday(p, d);
      return !mon || weekHasRoom(p, mon);
    };

    // Passo 1: pedidos de folga (antes de tudo, sem passar das folgas da semana)
    shuffled.forEach((p) => {
      (pedidos[p.id] || []).forEach((dateStr) => {
        const d = days.find((x) => x.dateStr === dateStr);
        if (d && canTakeOffWithinWeek(p, d)) giveOff(p, d);
      });
    });

    // Passo 2: domingo garantido
    if (rules.garantirDomingo) {
      shuffled.forEach((p) => {
        const sundays = days.filter((d) => d.dateObj.getDay() === 0 && !isBeforeAdmission(p, d.dateStr));
        const alreadyOff = sundays.some((d) => {
          const st = statusOf(p, d);
          return !!st && !WORKED_STATUSES.includes(st);
        });
        if (alreadyOff) return;
        const chosen = pickDay(sundays.filter((d) => canTakeOffWithinWeek(p, d)));
        if (chosen) giveOff(p, chosen);
      });
    }

    // Passo 3: completa as folgas de cada semana
    weeks.forEach((week) => {
      const needed: { [id: string]: number } = {};
      profiles.forEach((p) => {
        const offAlready = week.filter((d) => {
          if (isBeforeAdmission(p, d.dateStr)) return false;
          const st = statusOf(p, d);
          return !!st && !WORKED_STATUSES.includes(st);
        }).length;
        needed[p.id] = Math.max(0, expectedOffInWeek(p, week) - offAlready);
      });

      const maxRounds = Math.max(0, ...Object.values(needed));
      for (let round = 0; round < maxRounds; round++) {
        shuffled.forEach((p) => {
          if (needed[p.id] <= round) return;
          const candidates = week.filter((d) => canTakeOff(p, d));
          const preferred = candidates.filter((d) => !diasEvitar.includes(d.dateObj.getDay()));
          const chosen = pickDay(preferred.length > 0 ? preferred : candidates);
          if (chosen) giveOff(p, chosen);
        });
      }
    });

    updateDraft(next);
  };

  // ---------- Resumos ----------

  const cellStatus = (p: Profile, dateStr: string) => {
    const key = `${p.id}_${dateStr}`;
    if (isLocked(p, dateStr)) return dbStatus[key] || null;
    return draft[key] || ST_TRABALHADO;
  };

  const employeeSummary = (p: Profile) => {
    let worked = 0;
    let off = 0;
    let sundaysOff = 0;
    days.forEach(({ dateObj, dateStr }) => {
      if (isBeforeAdmission(p, dateStr)) return;
      const st = cellStatus(p, dateStr);
      if (!st) return;
      if (WORKED_STATUSES.includes(st)) worked++;
      if (OFF_STATUSES.includes(st)) {
        off++;
        if (dateObj.getDay() === 0) sundaysOff++;
      }
    });
    return { worked, off, sundaysOff };
  };

  const workingOnDay = (dateStr: string) =>
    profiles.filter((p) => {
      if (isBeforeAdmission(p, dateStr)) return false;
      const st = cellStatus(p, dateStr);
      return !!st && WORKED_STATUSES.includes(st);
    }).length;

  // Alterações que serão gravadas na Frequência ao aprovar
  const pendingChanges = useMemo(() => {
    const list: { profile: Profile; dateObj: Date; dateStr: string; from: string; to: string; isNew: boolean }[] = [];
    profiles.forEach((p) => {
      if (isTemp(p)) return; // temporários nunca vão para a Frequência
      days.forEach(({ dateObj, dateStr }) => {
        if (isLocked(p, dateStr)) return;
        const key = `${p.id}_${dateStr}`;
        const to = draft[key] || ST_TRABALHADO;
        const existing = dbStatus[key];
        if (existing === to) return;
        list.push({
          profile: p,
          dateObj,
          dateStr,
          from: frequenciaDisplay(p, dateObj, dateStr),
          to,
          isNew: !existing,
        });
      });
    });
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles, days, draft, dbStatus]);

  const visibleChanges = pendingChanges.filter((c) => c.from !== c.to);
  const lockedCount = useMemo(
    () =>
      profiles.reduce(
        (acc, p) => acc + days.filter((d) => !isBeforeAdmission(p, d.dateStr) && isLocked(p, d.dateStr)).length,
        0
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profiles, days, dbStatus]
  );

  // Regras que a escala atual (gerada ou ajustada à mão) não cumpre
  const warnings = useMemo(() => {
    const list: string[] = [];
    const isOff = (p: Profile, dateStr: string) => {
      const st = cellStatus(p, dateStr);
      return !!st && OFF_STATUSES.includes(st);
    };

    profiles.forEach((p) => {
      const s = employeeSummary(p);
      const name = displayName(p);
      const activeDays = days.filter((d) => !isBeforeAdmission(p, d.dateStr)).length;
      if (activeDays === 0) return;

      const hasSunday = days.some((d) => d.dateObj.getDay() === 0 && !isBeforeAdmission(p, d.dateStr));
      if (rules.garantirDomingo && hasSunday && s.sundaysOff === 0) {
        list.push(`${name} está sem domingo de folga no mês.`);
      }
      if (rules.maxDomingos !== null && s.sundaysOff > rules.maxDomingos) {
        list.push(`${name} tem ${s.sundaysOff} domingos de folga (limite: ${rules.maxDomingos}).`);
      }

      // Sequências de folga e segunda após domingo
      let run = 0;
      days.forEach((d, i) => {
        const off = !isBeforeAdmission(p, d.dateStr) && isOff(p, d.dateStr);
        run = off ? run + 1 : 0;
        const nextIsOff = i + 1 < days.length && !isBeforeAdmission(p, days[i + 1].dateStr) && isOff(p, days[i + 1].dateStr);
        if (rules.semTresSeguidos && off && run >= 3 && !nextIsOff) {
          const startStr = days[i - run + 1].dateStr;
          list.push(`${name} tem ${run} dias seguidos de folga a partir de ${formatDisplayDate(startStr).slice(0, 5)}.`);
        }
        if (rules.segundaAposDomingo && off && d.dateObj.getDay() === 0 && i + 1 < days.length) {
          const mon = days[i + 1];
          const st = cellStatus(p, mon.dateStr);
          if (!isBeforeAdmission(p, mon.dateStr) && st && WORKED_STATUSES.includes(st)) {
            list.push(
              `${name} folga no domingo ${formatDisplayDate(d.dateStr).slice(0, 5)} mas trabalha na segunda ${formatDisplayDate(mon.dateStr).slice(0, 5)}.`
            );
          }
        }
      });

      weeks.forEach((week) => {
        const expected = expectedOffInWeek(p, week);
        if (expected === 0) return;
        const offs = week.filter((d) => {
          if (isBeforeAdmission(p, d.dateStr)) return false;
          const st = cellStatus(p, d.dateStr);
          return !!st && !WORKED_STATUSES.includes(st);
        }).length;
        if (offs < expected) {
          const first = week[0].dateStr;
          const last = week[week.length - 1].dateStr;
          list.push(
            `${name} tem ${offs} de ${expected} folga(s) na semana de ${formatDisplayDate(first).slice(0, 5)} a ${formatDisplayDate(last).slice(0, 5)}.`
          );
        }
      });
    });

    // Pedidos de folga não atendidos
    profiles.forEach((p) => {
      (pedidos[p.id] || []).forEach((dateStr) => {
        if (isBeforeAdmission(p, dateStr) || isOff(p, dateStr)) return;
        const d = days.find((x) => x.dateStr === dateStr);
        if (!d) return;
        list.push(
          `Pedido de ${displayName(p)} para ${formatDisplayDate(dateStr).slice(0, 5)} (${WEEKDAYS_SHORT[d.dateObj.getDay()]}) não foi atendido.`
        );
      });
    });

    days.forEach(({ dateObj, dateStr }) => {
      if (profiles.length === 0) return;
      if (diasBloqueados.includes(dateStr)) {
        const offNames = profiles.filter((p) => !isBeforeAdmission(p, dateStr) && isOff(p, dateStr)).map(displayName);
        if (offNames.length > 0) {
          list.push(`${formatDisplayDate(dateStr).slice(0, 5)} é dia sem folga, mas ${offNames.join(", ")} está de folga.`);
        }
      }
      const label = `${formatDisplayDate(dateStr).slice(0, 5)} (${WEEKDAYS_SHORT[dateObj.getDay()]})`;
      const n = workingOnDay(dateStr);
      if (rules.minPessoas !== null && n < rules.minPessoas) {
        list.push(`${label} tem ${n} pessoa(s) trabalhando (mínimo: ${rules.minPessoas}).`);
      } else if (rules.minPessoas === null && n === 0) {
        list.push(`${label} está sem ninguém trabalhando.`);
      }
      if (rules.domingoExclusivo && dateObj.getDay() === 0) {
        const offs = profiles.filter((p) => !isBeforeAdmission(p, dateStr) && isOff(p, dateStr)).length;
        if (offs > 1) list.push(`${label} tem ${offs} funcionários de folga no mesmo domingo.`);
      }
    });
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles, days, weeks, draft, dbStatus, rules, diasBloqueados, pedidos]);

  // ---------- Aprovação ----------

  const handleApprove = async () => {
    if (pendingChanges.length === 0) {
      setShowApproveModal(false);
      return;
    }
    setApproving(true);
    setApproveMessage(null);
    try {
      const now = new Date().toISOString();
      // Upsert só com status/updated_at: observações já lançadas na Frequência são mantidas
      const rows = pendingChanges.map((c) => ({
        employee_id: c.profile.id,
        date: c.dateStr,
        status: c.to,
        updated_at: now,
      }));

      const CHUNK = 500;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const { error: upsertError } = await supabase
          .from("frequencia")
          .upsert(rows.slice(i, i + CHUNK), { onConflict: "employee_id,date" });
        if (upsertError) throw upsertError;
      }

      localStorage.removeItem(draftStorageKey(year, month));
      setShowApproveModal(false);
      await fetchData();
      setApproveMessage({
        type: "ok",
        text: `Escala de ${MONTHS[month - 1]} de ${year} aprovada e gravada na Frequência (${rows.length} dias atualizados).`,
      });
    } catch (err: any) {
      console.error("Erro ao aprovar escala:", err);
      setApproveMessage({
        type: "error",
        text: "Erro ao gravar a escala na Frequência. Nada foi descartado: o rascunho continua salvo, tente de novo.",
      });
      setShowApproveModal(false);
    } finally {
      setApproving(false);
    }
  };

  // ---------- Navegação ----------

  const handleMonthNavigation = (direction: "prev" | "next") => {
    if (direction === "prev") {
      if (month === 1) {
        setMonth(12);
        setYear((y) => y - 1);
      } else setMonth((m) => m - 1);
    } else {
      if (month === 12) {
        setMonth(1);
        setYear((y) => y + 1);
      } else setMonth((m) => m + 1);
    }
  };

  const toggleDiaEvitar = (weekday: number) => {
    setDiasEvitar((prev) => (prev.includes(weekday) ? prev.filter((d) => d !== weekday) : [...prev, weekday]));
  };

  const todayStr = getLocalDateString(today);
  const formatTime = (iso: string) =>
    new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

  // ---------- Render ----------

  return (
    <>
      <Helmet>
        <title>Gerador de Escala</title>
      </Helmet>

      <div className="frequencia-container escala-container">
        <div className="frequencia-header">
          <div className="frequencia-title-group">
            <h1>Gerador de Escala</h1>
            <p>
              Monte as folgas do mês dos funcionários sem folga fixa e, ao aprovar, a escala é gravada automaticamente na
              Frequência.
            </p>
          </div>

          <div className="escala-header-actions">
            <span className={`escala-draft-badge ${pendingChanges.length > 0 ? "pending" : "synced"}`}>
              {pendingChanges.length > 0 ? (
                <>
                  <Icons.BsPencilSquare /> Ainda não aprovada
                  {visibleChanges.length > 0 && ` · ${visibleChanges.length} mudança(s) em relação à Frequência`}
                </>
              ) : (
                <>
                  <Icons.BsCheckCircleFill /> Igual à Frequência
                </>
              )}
            </span>
            <button
              className="escala-btn escala-btn-primary"
              disabled={loading || profiles.length === 0}
              onClick={() => setShowApproveModal(true)}
            >
              <Icons.BsCheck2Circle />
              Aprovar escala
            </button>
          </div>
        </div>

        {approveMessage && (
          <div className={`escala-alert ${approveMessage.type === "ok" ? "ok" : "error"}`}>
            {approveMessage.type === "ok" ? <Icons.BsCheckCircleFill /> : <Icons.BsExclamationTriangleFill />}
            <span>{approveMessage.text}</span>
            {approveMessage.type === "ok" && (
              <Link to="/frequencia" className="escala-alert-link">
                Ver na Frequência
              </Link>
            )}
            <button className="escala-alert-close" onClick={() => setApproveMessage(null)} title="Fechar">
              <Icons.BsX />
            </button>
          </div>
        )}

        {/* Mês */}
        <div className="frequencia-controls">
          <div className="control-group">
            <button className="nav-btn" onClick={() => handleMonthNavigation("prev")} title="Mês anterior">
              <Icons.BsChevronLeft />
            </button>
            <select className="frequencia-select" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
              {MONTHS.map((label, i) => (
                <option key={label} value={i + 1}>
                  {label}
                </option>
              ))}
            </select>
            <select className="frequencia-select" value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {yearsList.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
            <button className="nav-btn" onClick={() => handleMonthNavigation("next")} title="Próximo mês">
              <Icons.BsChevronRight />
            </button>
          </div>

          {draftSavedAt && (
            <div className="escala-draft-info">
              <Icons.BsCloudCheck />
              <span>Rascunho salvo neste navegador em {formatTime(draftSavedAt)}</span>
              <button className="escala-link-btn" onClick={discardDraft}>
                Descartar rascunho
              </button>
            </div>
          )}
        </div>

        {/* Geração automática e pincel */}
        {/* Passo 1: funcionários da escala */}
        {!loading && !error && (
          <div className="escala-panel escala-employees-panel">
            <div className="escala-employees-header">
              <h3>
                <Icons.BsPeople /> Funcionários da escala
                <span className="escala-employees-count">
                  {selectedIds.length} de {allProfiles.length} selecionado(s)
                </span>
              </h3>
              {allProfiles.length > 0 && (
                <div className="escala-employees-actions">
                  <button className="escala-link-btn" onClick={() => updateSelection(allProfiles.map((p) => p.id))}>
                    Marcar todos
                  </button>
                  <button className="escala-link-btn" onClick={() => updateSelection([])}>
                    Desmarcar todos
                  </button>
                </div>
              )}
            </div>
            <p className="escala-panel-hint">
              {realProfiles.length === 0
                ? "Nenhum funcionário disponível. Aparecem aqui só os funcionários ativos, com controle de frequência e sem folga fixa marcada no cadastro."
                : "Escolha quem entra na escala deste mês. Só os selecionados aparecem na grade, entram na geração automática e são gravados na Frequência ao aprovar."}
            </p>
            <div className="escala-employee-chips">
              {allProfiles.map((p) => {
                const checked = selectedIds.includes(p.id);
                const temp = isTemp(p);
                return (
                  <label
                    key={p.id}
                    className={`escala-employee-chip ${checked ? "active" : ""} ${temp ? "temp" : ""}`}
                    title={temp ? `${p.name} (temporário, não é gravado na Frequência)` : p.name}
                  >
                    <input type="checkbox" checked={checked} onChange={() => toggleEmployee(p.id)} />
                    {displayName(p)}
                    {temp && <span className="escala-temp-badge">temp.</span>}
                    {temp && (
                      <button
                        type="button"
                        className="escala-chip-remove"
                        title="Remover temporário"
                        onClick={(e) => {
                          e.preventDefault();
                          removePlaceholder(p.id);
                        }}
                      >
                        <Icons.BsX />
                      </button>
                    )}
                  </label>
                );
              })}
            </div>
            <form
              className="escala-placeholder-form"
              onSubmit={(e) => {
                e.preventDefault();
                addPlaceholder();
              }}
            >
              <input
                type="text"
                className="escala-placeholder-input"
                placeholder={`Temporário ${placeholders.length + 1}`}
                value={newPlaceholderName}
                maxLength={40}
                onChange={(e) => setNewPlaceholderName(e.target.value)}
              />
              <button type="submit" className="escala-btn">
                <Icons.BsPersonPlus /> Adicionar temporário
              </button>
              <span className="escala-panel-hint">
                Temporários servem só para simular a escala: entram na grade e nos totais, mas nunca são gravados na
                Frequência.
              </span>
            </form>
          </div>
        )}

        <div className="escala-panels">
          <div className="escala-panel">
            <h3>
              <Icons.BsMagic /> Gerar automaticamente
            </h3>
            <div className="escala-gen-layout">
              {/* Quantidades */}
              <div className="escala-gen-group">
                <span className="escala-gen-group-title">Quantidades</span>
                <div className="escala-num-fields">
                  <label className="escala-num-field">
                    <input
                      type="number"
                      min={0}
                      max={7}
                      className="escala-number-input"
                      value={folgasPorSemana}
                      onChange={(e) => setFolgasPorSemana(e.target.value)}
                    />
                    <span>
                      <strong>Folgas por semana</strong>
                      <small>por funcionário</small>
                    </span>
                  </label>
                  <label className="escala-num-field">
                    <input
                      type="number"
                      min={0}
                      max={5}
                      className="escala-number-input"
                      placeholder="—"
                      value={maxDomingos}
                      onChange={(e) => setMaxDomingos(e.target.value)}
                    />
                    <span>
                      <strong>Máx. de domingos de folga</strong>
                      <small>por funcionário no mês · vazio = sem limite</small>
                    </span>
                  </label>
                  <label className="escala-num-field">
                    <input
                      type="number"
                      min={0}
                      className="escala-number-input"
                      placeholder="—"
                      value={minPessoas}
                      onChange={(e) => setMinPessoas(e.target.value)}
                    />
                    <span>
                      <strong>Mínimo de pessoas na loja</strong>
                      <small>por dia · vazio = sem mínimo</small>
                    </span>
                  </label>
                </div>
              </div>

              {/* Domingos */}
              <div className="escala-gen-group">
                <span className="escala-gen-group-title">Regras</span>
                <label className="escala-toggle-row">
                  <input type="checkbox" checked={garantirDomingo} onChange={(e) => setGarantirDomingo(e.target.checked)} />
                  Garantir ao menos 1 domingo de folga no mês
                </label>
                <label className="escala-toggle-row">
                  <input type="checkbox" checked={domingoExclusivo} onChange={(e) => setDomingoExclusivo(e.target.checked)} />
                  Impedir que 2 funcionários folguem no mesmo domingo
                </label>
                <label className="escala-toggle-row">
                  <input
                    type="checkbox"
                    checked={segundaAposDomingo}
                    onChange={(e) => setSegundaAposDomingo(e.target.checked)}
                  />
                  Quem folgar no domingo folga também na segunda seguinte
                </label>
                <label className="escala-toggle-row">
                  <input type="checkbox" checked={semTresSeguidos} onChange={(e) => setSemTresSeguidos(e.target.checked)} />
                  Impedir 3 dias seguidos de folga
                </label>
              </div>

              {/* Dias a evitar */}
              <div className="escala-gen-group">
                <span className="escala-gen-group-title">Evitar folga em</span>
                <div className="escala-weekday-chips">
                  {[1, 2, 3, 4, 5, 6, 0].map((wd) => (
                    <button
                      key={wd}
                      className={`escala-chip ${diasEvitar.includes(wd) ? "active" : ""}`}
                      onClick={() => toggleDiaEvitar(wd)}
                    >
                      {WEEKDAYS_SHORT[wd]}
                    </button>
                  ))}
                </div>
                <small className="escala-gen-hint">Usado só se houver outro dia possível na semana.</small>
              </div>
            </div>

            <div className="escala-gen-actions">
              <button className="escala-btn escala-btn-primary" onClick={handleAutoGenerate} disabled={loading}>
                <Icons.BsMagic /> Gerar escala
              </button>
              <button className="escala-btn" onClick={handleClearAll} disabled={loading}>
                <Icons.BsEraser /> Limpar folgas
              </button>
            </div>
          </div>

        </div>

        {/* Restrições e pedidos do mês */}
        {!loading && !error && profiles.length > 0 && (
          <div className="escala-panel escala-requests-panel">
            <h3>
              <Icons.BsCalendarCheck /> Restrições e pedidos do mês
            </h3>
            <div className="escala-gen-layout">
              <div className="escala-gen-group">
                <span className="escala-gen-group-title">Dias sem folga</span>
                <small className="escala-gen-hint">
                  Clique nos dias em que ninguém pode folgar (ex.: datas de muito movimento).
                </small>
                <div className="escala-day-picker">
                  {days.map(({ dateObj, dateStr }) => (
                    <button
                      key={dateStr}
                      type="button"
                      className={`escala-day-chip ${diasBloqueados.includes(dateStr) ? "blocked" : ""} ${dateObj.getDay() === 0 ? "sunday" : ""}`}
                      onClick={() => toggleDiaBloqueado(dateStr)}
                      title={formatDisplayDate(dateStr)}
                    >
                      <strong>{dateObj.getDate()}</strong>
                      <small>{WEEKDAYS_SHORT[dateObj.getDay()].replace(".", "")}</small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="escala-gen-group">
                <span className="escala-gen-group-title">Pedidos de folga</span>
                <div className="escala-request-select-row">
                  <select
                    className="frequencia-select"
                    value={pedidoEmployeeId}
                    onChange={(e) => setPedidoEmployeeId(e.target.value)}
                  >
                    <option value="">Escolha o funcionário…</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {displayName(p)}
                      </option>
                    ))}
                  </select>
                  <small className="escala-gen-hint">
                    {pedidoEmployeeId
                      ? "Clique nos dias que a pessoa gostaria de folgar."
                      : "Depois clique nos dias que a pessoa gostaria de folgar."}
                  </small>
                </div>
                {pedidoEmployeeId && profiles.some((p) => p.id === pedidoEmployeeId) && (
                  <div className="escala-day-picker">
                    {days.map(({ dateObj, dateStr }) => {
                      const active = (pedidos[pedidoEmployeeId] || []).includes(dateStr);
                      return (
                        <button
                          key={dateStr}
                          type="button"
                          className={`escala-day-chip ${active ? "requested" : ""} ${dateObj.getDay() === 0 ? "sunday" : ""}`}
                          onClick={() => togglePedido(pedidoEmployeeId, dateStr)}
                          title={formatDisplayDate(dateStr)}
                        >
                          <strong>{dateObj.getDate()}</strong>
                          <small>{WEEKDAYS_SHORT[dateObj.getDay()].replace(".", "")}</small>
                        </button>
                      );
                    })}
                  </div>
                )}
                {Object.keys(pedidos).some((id) => profiles.some((p) => p.id === id)) && (
                  <ul className="escala-request-list">
                    {profiles
                      .filter((p) => (pedidos[p.id] || []).length > 0)
                      .map((p) => (
                        <li key={p.id}>
                          <button type="button" className="escala-link-btn" onClick={() => setPedidoEmployeeId(p.id)}>
                            {displayName(p)}
                          </button>
                          : {(pedidos[p.id] || []).map((d) => formatDisplayDate(d).slice(0, 2)).join(", ")}
                          <button
                            type="button"
                            className="escala-chip-remove"
                            title="Remover pedidos"
                            onClick={() => removePedidos(p.id)}
                          >
                            <Icons.BsX />
                          </button>
                        </li>
                      ))}
                  </ul>
                )}
                <small className="escala-gen-hint">
                  Ao gerar, os pedidos são atendidos primeiro, desde que respeitem as regras e as folgas da semana.
                </small>
              </div>
            </div>
          </div>
        )}

        {/* Avisos de regras não cumpridas */}
        {!loading && !error && profiles.length > 0 && warnings.length > 0 && (
          <div className="escala-warnings-box">
            <strong>
              <Icons.BsExclamationTriangleFill /> {warnings.length} regra(s) não cumprida(s) nesta escala
            </strong>
            <ul>
              {warnings.slice(0, 10).map((w) => (
                <li key={w}>{w}</li>
              ))}
              {warnings.length > 10 && <li>e mais {warnings.length - 10} aviso(s).</li>}
            </ul>
          </div>
        )}

        {/* Grade */}
        {loading ? (
          <div className="frequencia-table-wrapper escala-state">
            <div className="loading-state">
              <Icons.BsArrowClockwise className="spin" style={{ fontSize: "3rem", marginBottom: "12px" }} />
              <p>Carregando escala...</p>
            </div>
          </div>
        ) : error ? (
          <div className="frequencia-table-wrapper escala-state">
            <div className="error-state">
              <Icons.BsExclamationTriangle style={{ fontSize: "3rem", color: "#ef4444", marginBottom: "12px" }} />
              <p>{error}</p>
              <button onClick={fetchData} className="escala-btn escala-btn-primary" style={{ marginTop: "16px" }}>
                Tentar novamente
              </button>
            </div>
          </div>
        ) : profiles.length === 0 ? (
          <div className="frequencia-table-wrapper escala-state">
            <div className="empty-state">
              <Icons.BsPeople style={{ fontSize: "3rem", marginBottom: "12px" }} />
              <p>Nenhum funcionário selecionado.</p>
              <p style={{ fontSize: "1.3rem", marginTop: "4px" }}>
                Marque acima quem entra na escala deste mês.
              </p>
            </div>
          </div>
        ) : (
          <div className="frequencia-table-wrapper">
            <table className="frequencia-table transposed escala-table">
              <thead>
                <tr>
                  <th className="sticky-name">Funcionário</th>
                  {days.map(({ dateObj, dateStr }) => {
                    const classes = ["date-col"];
                    if (dateObj.getDay() === 0) classes.push("sunday-col");
                    if (isWeekStart(dateObj)) classes.push("week-start");
                    if (dateStr === todayStr) classes.push("today-col");
                    if (holidays[dateStr]) classes.push("holiday-col");
                    const blocked = diasBloqueados.includes(dateStr);
                    if (blocked) classes.push("blocked-day");
                    const thTitle = [holidays[dateStr], blocked ? "Dia sem folga" : ""].filter(Boolean).join(" · ");
                    return (
                      <th key={dateStr} className={classes.join(" ")} title={thTitle || undefined}>
                        <div>
                          {dateObj.getDate()}
                          {blocked && <Icons.BsSlashCircle className="escala-blocked-icon" />}
                        </div>
                        <div className="date-col-weekday">{WEEKDAYS_SHORT[dateObj.getDay()].replace(".", "")}</div>
                      </th>
                    );
                  })}
                  <th className="escala-summary-col" title="Dias trabalhados no mês">Trab.</th>
                  <th className="escala-summary-col" title="Folgas no mês">Folgas</th>
                  <th className="escala-summary-col" title="Domingos de folga no mês">Dom.</th>
                </tr>
              </thead>
              <tbody>
                {profiles.map((p) => {
                  const firstName = displayName(p);
                  const s = employeeSummary(p);
                  const temp = isTemp(p);
                  return (
                    <tr key={p.id} className={temp ? "escala-temp-row" : ""}>
                      <td className="sticky-name" title={temp ? `${p.name} (temporário, não é gravado)` : p.name}>
                        {firstName}
                        {temp && <span className="escala-temp-badge">temp.</span>}
                      </td>
                      {days.map(({ dateObj, dateStr }) => {
                        const tdClasses: string[] = [];
                        if (dateObj.getDay() === 0) tdClasses.push("sunday-col");
                        if (isWeekStart(dateObj)) tdClasses.push("week-start");
                        if (dateStr === todayStr) tdClasses.push("today-col");
                        if (holidays[dateStr]) tdClasses.push("holiday-col");

                        if (isBeforeAdmission(p, dateStr)) {
                          return (
                            <td key={dateStr} className={`${tdClasses.join(" ")} escala-cell-disabled`} title="Antes da admissão">
                              -
                            </td>
                          );
                        }

                        const locked = isLocked(p, dateStr);
                        const st = cellStatus(p, dateStr) || ST_TRABALHADO;
                        const info = STATUS_INFO[st] || STATUS_INFO["Outro"];
                        const key = `${p.id}_${dateStr}`;
                        const changed = !locked && (dbStatus[key] ?? frequenciaDisplay(p, dateObj, dateStr)) !== st;
                        const requested = (pedidos[p.id] || []).includes(dateStr);

                        return (
                          <td
                            key={dateStr}
                            className={`${tdClasses.join(" ")} escala-cell ${info.className} ${locked ? "locked" : ""} ${changed ? "changed" : ""} ${requested ? "requested" : ""}`}
                            title={`${firstName} · ${formatDisplayDate(dateStr)} · ${info.label}${locked ? " (já lançado na Frequência)" : ""}${changed ? " · alterado no rascunho" : ""}${requested ? " · pediu folga" : ""}`}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleCellMouseDown(p, dateObj, dateStr);
                            }}
                            onMouseEnter={() => handleCellMouseEnter(p, dateObj, dateStr)}
                          >
                            {st === ST_TRABALHADO ? "" : info.short}
                            {locked && <Icons.BsLockFill className="escala-lock-icon" />}
                            {requested && <span className="escala-request-dot" />}
                          </td>
                        );
                      })}
                      <td className="escala-summary-col">{s.worked}</td>
                      <td className="escala-summary-col">{s.off}</td>
                      <td className={`escala-summary-col ${s.sundaysOff === 0 ? "warn" : ""}`}>{s.sundaysOff}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td className="sticky-name escala-coverage-label" title="Quantas pessoas trabalham em cada dia">
                    Trabalhando
                  </td>
                  {days.map(({ dateObj, dateStr }) => {
                    const n = workingOnDay(dateStr);
                    return (
                      <td key={dateStr} className={`escala-coverage ${dateObj.getDay() === 0 ? "sunday-col" : ""} ${isWeekStart(dateObj) ? "week-start" : ""} ${n === 0 ? "warn" : ""}`}>
                        {n}
                      </td>
                    );
                  })}
                  <td className="escala-summary-col" colSpan={3}></td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {/* Ajuste manual (abaixo da tabela) */}
        {!loading && !error && profiles.length > 0 && (
          <div className="escala-panel escala-manual-panel">
            <h3>
              <Icons.BsBrush /> Ajuste manual
            </h3>
            <p className="escala-panel-hint">
              Escolha o status e clique nas células (ou clique e arraste). Clicar de novo volta para Trabalhado.
            </p>
            <div className="escala-brushes">
              {BRUSHES.map((b) => (
                <button
                  key={b.value}
                  className={`escala-brush ${STATUS_INFO[b.value].className} ${brush === b.value ? "active" : ""}`}
                  onClick={() => setBrush(b.value)}
                  title={b.hint || b.label}
                >
                  <strong>{STATUS_INFO[b.value].short}</strong> {b.label}
                </button>
              ))}
            </div>
            <p className="escala-panel-hint">
              <Icons.BsLockFill /> Dias já lançados na Frequência com Atestado, Férias, Falta e similares ficam travados
              e não são alterados pela escala{lockedCount > 0 ? ` (${lockedCount} neste mês)` : ""}.
            </p>
          </div>
        )}

        {/* Legenda */}
        {!loading && profiles.length > 0 && (
          <div className="escala-legend">
            {[ST_TRABALHADO, ST_FOLGA, ST_DOMINGO, ST_COMPENSATORIA, "Férias", "Atestado"].map((st) => (
              <span key={st} className={`escala-legend-item ${STATUS_INFO[st].className}`}>
                <strong>{STATUS_INFO[st].short}</strong> {STATUS_INFO[st].label}
              </span>
            ))}
            <span className="escala-legend-item changed-sample">Borda laranja = alterado no rascunho</span>
            <span className="escala-legend-item">
              <span className="escala-legend-dot" /> Ponto azul = pediu folga
            </span>
          </div>
        )}
      </div>

      {/* Modal de aprovação */}
      {showApproveModal && (
        <div className="escala-modal-overlay" onClick={() => !approving && setShowApproveModal(false)}>
          <div className="escala-modal" onClick={(e) => e.stopPropagation()}>
            <h2>
              Aprovar escala de {MONTHS[month - 1]} de {year}
            </h2>

            {pendingChanges.length === 0 ? (
              <p>A escala já está igual à Frequência. Não há nada para gravar.</p>
            ) : (
              <>
                <p>
                  Serão gravados <strong>{pendingChanges.length}</strong> dias na Frequência
                  {visibleChanges.length > 0 && (
                    <>
                      , dos quais <strong>{visibleChanges.length}</strong> mudam o que aparece hoje na tela de Frequência
                    </>
                  )}
                  . Os demais apenas registram explicitamente o que hoje é calculado pela folga fixa.
                </p>
                {placeholders.some((ph) => selectedIds.includes(ph.id)) && (
                  <p className="escala-modal-note">
                    <Icons.BsPersonDash /> Os funcionários temporários não serão gravados na Frequência.
                  </p>
                )}
                {lockedCount > 0 && (
                  <p className="escala-modal-note">
                    <Icons.BsLockFill /> {lockedCount} dia(s) com Atestado, Férias, Falta e similares serão mantidos como estão.
                  </p>
                )}

                {warnings.length > 0 && (
                  <div className="escala-modal-warnings">
                    <strong>
                      <Icons.BsExclamationTriangleFill /> Atenção
                    </strong>
                    <ul>
                      {warnings.slice(0, 8).map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                      {warnings.length > 8 && <li>e mais {warnings.length - 8} aviso(s).</li>}
                    </ul>
                  </div>
                )}

                {visibleChanges.length > 0 && (
                  <div className="escala-modal-changes">
                    <strong>Mudanças em relação à Frequência</strong>
                    <ul>
                      {visibleChanges.slice(0, 30).map((c) => (
                        <li key={`${c.profile.id}_${c.dateStr}`}>
                          {c.profile.name.split(" ")[0]} · {formatDisplayDate(c.dateStr)} ({WEEKDAYS_SHORT[c.dateObj.getDay()]}):{" "}
                          {(STATUS_INFO[c.from] || STATUS_INFO["Outro"]).label} → <strong>{STATUS_INFO[c.to].label}</strong>
                        </li>
                      ))}
                      {visibleChanges.length > 30 && <li>e mais {visibleChanges.length - 30} mudança(s).</li>}
                    </ul>
                  </div>
                )}
              </>
            )}

            <div className="escala-modal-actions">
              <button className="escala-btn" onClick={() => setShowApproveModal(false)} disabled={approving}>
                Cancelar
              </button>
              {pendingChanges.length > 0 && (
                <button className="escala-btn escala-btn-primary" onClick={handleApprove} disabled={approving}>
                  {approving ? (
                    <>
                      <Icons.BsArrowClockwise className="spin" /> Gravando...
                    </>
                  ) : (
                    <>
                      <Icons.BsCheck2Circle /> Aprovar e gravar na Frequência
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default GeradorEscala;
