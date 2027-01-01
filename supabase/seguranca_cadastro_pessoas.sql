-- =====================================================================
-- Segurança do Cadastro de Pessoas: só administradores veem e mudam
-- os dados pessoais, os logs e as senhas.
--
-- ORDEM: 1º publique a versão nova do site, 2º rode este arquivo inteiro no
-- Supabase > SQL Editor. Com o site antigo no ar, Funcionários, Análise de
-- Vales e Cadastro de Pessoas param de carregar depois deste SQL.
--
-- Não apaga nenhum dado. Pode rodar de novo sem erro. Se algo der errado no
-- meio, nada é aplicado (está tudo numa transação só).
-- As regras de acesso antigas ficam guardadas em seguranca_backup_policies.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 0. Trava: precisa existir um administrador ativo, senão ninguém entraria
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id = p.id
    WHERE p.is_admin = true AND p.ativo IS NOT FALSE
  ) THEN
    RAISE EXCEPTION 'Nenhum administrador ativo encontrado. Nada foi alterado.';
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Quem está logado é administrador ativo?
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.eh_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_admin = true AND ativo IS NOT FALSE
  );
$$;
REVOKE ALL ON FUNCTION public.eh_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.eh_admin() TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. Guarda e remove TODAS as regras atuais das duas tabelas
--    (sejam quais forem), para nenhuma regra aberta sobrar
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.seguranca_backup_policies (
  salvo_em timestamp with time zone NOT NULL DEFAULT now(),
  tabela text, regra text, tipo text, papeis text, comando text, usando text, conferindo text
);
ALTER TABLE public.seguranca_backup_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.seguranca_backup_policies FROM PUBLIC, anon, authenticated;

INSERT INTO public.seguranca_backup_policies (tabela, regra, tipo, papeis, comando, usando, conferindo)
SELECT tablename, policyname, permissive, roles::text, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('profiles', 'audit_logs');

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename, policyname FROM pg_policies
           WHERE schemaname = 'public' AND tablename IN ('profiles', 'audit_logs')
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

-- Os gatilhos que criam o perfil e gravam os logs precisam funcionar para
-- qualquer usuário, mesmo sem ele ter acesso direto às tabelas
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS func
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prorettype = 'trigger'::regtype
      AND NOT p.prosecdef
      AND (p.proname IN ('handle_new_user', 'handle_deleted_profile') OR p.prosrc ILIKE '%audit_logs%')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER', r.func);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 3. Cadastro (profiles)
--    Usuário comum lê só as colunas de trabalho que as telas usam.
--    Qualquer outra coluna, inclusive as criadas no futuro, fica fechada.
-- ---------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Logados leem as colunas liberadas" ON public.profiles
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "Só admins cadastram pessoas" ON public.profiles
  FOR INSERT TO authenticated WITH CHECK (public.eh_admin());
CREATE POLICY "Só admins editam pessoas" ON public.profiles
  FOR UPDATE TO authenticated USING (public.eh_admin()) WITH CHECK (public.eh_admin());
CREATE POLICY "Só admins excluem pessoas" ON public.profiles
  FOR DELETE TO authenticated USING (public.eh_admin());

REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.profiles TO authenticated;

DO $$
DECLARE
  liberadas text[] := ARRAY['id', 'short_id', 'name', 'email', 'updated_at', 'is_admin', 'is_lider',
    'controlar_frequencia', 'folgas_fixas', 'ativo', 'data_registro', 'passagens_urbs',
    'passagens_metrocard', 'unidade_registrada', 'cargo'];
  colunas text;
  conflitos text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ') INTO colunas
  FROM pg_attribute
  WHERE attrelid = 'public.profiles'::regclass AND attnum > 0 AND NOT attisdropped
    AND attname = ANY (liberadas);
  EXECUTE format('GRANT SELECT (%s) ON public.profiles TO authenticated', colunas);

  -- Regra de outra tabela que consulte uma coluna fechada pararia de funcionar: avisa e desfaz tudo
  SELECT string_agg(DISTINCT format('%s: "%s" usa %s', pol.polrelid::regclass, pol.polname, a.attname), '; ')
  INTO conflitos
  FROM pg_depend d
  JOIN pg_policy pol ON pol.oid = d.objid
  JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
  WHERE d.classid = 'pg_policy'::regclass
    AND d.refobjid = 'public.profiles'::regclass
    AND d.refobjsubid > 0
    AND a.attname <> ALL (liberadas);
  IF conflitos IS NOT NULL THEN
    RAISE EXCEPTION 'Nada foi alterado. Estas regras usam colunas que seriam fechadas: %', conflitos;
  END IF;
