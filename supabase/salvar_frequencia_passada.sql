-- =====================================================================
-- Salvar no banco a frequência passada que hoje é só "calculada"
-- a partir de profiles.folgas_fixas.
--
-- Rode no Supabase > SQL Editor, UM PASSO POR VEZ, na ordem.
-- Nada aqui sobrescreve registros que já existem em "frequencia":
-- o INSERT usa ON CONFLICT (employee_id, date) DO NOTHING.
--
-- Regras:
--  * Funcionários com controlar_frequencia diferente de false (ativos e inativos).
--  * Período: da data de registro do funcionário (ou do primeiro dia que existe
--    na tabela frequencia, o que for mais recente) até HOJE (horário de Brasília).
--  * Dia da semana que está em folgas_fixas -> 'Folga Fixa Semanal'
--    (aparece como "Folga" na tela). Outros dias -> 'Trabalhado'.
--  * Quem já teve a folga fixa removida do cadastro (ex.: Tayna): o script busca
--    a folga antiga no audit_logs e usa ela nos dias ANTERIORES à data da remoção.
-- =====================================================================


-- ---------------------------------------------------------------------
-- PASSO 0 (só leitura): conferir alterações de folgas_fixas no histórico.
-- Confira se a Tayna aparece aqui com a folga antiga na coluna "antes".
-- ---------------------------------------------------------------------
SELECT p.name,
       (a.data_hora AT TIME ZONE 'America/Sao_Paulo') AS quando,
       a.dados_antigos->>'folgas_fixas' AS antes,
       a.dados_novos->>'folgas_fixas'   AS depois
FROM public.audit_logs a
JOIN public.profiles p ON p.id = (a.dados_novos->>'id')::uuid
WHERE a.tabela_afetada = 'profiles'
  AND a.acao = 'UPDATE'
  AND COALESCE(a.dados_antigos->>'folgas_fixas', '') <> COALESCE(a.dados_novos->>'folgas_fixas', '')
ORDER BY a.data_hora DESC;
-- Dias: 0=Dom, 1=Seg, 2=Ter, 3=Qua, 4=Qui, 5=Sex, 6=Sáb


-- ---------------------------------------------------------------------
-- PASSO 1: backup da tabela frequencia como está hoje.
-- (RLS ligado sem políticas = a tabela de backup não fica exposta na API.)
-- ---------------------------------------------------------------------
CREATE TABLE public.frequencia_backup_20261204 AS
SELECT * FROM public.frequencia;

ALTER TABLE public.frequencia_backup_20261204 ENABLE ROW LEVEL SECURITY;


-- ---------------------------------------------------------------------
-- PASSO 2 (só leitura): prévia do que será gravado, por funcionário.
-- Confira as quantidades e as datas antes de seguir.
-- ---------------------------------------------------------------------
WITH params AS (
  SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS hoje,
         (SELECT MIN(date) FROM public.frequencia)       AS inicio_sistema
),
remocoes AS (
  SELECT DISTINCT ON (emp_id) emp_id, folga_antiga, removido_em
  FROM (
    SELECT (a.dados_novos->>'id')::uuid                           AS emp_id,
           a.dados_antigos->>'folgas_fixas'                       AS folga_antiga,
           (a.data_hora AT TIME ZONE 'America/Sao_Paulo')::date   AS removido_em,
           a.data_hora
    FROM public.audit_logs a
    WHERE a.tabela_afetada = 'profiles'
      AND a.acao = 'UPDATE'
      AND COALESCE(a.dados_antigos->>'folgas_fixas', '') <> ''
      AND COALESCE(a.dados_novos->>'folgas_fixas', '') = ''
  ) x
  ORDER BY emp_id, data_hora DESC
),
funcionarios AS (
  SELECT p.id, p.name,
         COALESCE(p.folgas_fixas, '') AS folgas_atuais,
         CASE WHEN COALESCE(p.folgas_fixas, '') = '' THEN r.folga_antiga END AS folga_antiga,
         CASE WHEN COALESCE(p.folgas_fixas, '') = '' THEN r.removido_em  END AS removido_em,
         GREATEST(COALESCE(p.data_registro, pr.inicio_sistema), pr.inicio_sistema) AS inicio
  FROM public.profiles p
  CROSS JOIN params pr
  LEFT JOIN remocoes r ON r.emp_id = p.id
  WHERE p.controlar_frequencia IS DISTINCT FROM false
),
calc AS (
  SELECT f.id AS employee_id, f.name, d::date AS date,
         CASE WHEN EXTRACT(DOW FROM d)::int::text = ANY (string_to_array(
                     CASE WHEN f.removido_em IS NOT NULL AND d::date < f.removido_em
                          THEN f.folga_antiga ELSE f.folgas_atuais END, ','))
              THEN 'Folga Fixa Semanal' ELSE 'Trabalhado' END AS status
  FROM funcionarios f
  CROSS JOIN params pr
  CROSS JOIN LATERAL generate_series(f.inicio, pr.hoje, interval '1 day') d
)
SELECT c.name, c.status, COUNT(*) AS dias_novos, MIN(c.date) AS de, MAX(c.date) AS ate
FROM calc c
WHERE NOT EXISTS (SELECT 1 FROM public.frequencia fr
                  WHERE fr.employee_id = c.employee_id AND fr.date = c.date)
