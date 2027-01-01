-- Execute no SQL Editor do Supabase antes de anotar horários na página Frequência.
-- NULL indica que o horário ainda não foi anotado. Não altera nenhum registro existente.
ALTER TABLE public.frequencia
  ADD COLUMN IF NOT EXISTS hora_entrada time,
  ADD COLUMN IF NOT EXISTS hora_saida_intervalo time,
  ADD COLUMN IF NOT EXISTS hora_retorno_intervalo time,
  ADD COLUMN IF NOT EXISTS hora_saida time;

-- Faz a API enxergar as colunas novas na hora.
NOTIFY pgrst, 'reload schema';