END $$;

-- Cadastro completo, só para administradores (usado na página Cadastro de Pessoas)
CREATE OR REPLACE FUNCTION public.listar_pessoas_admin() RETURNS SETOF public.profiles
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.eh_admin() THEN
    RAISE EXCEPTION 'Somente administradores podem ver o cadastro completo.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT * FROM public.profiles;
END;
$$;
REVOKE ALL ON FUNCTION public.listar_pessoas_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.listar_pessoas_admin() TO authenticated;

-- ---------------------------------------------------------------------
-- 4. Logs: guardam cópias do cadastro, então só administradores leem.
--    Ninguém grava, altera ou apaga pela API; quem grava é o gatilho.
-- ---------------------------------------------------------------------
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.audit_logs TO authenticated;
CREATE POLICY "Só admins leem os logs" ON public.audit_logs
  FOR SELECT TO authenticated USING (public.eh_admin());

-- ---------------------------------------------------------------------
-- 5. Troca de senha: só administradores
-- ---------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT oid::regprocedure AS func FROM pg_proc
           WHERE pronamespace = 'public'::regnamespace AND proname = 'update_user_password'
  LOOP
    EXECUTE format('DROP FUNCTION %s', r.func);
  END LOOP;
END $$;

CREATE FUNCTION public.update_user_password(target_user_id uuid, new_password text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.eh_admin() THEN
    RAISE EXCEPTION 'Somente administradores podem trocar senhas.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE auth.users
  SET encrypted_password = extensions.crypt(new_password, extensions.gen_salt('bf')),
      updated_at = now()
  WHERE id = target_user_id;
END;
$$;
REVOKE ALL ON FUNCTION public.update_user_password(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_user_password(uuid, text) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 6. Conferência (só leitura). Tudo deve aparecer como "ok".
-- ---------------------------------------------------------------------
SELECT 'Colunas do cadastro que usuários comuns ainda leem além das de trabalho' AS item,
       COALESCE(string_agg(attname, ', '), 'ok') AS resultado
FROM pg_attribute
WHERE attrelid = 'public.profiles'::regclass AND attnum > 0 AND NOT attisdropped
  AND has_column_privilege('authenticated', 'public.profiles', attname, 'SELECT')
  AND attname NOT IN ('id', 'short_id', 'name', 'email', 'updated_at', 'is_admin', 'is_lider',
    'controlar_frequencia', 'folgas_fixas', 'ativo', 'data_registro', 'passagens_urbs',
    'passagens_metrocard', 'unidade_registrada', 'cargo')
UNION ALL
SELECT 'Cadastro e logs fechados para quem não fez login',
       CASE WHEN has_any_column_privilege('anon', 'public.profiles', 'SELECT')
              OR has_any_column_privilege('anon', 'public.audit_logs', 'SELECT')
              OR has_function_privilege('anon', 'public.update_user_password(uuid, text)', 'EXECUTE')
            THEN 'ABERTO' ELSE 'ok' END
UNION ALL
SELECT 'Visões (views) que leem o cadastro ou os logs e podem contornar as regras',
       COALESCE(string_agg(DISTINCT c.oid::regclass::text, ', '), 'ok')
FROM pg_depend d
JOIN pg_rewrite rw ON rw.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
JOIN pg_class c ON c.oid = rw.ev_class AND c.relkind IN ('v', 'm')
WHERE d.refobjid IN ('public.profiles'::regclass, 'public.audit_logs'::regclass)
  AND (has_table_privilege('authenticated', c.oid, 'SELECT') OR has_table_privilege('anon', c.oid, 'SELECT'));