GROUP BY c.name, c.status
ORDER BY c.name, c.status;


-- ---------------------------------------------------------------------
-- PASSO 3: gravar. Só insere dias que ainda não existem na tabela.
-- ---------------------------------------------------------------------
WITH params AS (
  SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS hoje,
         (SELECT MIN(date) FROM public.frequencia)       AS inicio_sistema
),
remocoes AS (
  SELECT DISTINCT ON (emp_id) emp_id, folga_antiga, removido_em
  FROM (
    SELECT (a.dados_novos->>'id')::uuid                           AS emp_id,
           a.dados_antigos->>'folgas_fixas'                       AS folga_antiga,
           (a.data_hora AT TIME ZONE 'America/Sao_Paulo')::date   AS removido_em,
           a.data_hora
    FROM public.audit_logs a
    WHERE a.tabela_afetada = 'profiles'
      AND a.acao = 'UPDATE'
      AND COALESCE(a.dados_antigos->>'folgas_fixas', '') <> ''
      AND COALESCE(a.dados_novos->>'folgas_fixas', '') = ''
  ) x
  ORDER BY emp_id, data_hora DESC
),
funcionarios AS (
  SELECT p.id, p.name,
         COALESCE(p.folgas_fixas, '') AS folgas_atuais,
         CASE WHEN COALESCE(p.folgas_fixas, '') = '' THEN r.folga_antiga END AS folga_antiga,
         CASE WHEN COALESCE(p.folgas_fixas, '') = '' THEN r.removido_em  END AS removido_em,
         GREATEST(COALESCE(p.data_registro, pr.inicio_sistema), pr.inicio_sistema) AS inicio
  FROM public.profiles p
  CROSS JOIN params pr
  LEFT JOIN remocoes r ON r.emp_id = p.id
  WHERE p.controlar_frequencia IS DISTINCT FROM false
),
calc AS (
  SELECT f.id AS employee_id, d::date AS date,
         CASE WHEN EXTRACT(DOW FROM d)::int::text = ANY (string_to_array(
                     CASE WHEN f.removido_em IS NOT NULL AND d::date < f.removido_em
                          THEN f.folga_antiga ELSE f.folgas_atuais END, ','))
              THEN 'Folga Fixa Semanal' ELSE 'Trabalhado' END AS status
  FROM funcionarios f
  CROSS JOIN params pr
  CROSS JOIN LATERAL generate_series(f.inicio, pr.hoje, interval '1 day') d
)
INSERT INTO public.frequencia (employee_id, date, status)
SELECT employee_id, date, status FROM calc
ON CONFLICT (employee_id, date) DO NOTHING;


-- ---------------------------------------------------------------------
-- DESFAZER (só se precisar): apaga apenas as linhas criadas pelo PASSO 3,
-- ou seja, as que não estavam no backup e ainda têm status/obs. intactos.
-- ---------------------------------------------------------------------
-- DELETE FROM public.frequencia f
-- WHERE NOT EXISTS (SELECT 1 FROM public.frequencia_backup_20261204 b WHERE b.id = f.id)
--   AND f.observacao IS NULL
--   AND f.status IN ('Trabalhado', 'Folga Fixa Semanal')
--   AND f.updated_at >= '2026-12-04';   -- ajuste para o dia em que rodou o PASSO 3
