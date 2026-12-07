/*
 * Otimizador do Gerador de Escala.
 *
 * Cada regra vira uma penalidade. As regras obrigatórias têm peso alto e os pedidos de
 * folga têm peso baixo (são atendidos quando der). A busca é um "simulated annealing":
 * parte de uma escala inicial e faz milhares de pequenas trocas (mover uma folga dentro
 * da semana, ligar/desligar uma folga, mover domingo+segunda juntos), aceitando as que
 * diminuem a penalidade e, no começo, algumas que pioram um pouco para não ficar preso.
 * searchSchedule repete isso até achar uma escala que cumpra todas as obrigatórias ou
 * acabar o tempo; findBlockingRules descobre quais regras impedem quando não dá.
 */

// E = editável pela escala; W = travado trabalhando; N = travado sem trabalhar
// (Férias, Atestado, Falta...); X = inativo (antes da admissão)
export type CellKind = "E" | "W" | "N" | "X";

export type RuleId =
  | "bloqueados"
  | "minPessoas"
  | "folgasSemana"
  | "garantirDomingo"
  | "maxDomingos"
  | "domingoExclusivo"
  | "segundaAposDomingo"
  | "semTresSeguidos"
  | "pedidos"
  | "evitarDias";

export type RuleWeights = Record<RuleId, number>; // 0 = regra desligada

export interface OptimizerInput {
  kinds: CellKind[][]; // [funcionário][dia]
  weekdays: number[]; // dia da semana (0 = domingo) de cada dia
  weeks: number[][]; // índices dos dias de cada semana (segunda a domingo)
  // [funcionário][semana] folgas esperadas na semana. Nas semanas incompletas da ponta
  // do mês o esperado é uma faixa (a outra parte da semana fica no mês vizinho).
  expectedPerWeek: WeekRange[][];
  blocked: boolean[]; // [dia] ninguém pode folgar
  avoidWeekday: boolean[]; // [0..6] evitar folga nesse dia da semana
  requests: boolean[][]; // [funcionário][dia] pediu folga
  minPessoas: number | null;
  maxDomingos: number | null;
  weights: RuleWeights;
  iterations?: number;
  restarts?: number;
  random?: () => number;
}

export interface OptimizerResult {
  off: boolean[][]; // [funcionário][dia] folga de escala (só células "E")
  penalty: number;
}

/*
 * Diferença entre as folgas da semana e o esperado. Dias travados sem trabalho
 * (Férias, Atestado...) contam como folga, mas só as folgas dadas pela escala contam
 * como "a mais": uma semana inteira de férias não é erro da escala.
 */
export interface WeekRange {
  min: number;
  max: number;
}

export function weekDeviation(lockedOff: number, scheduledOff: number, expected: WeekRange): number {
  const total = lockedOff + scheduledOff;
  if (total < expected.min) return expected.min - total;
  if (total > expected.max) return Math.min(scheduledOff, total - expected.max);
  return 0;
}

const BALANCE_WEIGHT = 0.001; // desempate: distribuir a cobertura entre os dias

