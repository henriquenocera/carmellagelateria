import React, { useEffect, useMemo, useRef, useState } from "react";
import { Helmet } from "react-helmet";
import * as Icons from "react-icons/bs";
import { Link } from "react-router-dom";
import "../css/Frequencia.css";
import "../css/GeradorEscala.css";
import supabase from "../services/supabase-client";
import { useAuth } from "../AuthProvider";
import {
  CellKind,
  findBlockingRules,
  OptimizerInput,
  RuleId,
  RuleWeights,
  searchSchedule,
  weekDeviation,
  WeekRange,
} from "../utils/escalaOtimizador.ts";

/*
 * Gerador de Escala
 * Monta a escala (dias trabalhados e folgas) de um mês para todos os funcionários
 * que têm controle de frequência. Nada é guardado como rascunho: a escala montada
 * na tela é gravada dia a dia na tabela `frequencia` ao confirmar, com os mesmos
 * valores de status usados na página Frequência.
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

// Nome das regras na tela. Todas são obrigatórias, menos "Pedidos de folga" (atendidos quando der)
const RULE_LABELS: Record<RuleId, string> = {
  bloqueados: "Dias sem folga",
  minPessoas: "Mínimo de pessoas na loja",
  folgasSemana: "Folgas por semana",
  garantirDomingo: "Garantir 1 domingo de folga",
  maxDomingos: "Máx. de domingos de folga",
  domingoExclusivo: "Só 1 funcionário por domingo",
  segundaAposDomingo: "Segunda após domingo de folga",
  semTresSeguidos: "Sem 3 dias seguidos de folga",
  pedidos: "Pedidos de folga",
  evitarDias: "Evitar folga em certos dias",
};
// Ordem em que os avisos aparecem
const RULE_ORDER: RuleId[] = [
  "bloqueados",
  "minPessoas",
  "folgasSemana",
  "garantirDomingo",
  "maxDomingos",
  "domingoExclusivo",
  "segundaAposDomingo",
  "semTresSeguidos",
  "evitarDias",
  "pedidos",
];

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

// Versões anteriores da página guardavam rascunho no navegador com este prefixo.
// Hoje não guardamos rascunho; ao abrir a página, apagamos o que tiver sobrado.
const OLD_DRAFT_PREFIX = "gerador-escala-rascunho-";

// Funcionários temporários existem só na tela: nunca são gravados na Frequência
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
  // Restrições e pedidos do mês (só na tela)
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
  // Há alterações na tela ainda não gravadas na Frequência
  const [dirty, setDirty] = useState(false);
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
  const [generating, setGenerating] = useState(false);
  const [generationStep, setGenerationStep] = useState<{ label: string; progress: number } | null>(null);
  // Quando não dá para montar a escala com todas as regras
  const [generationError, setGenerationError] = useState<{
    blocking: RuleId[];
    counts: Partial<Record<RuleId, number>>;
    apply: () => void; // aplica a melhor tentativa na grade ("Gerar mesmo assim")
  } | null>(null);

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

  // Regras ligadas no momento (as desligadas ficam com peso 0)
  const activeRules = useMemo<Record<RuleId, boolean>>(
    () => ({
      bloqueados: diasBloqueados.length > 0,
      minPessoas: rules.minPessoas !== null,
      folgasSemana: true,
      garantirDomingo: rules.garantirDomingo,
      maxDomingos: rules.maxDomingos !== null,
      domingoExclusivo: rules.domingoExclusivo,
      segundaAposDomingo: rules.segundaAposDomingo,
      semTresSeguidos: rules.semTresSeguidos,
      pedidos: Object.values(pedidos).some((l) => l.length > 0),
      evitarDias: diasEvitar.length > 0,
    }),
    [rules, diasBloqueados, pedidos, diasEvitar]
  );

  // Regras obrigatórias ligadas (todas menos os pedidos)
  const hardRules = useMemo(() => RULE_ORDER.filter((id) => id !== "pedidos" && activeRules[id]), [activeRules]);

  // Pesos usados pelo otimizador: obrigatórias pesam muito mais que os pedidos
  const ruleWeights = useMemo<RuleWeights>(() => {
    const w = {} as RuleWeights;
    RULE_ORDER.forEach((id) => {
      if (!activeRules[id]) w[id] = 0;
      else w[id] = id === "pedidos" ? 1 : 100;
    });
    return w;
  }, [activeRules]);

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

  // Folgas esperadas para um funcionário numa semana. Semana inteira: exatamente as
  // "folgas por semana". Semana incompleta (ponta do mês ou admissão no meio): uma faixa
  // proporcional aos dias, arredondada para baixo e para cima, porque o resto da semana
  // fica no mês vizinho.
  const expectedOffInWeek = (p: Profile, week: Day[]): WeekRange => {
    const activeDays = week.filter((d) => !isBeforeAdmission(p, d.dateStr)).length;
    if (activeDays >= 7) return { min: rules.folgasPorSemana, max: rules.folgasPorSemana };
    const x = (rules.folgasPorSemana * activeDays) / 7;
    return { min: Math.floor(x), max: Math.ceil(x) };
  };

  useEffect(() => {
    if (user) fetchData(false);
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

  // keepSession: mantém seleção, temporários, dias sem folga e pedidos (usado após gravar)
  async function fetchData(keepSession: boolean) {
    try {
      setLoading(true);
      setError(null);
      setApproveMessage(null);
      setGenerationError(null);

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

      // A grade começa pelo que a Frequência mostra hoje
      const phs = keepSession ? placeholders : [];
      const combined = [...list, ...phs];
      const base = buildFromFrequencia(combined, db);

      setRealProfiles(list);
      if (keepSession) {
        setSelectedIds((prev) => prev.filter((id) => combined.some((p) => p.id === id)));
      } else {
        setPlaceholders([]);
        setSelectedIds(combined.map((p) => p.id)); // por padrão, todos selecionados
        setDiasBloqueados([]);
        setPedidos({});
      }
      setDbStatus(db);
      setHolidays(hMap);
      setDraft(base);
      setDirty(false);
    } catch (err: any) {
      console.error("Erro ao carregar dados da escala:", err);
      setError("Erro ao carregar funcionários e frequência do mês.");
    } finally {
      setLoading(false);
    }
  }

  // ---------- Edição da escala (só na tela, até gravar) ----------

  // Limpa rascunhos guardados por versões anteriores da página
  useEffect(() => {
    try {
      Object.keys(localStorage)
        .filter((k) => k.startsWith(OLD_DRAFT_PREFIX))
        .forEach((k) => localStorage.removeItem(k));
    } catch (e) {
      // sem acesso ao localStorage: nada a limpar
    }
  }, []);

  // Avisa antes de sair da página com alterações não gravadas
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const updateDraft = (next: StatusMap) => {
    setDraft(next);
    setDirty(true);
  };

  // ---------- Seleção de funcionários ----------

  const updateSelection = (next: string[]) => {
    setSelectedIds(next);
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
  };

  // ---------- Dias sem folga e pedidos de folga ----------

  const toggleDiaBloqueado = (dateStr: string) => {
    const next = diasBloqueados.includes(dateStr)
      ? diasBloqueados.filter((d) => d !== dateStr)
      : [...diasBloqueados, dateStr].sort();
    setDiasBloqueados(next);
  };

  const savePedidos = (next: { [employeeId: string]: string[] }) => {
    setPedidos(next);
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
   * Geração automática (utils/escalaOtimizador.ts).
   * Todas as regras ligadas são obrigatórias, menos os pedidos de folga, que são
   * atendidos quando der. O gerador tenta por alguns segundos achar uma escala que
   * cumpra todas as obrigatórias. Se não achar, não altera a grade: mostra quais regras
   * estão impedindo (testando tirar uma por vez).
   * Dias travados (Atestado, Férias...) e antes da admissão não são alterados; dias
   * travados sem trabalho contam como folga da semana.
   */
  const handleAutoGenerate = async () => {
    if (profiles.length === 0 || generating) return;
    setGenerating(true);
    setGenerationError(null);
    setGenerationStep({ label: "Montando a escala...", progress: 0 });
    try {
      const kinds: CellKind[][] = profiles.map((p) =>
        days.map(({ dateStr }) => {
          if (isBeforeAdmission(p, dateStr)) return "X";
          if (!isLocked(p, dateStr)) return "E";
          const st = dbStatus[`${p.id}_${dateStr}`];
          return WORKED_STATUSES.includes(st) ? "W" : "N";
        })
      );
      const dayIdx: { [dateStr: string]: number } = {};
      days.forEach((d, i) => (dayIdx[d.dateStr] = i));

      const input: OptimizerInput = {
        kinds,
        weekdays: days.map((d) => d.dateObj.getDay()),
        weeks: weeks.map((week) => week.map((d) => dayIdx[d.dateStr])),
        expectedPerWeek: profiles.map((p) => weeks.map((week) => expectedOffInWeek(p, week))),
        blocked: days.map((d) => diasBloqueados.includes(d.dateStr)),
        avoidWeekday: [0, 1, 2, 3, 4, 5, 6].map((wd) => diasEvitar.includes(wd)),
        requests: profiles.map((p) => days.map((d) => (pedidos[p.id] || []).includes(d.dateStr))),
        minPessoas: rules.minPessoas,
        maxDomingos: rules.maxDomingos,
        weights: ruleWeights,
      };

      const result = await searchSchedule(input, hardRules, 6000, (f) =>
        setGenerationStep({ label: "Montando a escala...", progress: f })
      );

      // Coloca na grade a escala encontrada
      const applyResult = () => {
        const next: StatusMap = resetEditable(() => ST_TRABALHADO);
        profiles.forEach((p, pi) => {
          days.forEach((d, di) => {
            if (kinds[pi][di] !== "E") return;
            next[`${p.id}_${d.dateStr}`] = result.off[pi][di] ? normalizeForDay(ST_FOLGA, d.dateObj) : ST_TRABALHADO;
          });
        });
        updateDraft(next);
      };

      if (result.hardViolations > 0) {
        // Não achou escala que cumpra tudo: descobre quais regras estão impedindo
        setGenerationStep({ label: "Não fechou. Verificando qual regra está impedindo...", progress: 0 });
        const blocking = await findBlockingRules(input, hardRules, 1500, (f) =>
          setGenerationStep({ label: "Não fechou. Verificando qual regra está impedindo...", progress: f })
        );
        const counts: Partial<Record<RuleId, number>> = {};
        hardRules.forEach((r) => {
          if (result.breakdown.counts[r] > 0) counts[r] = result.breakdown.counts[r];
        });
        setGenerationError({
          blocking,
          counts,
          apply: () => {
            applyResult();
            setGenerationError(null);
          },
        });
        return;
      }

      applyResult();
    } finally {
      setGenerating(false);
      setGenerationStep(null);
    }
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

  // Alterações que serão gravadas na Frequência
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

  // Regras que a escala atual (gerada ou ajustada à mão) não cumpre,
  // listadas na ordem de prioridade das regras
  const warnings = useMemo(() => {
    const items: { rule: RuleId; text: string }[] = [];
    const add = (rule: RuleId, text: string) => items.push({ rule, text });
    const short = (dateStr: string) => formatDisplayDate(dateStr).slice(0, 5);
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
        add("garantirDomingo", `${name} está sem domingo de folga no mês.`);
      }
      if (rules.maxDomingos !== null && s.sundaysOff > rules.maxDomingos) {
        add("maxDomingos", `${name} tem ${s.sundaysOff} domingos de folga (limite: ${rules.maxDomingos}).`);
      }

      // Sequências de folga, segunda após domingo e dias a evitar
      let run = 0;
      days.forEach((d, i) => {
        const off = !isBeforeAdmission(p, d.dateStr) && isOff(p, d.dateStr);
        run = off ? run + 1 : 0;
        const nextIsOff = i + 1 < days.length && !isBeforeAdmission(p, days[i + 1].dateStr) && isOff(p, days[i + 1].dateStr);
        if (rules.semTresSeguidos && off && run >= 3 && !nextIsOff) {
          add("semTresSeguidos", `${name} tem ${run} dias seguidos de folga a partir de ${short(days[i - run + 1].dateStr)}.`);
        }
        if (rules.segundaAposDomingo && off && d.dateObj.getDay() === 0 && i + 1 < days.length) {
          const mon = days[i + 1];
          const st = cellStatus(p, mon.dateStr);
          if (!isBeforeAdmission(p, mon.dateStr) && st && WORKED_STATUSES.includes(st)) {
            add("segundaAposDomingo", `${name} folga no domingo ${short(d.dateStr)} mas trabalha na segunda ${short(mon.dateStr)}.`);
          }
        }
        if (off && diasEvitar.includes(d.dateObj.getDay())) {
          add("evitarDias", `${name} folga em ${short(d.dateStr)} (${WEEKDAYS_SHORT[d.dateObj.getDay()]}), dia marcado para evitar.`);
        }
      });

      weeks.forEach((week) => {
        const expected = expectedOffInWeek(p, week);
        let lockedOff = 0;
        let scheduledOff = 0;
        week.forEach((d) => {
          if (isBeforeAdmission(p, d.dateStr)) return;
          const st = cellStatus(p, d.dateStr);
          if (!st || WORKED_STATUSES.includes(st)) return;
          if (isLocked(p, d.dateStr)) lockedOff++;
          else scheduledOff++;
        });
        const offs = lockedOff + scheduledOff;
        if (weekDeviation(lockedOff, scheduledOff, expected) > 0) {
          add(
            "folgasSemana",
            `${name} tem ${offs} folga(s) na semana de ${short(week[0].dateStr)} a ${short(week[week.length - 1].dateStr)} (esperado: ${
              expected.min === expected.max ? expected.min : `${expected.min} a ${expected.max}`
            }).`
          );
        }
      });

      // Pedidos de folga não atendidos
      (pedidos[p.id] || []).forEach((dateStr) => {
        if (isBeforeAdmission(p, dateStr) || isOff(p, dateStr)) return;
        const d = days.find((x) => x.dateStr === dateStr);
        if (!d) return;
        add("pedidos", `Pedido de ${name} para ${short(dateStr)} (${WEEKDAYS_SHORT[d.dateObj.getDay()]}) não foi atendido.`);
      });
    });

    days.forEach(({ dateObj, dateStr }) => {
      if (profiles.length === 0) return;
      const label = `${short(dateStr)} (${WEEKDAYS_SHORT[dateObj.getDay()]})`;
      if (diasBloqueados.includes(dateStr)) {
        const offNames = profiles.filter((p) => !isBeforeAdmission(p, dateStr) && isOff(p, dateStr)).map(displayName);
        if (offNames.length > 0) add("bloqueados", `${label} é dia sem folga, mas ${offNames.join(", ")} está de folga.`);
      }
      const n = workingOnDay(dateStr);
      if (rules.minPessoas !== null && n < rules.minPessoas) {
        add("minPessoas", `${label} tem ${n} pessoa(s) trabalhando (mínimo: ${rules.minPessoas}).`);
      } else if (rules.minPessoas === null && n === 0) {
        add("minPessoas", `${label} está sem ninguém trabalhando.`);
      }
      if (rules.domingoExclusivo && dateObj.getDay() === 0) {
        const offs = profiles.filter((p) => !isBeforeAdmission(p, dateStr) && isOff(p, dateStr)).length;
        if (offs > 1) add("domingoExclusivo", `${label} tem ${offs} funcionários de folga no mesmo domingo.`);
      }
    });

    return items
      .map((item, i) => ({ ...item, i }))
      .sort((a, b) => RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule) || a.i - b.i)
      .map((item) => item.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles, days, weeks, draft, dbStatus, rules, diasBloqueados, pedidos, diasEvitar]);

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

      setShowApproveModal(false);
      await fetchData(true);
      setApproveMessage({
        type: "ok",
        text: `Escala de ${MONTHS[month - 1]} de ${year} gravada na Frequência (${rows.length} dias atualizados).`,
      });
    } catch (err: any) {
      console.error("Erro ao aprovar escala:", err);
      setApproveMessage({
        type: "error",
        text: "Erro ao gravar a escala na Frequência. A escala continua na tela; tente de novo.",
      });
      setShowApproveModal(false);
    } finally {
      setApproving(false);
    }
  };

  // ---------- Navegação ----------

  // Trocar de mês descarta o que não foi gravado: confirma antes
  const confirmLeaveMonth = () =>
    !dirty || window.confirm("Há alterações na escala que ainda não foram gravadas na Frequência. Trocar de mês e descartar?");

  const handleMonthNavigation = (direction: "prev" | "next") => {
    if (!confirmLeaveMonth()) return;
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
              Monte as folgas do mês dos funcionários sem folga fixa e grave a escala direto na Frequência.
            </p>
          </div>

          <div className="escala-header-actions">
            <span className={`escala-draft-badge ${pendingChanges.length > 0 ? "pending" : "synced"}`}>
              {pendingChanges.length > 0 ? (
                <>
                  <Icons.BsPencilSquare /> Não gravada na Frequência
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
              Gravar na Frequência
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
            <select className="frequencia-select" value={month} onChange={(e) => confirmLeaveMonth() && setMonth(Number(e.target.value))}>
              {MONTHS.map((label, i) => (
                <option key={label} value={i + 1}>
                  {label}
                </option>
              ))}
            </select>
            <select className="frequencia-select" value={year} onChange={(e) => confirmLeaveMonth() && setYear(Number(e.target.value))}>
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

          {dirty && (
            <div className="escala-draft-info">
              <Icons.BsExclamationCircle />
              <span>Alterações ainda não gravadas na Frequência. Elas se perdem se você trocar de mês ou sair da página.</span>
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
                : "Escolha quem entra na escala deste mês. Só os selecionados aparecem na grade, entram na geração automática e são gravados na Frequência."}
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
              </div>

            </div>

            <div className="escala-gen-actions">
              <button
                className="escala-btn escala-btn-primary"
                onClick={handleAutoGenerate}
                disabled={loading || generating || profiles.length === 0}
              >
                {generating ? (
                  <>
                    <Icons.BsArrowClockwise className="spin" /> Gerando...
                  </>
                ) : (
                  <>
                    <Icons.BsMagic /> Gerar escala
                  </>
                )}
              </button>
              <button className="escala-btn" onClick={handleClearAll} disabled={loading || generating}>
                <Icons.BsEraser /> Limpar folgas
              </button>
              {generationStep && (
                <div className="escala-progress">
                  <span>{generationStep.label}</span>
                  <div className="escala-progress-bar">
                    <div style={{ width: `${Math.round(generationStep.progress * 100)}%` }} />
                  </div>
                </div>
              )}
            </div>
            <small className="escala-gen-hint">
              Todas as regras ligadas são obrigatórias. Os pedidos de folga são atendidos sempre que der. Se não existir
              escala que cumpra todas as regras, a grade não é alterada e o gerador mostra qual regra está impedindo.
            </small>
            {generationError && (
              <div className="escala-generation-error">
                <strong>
                  <Icons.BsXOctagonFill /> Não encontrei uma escala que cumpra todas as regras.
                </strong>
                {generationError.blocking.length > 0 ? (
                  <p>
                    {generationError.blocking.length === 1 ? "A regra que está impedindo é " : "Estas regras estão impedindo (sem qualquer uma delas, a escala fecha): "}
                    <b>{generationError.blocking.map((r) => RULE_LABELS[r]).join(", ")}</b>. Afrouxe ou desligue{" "}
                    {generationError.blocking.length === 1 ? "essa regra" : "uma delas"} e gere de novo.
                  </p>
                ) : (
                  <p>
                    Nenhuma regra sozinha resolve: é a combinação delas. Será preciso afrouxar mais de uma regra (por
                    exemplo, menos folgas por semana ou um mínimo de pessoas menor).
                  </p>
                )}
                {Object.keys(generationError.counts).length > 0 && (
                  <p className="escala-generation-error-detail">
                    Na melhor tentativa ficaram faltando:{" "}
                    {(Object.keys(generationError.counts) as RuleId[])
                      .map((r) => `${RULE_LABELS[r]} (${generationError.counts[r]}x)`)
                      .join(", ")}
                    .
                  </p>
                )}
                <div className="escala-generation-error-actions">
                  <button type="button" className="escala-btn" onClick={generationError.apply}>
                    <Icons.BsExclamationTriangle /> Gerar mesmo assim
                  </button>
                  <small>
                    Coloca na grade a tentativa que menos quebrou as regras. As regras quebradas e os dias afetados
                    aparecem na caixa de avisos acima da tabela.
                  </small>
                </div>
              </div>
            )}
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
              <button onClick={() => fetchData(false)} className="escala-btn escala-btn-primary" style={{ marginTop: "16px" }}>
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
                        const requested = (pedidos[p.id] || []).includes(dateStr);

                        return (
                          <td
                            key={dateStr}
                            className={`${tdClasses.join(" ")} escala-cell ${info.className} ${locked ? "locked" : ""} ${requested ? "requested" : ""}`}
                            title={`${firstName} · ${formatDisplayDate(dateStr)} · ${info.label}${locked ? " (já lançado na Frequência)" : ""}${requested ? " · pediu folga" : ""}`}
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
              Gravar escala de {MONTHS[month - 1]} de {year} na Frequência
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
                      <Icons.BsCheck2Circle /> Confirmar e gravar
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
