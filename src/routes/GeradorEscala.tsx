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

const draftStorageKey = (year: number, month: number) =>
  `gerador-escala-rascunho-${year}-${String(month).padStart(2, "0")}`;

interface StoredDraft {
  draft: StatusMap;
  savedAt: string;
}

function GeradorEscala() {
  const { user } = useAuth();
  const today = new Date();
  // Por padrão abre no mês seguinte, que é o mês que normalmente está sendo planejado
  const [month, setMonth] = useState<number>(today.getMonth() === 11 ? 1 : today.getMonth() + 2);
  const [year, setYear] = useState<number>(today.getMonth() === 11 ? today.getFullYear() + 1 : today.getFullYear());

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [dbStatus, setDbStatus] = useState<StatusMap>({});
  const [holidays, setHolidays] = useState<{ [date: string]: string }>({});
  const [draft, setDraft] = useState<StatusMap>({});
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Parâmetros da geração automática
  const [folgasPorSemana, setFolgasPorSemana] = useState<number>(1);
  const [garantirDomingo, setGarantirDomingo] = useState<boolean>(true);
  const [diasEvitar, setDiasEvitar] = useState<number[]>([]);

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

      // Mesmo filtro da página Frequência
      const list: Profile[] = (profilesRes.data || []).filter(
        (p: any) => p.controlar_frequencia !== false && p.ativo !== false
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
      const base = buildFromFrequencia(list, db);
      let savedAt: string | null = null;
      try {
        const raw = localStorage.getItem(draftStorageKey(year, month));
        if (raw) {
          const stored: StoredDraft = JSON.parse(raw);
          list.forEach((p) => {
            days.forEach(({ dateStr }) => {
              const key = `${p.id}_${dateStr}`;
              const value = stored.draft?.[key];
              if (value && ESCALA_STATUSES.includes(value) && !isLocked(p, dateStr, db)) {
                base[key] = value;
              }
            });
          });
          savedAt = stored.savedAt || null;
        }
      } catch (e) {
        console.warn("Rascunho de escala inválido, ignorando.", e);
      }

      setProfiles(list);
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

  const updateDraft = (next: StatusMap) => {
    setDraft(next);
    const savedAt = new Date().toISOString();
    try {
      localStorage.setItem(draftStorageKey(year, month), JSON.stringify({ draft: next, savedAt } as StoredDraft));
      setDraftSavedAt(savedAt);
    } catch (e) {
      console.warn("Não foi possível salvar o rascunho no navegador.", e);
    }
  };

  const discardDraft = () => {
    localStorage.removeItem(draftStorageKey(year, month));
    setDraftSavedAt(null);
    setDraft(buildFromFrequencia(profiles, dbStatus));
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

  const handleUseFixedOffDays = () => {
    updateDraft(
      resetEditable((p, dateObj) => {
        const fixed = p.folgas_fixas ? p.folgas_fixas.split(",") : [];
        return fixed.includes(String(dateObj.getDay())) ? ST_FOLGA : ST_TRABALHADO;
      })
    );
  };

  const handleClearAll = () => {
    updateDraft(resetEditable(() => ST_TRABALHADO));
  };

  /*
   * Geração automática:
   * - Divide o mês em semanas de segunda a domingo.
   * - Cada funcionário recebe N folgas por semana (proporcional nas semanas incompletas
   *   do começo e do fim do mês). Dias já travados sem trabalho (Atestado, Férias...)
   *   contam como folga da semana.
   * - Cada folga vai para o dia da semana com menos gente de folga, para equilibrar a
   *   cobertura das lojas, evitando os dias marcados em "Evitar folga em".
   * - Se "garantir domingo" estiver marcado, quem ficou sem domingo de folga no mês
   *   troca uma folga da semana por um domingo.
   */
  const handleAutoGenerate = () => {
    const next: StatusMap = resetEditable(() => ST_TRABALHADO);
    const offCount: { [dateStr: string]: number } = {};
    days.forEach(({ dateStr }) => (offCount[dateStr] = 0));

    // Conta folgas travadas já existentes para equilibrar a cobertura
    profiles.forEach((p) => {
      days.forEach(({ dateStr }) => {
        if (isLocked(p, dateStr) && !isBeforeAdmission(p, dateStr)) {
          const st = dbStatus[`${p.id}_${dateStr}`];
          if (!WORKED_STATUSES.includes(st)) offCount[dateStr]++;
        }
      });
    });

    // Agrupa os dias por semana (segunda a domingo)
    const weeks: { dateObj: Date; dateStr: string }[][] = [];
    days.forEach((d) => {
      if (weeks.length === 0 || d.dateObj.getDay() === 1) weeks.push([]);
      weeks[weeks.length - 1].push(d);
    });

    const shuffled = [...profiles].sort(() => Math.random() - 0.5);

    const pickDay = (candidates: { dateObj: Date; dateStr: string }[]) => {
      let best: { dateObj: Date; dateStr: string } | null = null;
      let bestScore = Infinity;
      candidates.forEach((c) => {
        const score = offCount[c.dateStr] + Math.random() * 0.5; // desempate aleatório
        if (score < bestScore) {
          bestScore = score;
          best = c;
        }
      });
      return best as { dateObj: Date; dateStr: string } | null;
    };

    weeks.forEach((week) => {
      shuffled.forEach((p) => {
        const editable = week.filter((d) => !isLocked(p, d.dateStr));
        if (editable.length === 0) return;

        const lockedOff = week.filter(
          (d) =>
            !isBeforeAdmission(p, d.dateStr) &&
            isLocked(p, d.dateStr) &&
            !WORKED_STATUSES.includes(dbStatus[`${p.id}_${d.dateStr}`])
        ).length;

        const activeDays = week.filter((d) => !isBeforeAdmission(p, d.dateStr)).length;
        let needed = Math.round((folgasPorSemana * activeDays) / 7) - lockedOff;
        needed = Math.min(needed, editable.length);

        for (let i = 0; i < needed; i++) {
          const free = editable.filter((d) => next[`${p.id}_${d.dateStr}`] === ST_TRABALHADO);
          const preferred = free.filter((d) => !diasEvitar.includes(d.dateObj.getDay()));
          const chosen = pickDay(preferred.length > 0 ? preferred : free);
          if (!chosen) break;
          next[`${p.id}_${chosen.dateStr}`] = normalizeForDay(ST_FOLGA, chosen.dateObj);
          offCount[chosen.dateStr]++;
        }
      });
    });

    if (garantirDomingo) {
      shuffled.forEach((p) => {
        const sundays = days.filter((d) => d.dateObj.getDay() === 0 && !isBeforeAdmission(p, d.dateStr));
        const hasSundayOff = sundays.some((d) => {
          const st = next[`${p.id}_${d.dateStr}`] ?? dbStatus[`${p.id}_${d.dateStr}`];
          return st && !WORKED_STATUSES.includes(st);
        });
        if (hasSundayOff) return;

        const candidates = sundays.filter(
          (d) => !isLocked(p, d.dateStr) && next[`${p.id}_${d.dateStr}`] === ST_TRABALHADO
        );
        const sunday = pickDay(candidates);
        if (!sunday) return;

        next[`${p.id}_${sunday.dateStr}`] = ST_DOMINGO;
        offCount[sunday.dateStr]++;

        // Remove uma folga da mesma semana (segunda a sábado anteriores ao domingo)
        const week = weeks.find((w) => w.some((d) => d.dateStr === sunday.dateStr)) || [];
        const weekOffs = week.filter(
          (d) => d.dateStr !== sunday.dateStr && next[`${p.id}_${d.dateStr}`] === ST_FOLGA && !isLocked(p, d.dateStr)
        );
        if (weekOffs.length > 0) {
          // Devolve a folga do dia com mais gente de folga
          const remove = weekOffs.sort((a, b) => offCount[b.dateStr] - offCount[a.dateStr])[0];
          next[`${p.id}_${remove.dateStr}`] = ST_TRABALHADO;
          offCount[remove.dateStr]--;
        }
      });
    }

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

  const warnings = useMemo(() => {
    const list: string[] = [];
    profiles.forEach((p) => {
      const s = employeeSummary(p);
      const firstName = p.name.split(" ")[0] || p.name;
      const activeDays = days.filter((d) => !isBeforeAdmission(p, d.dateStr)).length;
      if (activeDays === 0) return;
      if (s.sundaysOff === 0 && days.some((d) => d.dateObj.getDay() === 0 && !isBeforeAdmission(p, d.dateStr))) {
        list.push(`${firstName} está sem domingo de folga no mês.`);
      }
      if (s.off === 0) list.push(`${firstName} está sem nenhuma folga no mês.`);
    });
    days.forEach(({ dateObj, dateStr }) => {
      if (profiles.length > 0 && workingOnDay(dateStr) === 0) {
        list.push(`${formatDisplayDate(dateStr)} (${WEEKDAYS_SHORT[dateObj.getDay()]}) está sem ninguém trabalhando.`);
      }
    });
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles, days, draft, dbStatus]);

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
            <p>Monte as folgas do mês e, ao aprovar, a escala é gravada automaticamente na Frequência.</p>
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
        <div className="escala-panels">
          <div className="escala-panel">
            <h3>
              <Icons.BsMagic /> Gerar automaticamente
            </h3>
            <div className="escala-field-row">
              <label>
                Folgas por semana
                <select
                  className="frequencia-select"
                  value={folgasPorSemana}
                  onChange={(e) => setFolgasPorSemana(Number(e.target.value))}
                >
                  <option value={1}>1</option>
                  <option value={2}>2</option>
                </select>
              </label>
              <label className="escala-checkbox">
                <input type="checkbox" checked={garantirDomingo} onChange={(e) => setGarantirDomingo(e.target.checked)} />
                Garantir ao menos 1 domingo de folga no mês
              </label>
            </div>
            <div className="escala-field-row">
              <span className="escala-field-label">Evitar folga em:</span>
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
            <div className="escala-field-row">
              <button className="escala-btn escala-btn-primary" onClick={handleAutoGenerate} disabled={loading}>
                <Icons.BsMagic /> Gerar escala
              </button>
              <button className="escala-btn" onClick={handleUseFixedOffDays} disabled={loading} title="Preenche com as folgas fixas semanais do cadastro">
                <Icons.BsCalendarWeek /> Usar folgas fixas atuais
              </button>
              <button className="escala-btn" onClick={handleClearAll} disabled={loading}>
                <Icons.BsEraser /> Limpar folgas
              </button>
            </div>
          </div>

          <div className="escala-panel">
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
        </div>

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
              <p>Nenhum funcionário com controle de frequência ativo.</p>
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
                    if (dateStr === todayStr) classes.push("today-col");
                    if (holidays[dateStr]) classes.push("holiday-col");
                    return (
                      <th key={dateStr} className={classes.join(" ")} title={holidays[dateStr] || undefined}>
                        <div>{dateObj.getDate()}</div>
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
                  const firstName = p.name.split(" ")[0] || p.name;
                  const s = employeeSummary(p);
                  return (
                    <tr key={p.id}>
                      <td className="sticky-name" title={p.name}>
                        {firstName}
                      </td>
                      {days.map(({ dateObj, dateStr }) => {
                        const tdClasses: string[] = [];
                        if (dateObj.getDay() === 0) tdClasses.push("sunday-col");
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

                        return (
                          <td
                            key={dateStr}
                            className={`${tdClasses.join(" ")} escala-cell ${info.className} ${locked ? "locked" : ""} ${changed ? "changed" : ""}`}
                            title={`${firstName} · ${formatDisplayDate(dateStr)} · ${info.label}${locked ? " (já lançado na Frequência)" : ""}${changed ? " · alterado no rascunho" : ""}`}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleCellMouseDown(p, dateObj, dateStr);
                            }}
                            onMouseEnter={() => handleCellMouseEnter(p, dateObj, dateStr)}
                          >
                            {st === ST_TRABALHADO ? "" : info.short}
                            {locked && <Icons.BsLockFill className="escala-lock-icon" />}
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
                      <td key={dateStr} className={`escala-coverage ${dateObj.getDay() === 0 ? "sunday-col" : ""} ${n === 0 ? "warn" : ""}`}>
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

        {/* Legenda */}
        {!loading && profiles.length > 0 && (
          <div className="escala-legend">
            {[ST_TRABALHADO, ST_FOLGA, ST_DOMINGO, ST_COMPENSATORIA, "Férias", "Atestado"].map((st) => (
              <span key={st} className={`escala-legend-item ${STATUS_INFO[st].className}`}>
                <strong>{STATUS_INFO[st].short}</strong> {STATUS_INFO[st].label}
              </span>
            ))}
            <span className="escala-legend-item changed-sample">Borda laranja = alterado no rascunho</span>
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