export const RULE_IDS: RuleId[] = [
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

export interface Breakdown {
  counts: Record<RuleId, number>; // quantas vezes cada regra foi quebrada
  balance: number; // desvio da cobertura entre os dias (só desempate)
}

// Conta as quebras de cada regra numa escala
export function computeBreakdown(input: OptimizerInput, off: boolean[][]): Breakdown {
  const { kinds, weekdays, weeks, expectedPerWeek, blocked, avoidWeekday, requests, minPessoas, maxDomingos } = input;
  const P = kinds.length;
  const D = weekdays.length;
  const c = {} as Record<RuleId, number>;
  RULE_IDS.forEach((r) => (c[r] = 0));

  // Por dia
  const working: number[] = new Array(D).fill(0);
  for (let d = 0; d < D; d++) {
    let offs = 0;
    for (let p = 0; p < P; p++) {
      const k = kinds[p][d];
      if (k === "W" || (k === "E" && !off[p][d])) working[d]++;
      if (k === "E" && off[p][d]) offs++;
    }
    if (minPessoas !== null && working[d] < minPessoas) c.minPessoas += minPessoas - working[d];
    if (blocked[d]) c.bloqueados += offs;
    if (weekdays[d] === 0 && offs > 1) c.domingoExclusivo += offs - 1;
  }

  // Por funcionário
  for (let p = 0; p < P; p++) {
    let sundays = 0;
    let hasEditableSunday = false;
    let run = 0;
    for (let d = 0; d < D; d++) {
      const k = kinds[p][d];
      const isOff = k === "E" && off[p][d];
      if (weekdays[d] === 0 && k === "E") hasEditableSunday = true;
      if (isOff && avoidWeekday[weekdays[d]]) c.evitarDias++;
      if (requests[p][d] && k === "E" && !isOff) c.pedidos++;
      if (isOff && weekdays[d] === 0) {
        sundays++;
        if (d + 1 < D) {
          const kn = kinds[p][d + 1];
          if (kn === "W" || (kn === "E" && !off[p][d + 1])) c.segundaAposDomingo++;
        }
      }
      run = isOff ? run + 1 : 0;
      if (run >= 3) c.semTresSeguidos++;
    }
    if (hasEditableSunday && sundays === 0) c.garantirDomingo++;
    if (maxDomingos !== null && sundays > maxDomingos) c.maxDomingos += sundays - maxDomingos;

    for (let wi = 0; wi < weeks.length; wi++) {
      let locked = 0;
      let scheduled = 0;
      for (const d of weeks[wi]) {
        const k = kinds[p][d];
        if (k === "N") locked++;
        else if (k === "E" && off[p][d]) scheduled++;
      }
      c.folgasSemana += weekDeviation(locked, scheduled, expectedPerWeek[p][wi]);
    }
  }

  const avg = working.reduce((a, b) => a + b, 0) / Math.max(1, D);
  let balance = 0;
  for (let d = 0; d < D; d++) balance += (working[d] - avg) * (working[d] - avg);
  return { counts: c, balance };
}

export function computePenalty(input: OptimizerInput, off: boolean[][]): number {
  const { counts, balance } = computeBreakdown(input, off);
  let pen = BALANCE_WEIGHT * balance;
  RULE_IDS.forEach((r) => {
    if (input.weights[r]) pen += input.weights[r] * counts[r];
  });
  return pen;
}

// Escala inicial: em cada semana, sorteia as folgas esperadas entre os dias editáveis,
// começando pelos pedidos e evitando dias bloqueados.
function initialSolution(input: OptimizerInput, rnd: () => number): boolean[][] {
  const { kinds, weeks, expectedPerWeek, blocked, requests, avoidWeekday, weekdays } = input;
  const off = kinds.map((row) => row.map(() => false));
  kinds.forEach((row, p) => {
    weeks.forEach((week, wi) => {
      const lockedOff = week.filter((d) => row[d] === "N").length;
      let needed = Math.max(0, expectedPerWeek[p][wi].min - lockedOff);
      const editable = week.filter((d) => row[d] === "E");
      const allowed = (d: number) => !blocked[d] && !avoidWeekday[weekdays[d]];
      const ordered = [
        ...editable.filter((d) => requests[p][d] && allowed(d)),
        ...shuffle(editable.filter((d) => !requests[p][d] && allowed(d)), rnd),
      ];
      for (const d of ordered) {
        if (needed <= 0) break;
        off[p][d] = true;
        needed--;
      }
    });
  });
  return off;
}

function shuffle<T>(arr: T[], rnd: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function optimizeSchedule(input: OptimizerInput): OptimizerResult {
  const rnd = input.random || Math.random;
  const iterations = input.iterations ?? 25000;
  const restarts = input.restarts ?? 4;
  const { kinds, weeks, weekdays } = input;
  const P = kinds.length;
  const D = weekdays.length;

  // Células editáveis por funcionário e por semana
  const editableByWeek: number[][][] = kinds.map((row) => weeks.map((week) => week.filter((d) => row[d] === "E")));
  const editableCells: [number, number][] = [];
  kinds.forEach((row, p) => row.forEach((k, d) => k === "E" && editableCells.push([p, d])));
  const sundays = weekdays.map((wd, d) => (wd === 0 ? d : -1)).filter((d) => d >= 0);

  let best: OptimizerResult = { off: kinds.map((row) => row.map(() => false)), penalty: Infinity };
  if (P === 0 || D === 0) return { ...best, penalty: 0 };
  if (editableCells.length === 0) {
    return { off: best.off, penalty: computePenalty(input, best.off) };
  }

  const maxWeight = Math.max(1, ...Object.values(input.weights));
  const T0 = Math.max(2, maxWeight / 8);
  const T1 = 0.02;

  for (let r = 0; r < restarts; r++) {
    const off = initialSolution(input, rnd);
    let current = computePenalty(input, off);
    let localBest = current;
    let localBestOff = off.map((row) => [...row]);

    for (let it = 0; it < iterations; it++) {
      const T = T0 * Math.pow(T1 / T0, it / iterations);
      const changes: [number, number][] = [];
      const move = rnd();

      if (move < 0.6) {
        // Move uma folga para outro dia da mesma semana
        const p = Math.floor(rnd() * P);
        const wi = Math.floor(rnd() * weeks.length);
        const cells = editableByWeek[p][wi];
        const offs = cells.filter((d) => off[p][d]);
        const ons = cells.filter((d) => !off[p][d]);
        if (offs.length === 0 || ons.length === 0) continue;
        changes.push([p, offs[Math.floor(rnd() * offs.length)]], [p, ons[Math.floor(rnd() * ons.length)]]);
      } else if (move < 0.9) {
        // Liga/desliga uma folga
        changes.push(editableCells[Math.floor(rnd() * editableCells.length)]);
      } else {
        // Domingo + segunda juntos
        if (sundays.length === 0) continue;
        const p = Math.floor(rnd() * P);
        const s = sundays[Math.floor(rnd() * sundays.length)];
        if (kinds[p][s] !== "E") continue;
        changes.push([p, s]);
        if (s + 1 < D && kinds[p][s + 1] === "E" && off[p][s + 1] === off[p][s]) changes.push([p, s + 1]);
      }

      changes.forEach(([p, d]) => (off[p][d] = !off[p][d]));
      const next = computePenalty(input, off);
      const delta = next - current;
      if (delta <= 0 || rnd() < Math.exp(-delta / T)) {
        current = next;
        if (current < localBest - 1e-9) {
          localBest = current;
          localBestOff = off.map((row) => [...row]);
        }
      } else {
        changes.forEach(([p, d]) => (off[p][d] = !off[p][d])); // desfaz
      }
    }

    if (localBest < best.penalty) best = { off: localBestOff, penalty: localBest };
  }
  return best;
}

/*
 * Busca "com calma": repete o otimizador (cada rodada parte de uma escala diferente)
 * até achar uma escala que cumpra todas as regras obrigatórias e atenda todos os
 * pedidos, ou até acabar o tempo. Devolve a melhor encontrada.
 * Entre as rodadas devolve o controle ao navegador, para a tela não travar.
 */
export interface SearchResult {
  off: boolean[][];
  breakdown: Breakdown;
  hardViolations: number; // soma das quebras das regras obrigatórias
}

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function searchSchedule(
  input: OptimizerInput,
  hardRules: RuleId[],
  budgetMs: number,
  onProgress?: (fraction: number) => void
): Promise<SearchResult> {
  const start = Date.now();
  const hardOf = (b: Breakdown) => hardRules.reduce((acc, r) => acc + b.counts[r], 0);
  let best: SearchResult | null = null;
  let bestPen = Infinity;
  do {
    const r = optimizeSchedule({ ...input, restarts: 1 });
    const breakdown = computeBreakdown(input, r.off);
    if (r.penalty < bestPen) {
      bestPen = r.penalty;
      best = { off: r.off, breakdown, hardViolations: hardOf(breakdown) };
    }
    if (best && best.hardViolations === 0 && best.breakdown.counts.pedidos === 0) break;
    onProgress?.(Math.min(1, (Date.now() - start) / budgetMs));
    await nextTick();
  } while (Date.now() - start < budgetMs);
  return best as SearchResult;
}

/*
 * Quando não dá para cumprir tudo: testa tirar uma regra obrigatória por vez. As regras
 * cuja retirada permite montar a escala são as que estão impedindo.
 */
export async function findBlockingRules(
  input: OptimizerInput,
  hardRules: RuleId[],
  budgetPerRuleMs: number,
  onProgress?: (fraction: number) => void
): Promise<RuleId[]> {
  const blocking: RuleId[] = [];
  for (let i = 0; i < hardRules.length; i++) {
    const rule = hardRules[i];
    const others = hardRules.filter((r) => r !== rule);
    const weights = { ...input.weights, [rule]: 0, pedidos: 0 };
    const r = await searchSchedule({ ...input, weights }, others, budgetPerRuleMs);
    if (r.hardViolations === 0) blocking.push(rule);
    onProgress?.((i + 1) / hardRules.length);
  }
  return blocking;
}
