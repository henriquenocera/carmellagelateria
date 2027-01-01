-- =====================================================================
-- Cadastro de Pessoas: campos que faltavam + ID que nunca se repete
-- Rode tudo de uma vez no Supabase > SQL Editor, ANTES de usar a página nova.
-- Pode rodar de novo sem erro. Não apaga nem altera nenhum cadastro existente,
-- só preenche "nome_completo" quando o nome atual já tem sobrenome.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. Campos novos
--    name               = Nome Abreviado (continua sendo o nome usado no
--                         sistema: Frequência, Escala, Vales...)
--    unidade_registrada = Loja
-- ---------------------------------------------------------------------
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS nome_completo text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS cnpj_registrado text;

UPDATE public.profiles
SET nome_completo = btrim(name)
WHERE nome_completo IS NULL
  AND btrim(name) LIKE '% %'
  AND btrim(name) NOT ILIKE 'loja %';

-- ---------------------------------------------------------------------
-- 2. Registro permanente dos IDs já usados.
--    Sem ligação (FK) com profiles de propósito: excluir a pessoa não
--    libera o ID. RLS ligado sem políticas = ninguém mexe pela API.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ids_pessoas_usados (
  short_id text PRIMARY KEY,
  profile_id uuid,
  usado_em timestamp with time zone NOT NULL DEFAULT now()
);
ALTER TABLE public.ids_pessoas_usados ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ids_pessoas_usados FROM PUBLIC, anon, authenticated;

-- IDs de quem está cadastrado hoje
INSERT INTO public.ids_pessoas_usados (short_id, profile_id)
SELECT btrim(short_id), id
FROM public.profiles
WHERE btrim(COALESCE(short_id, '')) <> ''
ORDER BY (ativo IS NOT FALSE) DESC
ON CONFLICT (short_id) DO NOTHING;

-- IDs antigos que aparecem nos logs (pessoas excluídas ou IDs trocados)
INSERT INTO public.ids_pessoas_usados (short_id, profile_id, usado_em)
SELECT btrim(d.dados->>'short_id'), (d.dados->>'id')::uuid, a.data_hora
FROM public.audit_logs a
CROSS JOIN LATERAL (VALUES (a.dados_antigos), (a.dados_novos)) AS d(dados)
WHERE a.tabela_afetada = 'profiles'
  AND btrim(COALESCE(d.dados->>'short_id', '')) <> ''
ORDER BY a.data_hora DESC
ON CONFLICT (short_id) DO NOTHING;

-- ---------------------------------------------------------------------
-- 3. Trava no banco: 4 dígitos e nunca usado por outra pessoa.
--    Só confere quando o ID muda, então cadastros atuais continuam salvando.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validar_id_pessoa() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  dono uuid;
BEGIN
  NEW.short_id := NULLIF(btrim(NEW.short_id), '');

  IF NEW.short_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.short_id IS NOT DISTINCT FROM btrim(OLD.short_id) THEN
    RETURN NEW;
  END IF;

  IF NEW.short_id !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'O ID precisa ter exatamente 4 dígitos.' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.ids_pessoas_usados (short_id, profile_id)
  VALUES (NEW.short_id, NEW.id)
  ON CONFLICT (short_id) DO NOTHING;

  SELECT profile_id INTO dono FROM public.ids_pessoas_usados WHERE short_id = NEW.short_id;
  IF dono IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'O ID % já foi usado por outra pessoa e não pode ser repetido.', NEW.short_id
      USING ERRCODE = 'unique_violation';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.validar_id_pessoa() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_validar_id_pessoa ON public.profiles;
CREATE TRIGGER trg_validar_id_pessoa
  BEFORE INSERT OR UPDATE OF short_id ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.validar_id_pessoa();

-- ---------------------------------------------------------------------
-- 4. Funções que a página usa: sugerir o próximo ID livre e conferir um ID
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.proximo_id_pessoa() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT n::text
  FROM generate_series(1000, 9999) AS n
  WHERE NOT EXISTS (SELECT 1 FROM public.ids_pessoas_usados u WHERE u.short_id = n::text)
  ORDER BY n
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.id_pessoa_livre(p_short_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.ids_pessoas_usados u WHERE u.short_id = btrim(p_short_id));
$$;

REVOKE ALL ON FUNCTION public.proximo_id_pessoa() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.id_pessoa_livre(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.proximo_id_pessoa() TO authenticated;
GRANT EXECUTE ON FUNCTION public.id_pessoa_livre(text) TO authenticated;

COMMIT;

-- Faz a API do Supabase enxergar as colunas novas na hora
NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 5. Conferência: pessoas com ID faltando, fora dos 4 dígitos ou repetido.
--    Se a lista vier vazia, está tudo certo.
-- ---------------------------------------------------------------------
SELECT p.name AS nome, p.short_id AS id_atual, p.ativo,
       CASE
         WHEN btrim(COALESCE(p.short_id, '')) = '' THEN 'sem ID'
         WHEN btrim(p.short_id) !~ '^[0-9]{4}$' THEN 'não tem 4 dígitos'
         ELSE 'ID repetido'
       END AS problema
FROM public.profiles p
WHERE btrim(COALESCE(p.short_id, '')) !~ '^[0-9]{4}$'
   OR EXISTS (SELECT 1 FROM public.profiles o
              WHERE o.id <> p.id AND btrim(o.short_id) = btrim(p.short_id))
ORDER BY p.ativo DESC NULLS LAST, p.name;
