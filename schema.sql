


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "pg_catalog";






COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE EXTENSION IF NOT EXISTS "pg_net" WITH SCHEMA "public";






CREATE EXTENSION IF NOT EXISTS "pgsodium";






CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "pgjwt" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";






CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";






CREATE OR REPLACE FUNCTION "public"."audit_log_trigger"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
    uid UUID;
BEGIN
    -- Tenta pegar o ID do usuário autenticado chamando a requisição do Supabase
    uid := auth.uid();
    
    IF (TG_OP = 'DELETE') THEN
        INSERT INTO public.audit_logs (tabela_afetada, acao, dados_antigos, usuario_id)
        VALUES (TG_TABLE_NAME::TEXT, TG_OP, row_to_json(OLD)::JSONB, uid);
        RETURN OLD;
    ELSIF (TG_OP = 'UPDATE') THEN
        INSERT INTO public.audit_logs (tabela_afetada, acao, dados_antigos, dados_novos, usuario_id)
        VALUES (TG_TABLE_NAME::TEXT, TG_OP, row_to_json(OLD)::JSONB, row_to_json(NEW)::JSONB, uid);
        RETURN NEW;
    ELSIF (TG_OP = 'INSERT') THEN
        INSERT INTO public.audit_logs (tabela_afetada, acao, dados_novos, usuario_id)
        VALUES (TG_TABLE_NAME::TEXT, TG_OP, row_to_json(NEW)::JSONB, uid);
        RETURN NEW;
    END IF;
    RETURN NULL;
END;
$$;


ALTER FUNCTION "public"."audit_log_trigger"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."concluir_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_transfer public.transferencias_cubas%ROWTYPE;
  v_cuba public.producao_realizada%ROWTYPE;
  v_allowed_ids bigint[];
  v_email text;
  v_count integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'É necessário estar autenticado.';
  END IF;

  SELECT * INTO v_transfer FROM public.transferencias_cubas
  WHERE id = p_transferencia_id FOR UPDATE;
  IF NOT FOUND OR v_transfer.status <> 'Pendente' THEN
    RAISE EXCEPTION 'Esta transferência não está pendente.';
  END IF;
  IF v_transfer.destino NOT IN ('Loja Ahu', 'Loja Alto XV') THEN
    RAISE EXCEPTION 'O destino desta transferência não é uma loja válida.';
  END IF;
  IF p_cubas_ids IS NULL OR cardinality(p_cubas_ids) = 0
     OR array_position(p_cubas_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT cuba_id) FROM unnest(p_cubas_ids) AS ids(cuba_id)) <> cardinality(p_cubas_ids) THEN
    RAISE EXCEPTION 'Selecione ao menos uma cuba, sem repetições.';
  END IF;

  IF cardinality(v_transfer.cubas_ids) > 0 THEN
    v_allowed_ids := v_transfer.cubas_ids;
  ELSE
    SELECT coalesce(array_agg(id), '{}'::bigint[]) INTO v_allowed_ids
    FROM public.producao_realizada WHERE transferencia_cubas_id = p_transferencia_id;
  END IF;
  IF NOT p_cubas_ids <@ v_allowed_ids THEN
    RAISE EXCEPTION 'Há cubas que não pertencem a esta transferência.';
  END IF;

  v_email := coalesce(auth.jwt() ->> 'email', 'A definir');
  FOR v_cuba IN SELECT * FROM public.producao_realizada
    WHERE id = ANY(p_cubas_ids) ORDER BY id FOR UPDATE
  LOOP
    IF v_cuba.data_entrada IS NOT NULL OR v_cuba.destino IS NOT NULL OR v_cuba.data_producao IS NULL THEN
      RAISE EXCEPTION 'Uma das cubas já foi transferida ou não está disponível.';
    END IF;
    IF v_transfer.destino = 'Loja Ahu' THEN
      INSERT INTO public.cardsahu (title, status, production_date, entry_date, created_by, last_edited_by, transferencia_cubas_id, producao_realizada_id, history)
      SELECT nome, 'freezer-estoque', v_cuba.data_producao, NULL, v_email, v_email, p_transferencia_id, v_cuba.id,
        jsonb_build_array(jsonb_build_object('user', v_email, 'action', 'Criado no Estoque', 'timestamp', now()))
      FROM public.cadastro_produtos WHERE id = v_cuba.produto_id;
    ELSE
      INSERT INTO public.cardsaltoxv (title, status, production_date, entry_date, created_by, last_edited_by, transferencia_cubas_id, producao_realizada_id, history)
      SELECT nome, 'freezer-estoque', v_cuba.data_producao, NULL, v_email, v_email, p_transferencia_id, v_cuba.id,
        jsonb_build_array(jsonb_build_object('user', v_email, 'action', 'Criado no Estoque', 'timestamp', now()))
      FROM public.cadastro_produtos WHERE id = v_cuba.produto_id;
    END IF;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produto da cuba não encontrado.';
    END IF;

    UPDATE public.producao_realizada SET data_entrada = CURRENT_DATE, destino = v_transfer.destino,
      transferencia_cubas_id = p_transferencia_id WHERE id = v_cuba.id;
    v_count := v_count + 1;
  END LOOP;
  IF v_count <> cardinality(p_cubas_ids) THEN
    RAISE EXCEPTION 'Uma ou mais cubas não foram encontradas.';
  END IF;

  UPDATE public.producao_realizada SET transferencia_cubas_id = NULL
  WHERE transferencia_cubas_id = p_transferencia_id AND id <> ALL(p_cubas_ids);
  UPDATE public.transferencias_cubas SET cubas_ids = p_cubas_ids, status = 'Concluída',
    concluida_em = now(), concluida_por = auth.uid()
  WHERE id = p_transferencia_id;
END;
$$;


ALTER FUNCTION "public"."concluir_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."eh_admin"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_admin = true AND ativo IS NOT FALSE
  );
$$;


ALTER FUNCTION "public"."eh_admin"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_deleted_profile"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  -- Apaga o usuário da tabela de autenticação (auth.users) que tenha o mesmo ID
  DELETE FROM auth.users WHERE id = old.id;
  RETURN old;
END;
$$;


ALTER FUNCTION "public"."handle_deleted_profile"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO public.profiles (id, email, name)
  VALUES (
    new.id,
    new.email,
    COALESCE(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1))
  );
  RETURN new;
END;
$$;


ALTER FUNCTION "public"."handle_new_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."id_pessoa_livre"("p_short_id" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.ids_pessoas_usados u WHERE u.short_id = btrim(p_short_id));
$$;


ALTER FUNCTION "public"."id_pessoa_livre"("p_short_id" "text") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "email" "text" NOT NULL,
    "name" "text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "short_id" "text",
    "is_admin" boolean DEFAULT false,
    "controlar_frequencia" boolean DEFAULT true,
    "folgas_fixas" "text" DEFAULT ''::"text",
    "ativo" boolean DEFAULT true,
    "data_registro" "date",
    "passagens_urbs" integer DEFAULT 0,
    "passagens_metrocard" integer DEFAULT 0,
    "data_demissao" "date",
    "cpf" "text",
    "rg" "text",
    "cargo" "text",
    "telefone" "text",
    "endereco" "text",
    "sexo" "text",
    "data_nascimento" "date",
    "cidade_nascimento" "text",
    "estado_civil" "text",
    "dependentes" integer,
    "ctps" "text",
    "unidade_registrada" "text",
    "chaves" integer,
    "uniformes" integer,
    "total_vales" numeric DEFAULT 0,
    "rules_confirmed_at" timestamp with time zone,
    "is_lider" boolean DEFAULT false,
    "nome_completo" "text",
    "cnpj_registrado" "text"
);


ALTER TABLE "public"."profiles" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."listar_pessoas_admin"() RETURNS SETOF "public"."profiles"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT public.eh_admin() THEN
    RAISE EXCEPTION 'Somente administradores podem ver o cadastro completo.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT * FROM public.profiles;
END;
$$;


ALTER FUNCTION "public"."listar_pessoas_admin"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."proximo_id_pessoa"() RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT n::text
  FROM generate_series(1000, 9999) AS n
  WHERE NOT EXISTS (SELECT 1 FROM public.ids_pessoas_usados u WHERE u.short_id = n::text)
  ORDER BY n
  LIMIT 1;
$$;


ALTER FUNCTION "public"."proximo_id_pessoa"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."registrar_historico_producao_realizada"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_changes jsonb;
  v_actor_id uuid;
  v_actor_name text;
  v_production public.producao_realizada%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_production := OLD;
    v_changes := to_jsonb(OLD);
  ELSIF TG_OP = 'INSERT' THEN
    v_production := NEW;
    v_changes := to_jsonb(NEW);
  ELSE
    v_production := NEW;
    SELECT jsonb_object_agg(key, jsonb_build_object('antes', to_jsonb(OLD) -> key, 'depois', value))
      INTO v_changes
    FROM jsonb_each(to_jsonb(NEW))
    WHERE to_jsonb(OLD) -> key IS DISTINCT FROM value;
    IF v_changes IS NULL THEN RETURN NEW; END IF;
  END IF;

  v_actor_id := coalesce(auth.uid(), CASE WHEN TG_OP = 'INSERT' THEN v_production.user_id END);
  SELECT name INTO v_actor_name FROM public.profiles WHERE id = v_actor_id;
  v_actor_name := coalesce(v_actor_name, auth.jwt() ->> 'email',
    CASE WHEN v_production.importado_automaticamente THEN 'Sistema' ELSE 'Não identificado' END);

  INSERT INTO public.producao_realizada_historico
    (producao_id, acao, alteracoes, responsavel_id, responsavel_nome, ocorrido_em)
  VALUES (v_production.id,
    CASE TG_OP WHEN 'INSERT' THEN 'criado' WHEN 'UPDATE' THEN 'editado' ELSE 'excluido' END,
    v_changes, v_actor_id, v_actor_name,
    CASE WHEN TG_OP = 'INSERT' THEN coalesce(v_production.created_at, now()) ELSE now() END);

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."registrar_historico_producao_realizada"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."retificar_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_transfer public.transferencias_cubas%ROWTYPE;
  v_cuba public.producao_realizada%ROWTYPE;
  v_product_name text;
  v_card_id uuid;
  v_remaining bigint[];
  v_count integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'É necessário estar autenticado.';
  END IF;

  SELECT * INTO v_transfer FROM public.transferencias_cubas
  WHERE id = p_transferencia_id FOR UPDATE;
  IF NOT FOUND OR v_transfer.status <> 'Concluída' THEN
    RAISE EXCEPTION 'Só é possível retificar transferências concluídas.';
  END IF;
  IF v_transfer.destino NOT IN ('Loja Ahu', 'Loja Alto XV') THEN
    RAISE EXCEPTION 'O destino desta transferência não é uma loja válida.';
  END IF;
  IF p_cubas_ids IS NULL OR cardinality(p_cubas_ids) = 0
     OR array_position(p_cubas_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT cuba_id) FROM unnest(p_cubas_ids) AS ids(cuba_id)) <> cardinality(p_cubas_ids) THEN
    RAISE EXCEPTION 'Selecione ao menos uma cuba, sem repetições.';
  END IF;
  IF NOT p_cubas_ids <@ coalesce(v_transfer.cubas_ids, '{}'::bigint[]) THEN
    RAISE EXCEPTION 'Há cubas que não pertencem a esta transferência.';
  END IF;

  FOR v_cuba IN SELECT * FROM public.producao_realizada
    WHERE id = ANY(p_cubas_ids) ORDER BY id FOR UPDATE
  LOOP
    IF v_cuba.transferencia_cubas_id IS DISTINCT FROM p_transferencia_id THEN
      RAISE EXCEPTION 'A cuba % não está vinculada a esta transferência.', coalesce(v_cuba.codigo, v_cuba.id::text);
    END IF;

    SELECT nome INTO v_product_name FROM public.cadastro_produtos WHERE id = v_cuba.produto_id;

    -- Procura o card desta cuba: primeiro pelo vínculo direto; depois, para
    -- transferências antigas, pelo mesmo sabor e data de produção nesta transferência.
    v_card_id := NULL;
    IF v_transfer.destino = 'Loja Ahu' THEN
      SELECT id INTO v_card_id FROM public.cardsahu
      WHERE transferencia_cubas_id = p_transferencia_id AND producao_realizada_id = v_cuba.id
      LIMIT 1 FOR UPDATE;
      IF v_card_id IS NULL THEN
        SELECT id INTO v_card_id FROM public.cardsahu
        WHERE transferencia_cubas_id = p_transferencia_id AND producao_realizada_id IS NULL
          AND title = v_product_name AND production_date IS NOT DISTINCT FROM v_cuba.data_producao
        ORDER BY (status = 'freezer-estoque') DESC, id
        LIMIT 1 FOR UPDATE;
      END IF;
      IF v_card_id IS NULL THEN
        RAISE EXCEPTION 'A cuba % não foi encontrada no estoque da Loja Ahu (pode já ter sido removida).', coalesce(v_cuba.codigo, v_product_name);
      END IF;
      DELETE FROM public.cardsahu WHERE id = v_card_id;
    ELSE
      SELECT id INTO v_card_id FROM public.cardsaltoxv
      WHERE transferencia_cubas_id = p_transferencia_id AND producao_realizada_id = v_cuba.id
      LIMIT 1 FOR UPDATE;
      IF v_card_id IS NULL THEN
        SELECT id INTO v_card_id FROM public.cardsaltoxv
        WHERE transferencia_cubas_id = p_transferencia_id AND producao_realizada_id IS NULL
          AND title = v_product_name AND production_date IS NOT DISTINCT FROM v_cuba.data_producao
        ORDER BY (status = 'freezer-estoque') DESC, id
        LIMIT 1 FOR UPDATE;
      END IF;
      IF v_card_id IS NULL THEN
        RAISE EXCEPTION 'A cuba % não foi encontrada no estoque da Loja Alto XV (pode já ter sido removida).', coalesce(v_cuba.codigo, v_product_name);
      END IF;
      DELETE FROM public.cardsaltoxv WHERE id = v_card_id;
    END IF;

    UPDATE public.producao_realizada
    SET data_entrada = NULL, destino = NULL, transferencia_cubas_id = NULL
    WHERE id = v_cuba.id;
    v_count := v_count + 1;
  END LOOP;
  IF v_count <> cardinality(p_cubas_ids) THEN
    RAISE EXCEPTION 'Uma ou mais cubas não foram encontradas.';
  END IF;

  SELECT coalesce(array_agg(cuba_id ORDER BY ord), '{}'::bigint[]) INTO v_remaining
  FROM unnest(v_transfer.cubas_ids) WITH ORDINALITY AS ids(cuba_id, ord)
  WHERE cuba_id <> ALL(p_cubas_ids);

  UPDATE public.transferencias_cubas
  SET cubas_ids = v_remaining,
      status = CASE WHEN cardinality(v_remaining) = 0 THEN 'Cancelada' ELSE status END
  WHERE id = p_transferencia_id;
END;
$$;


ALTER FUNCTION "public"."retificar_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_total_vales"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  -- Atualizar para o NOVO registro (INSERT ou UPDATE)
  IF (TG_OP = 'INSERT' OR TG_OP = 'UPDATE') THEN
    UPDATE profiles
    SET total_vales = (
      SELECT COALESCE(SUM(
        CASE WHEN "Item" = 'Crédito (Acréscimo)' THEN "valor" ELSE -"valor" END
      ), 0)
      FROM "Vales"
      WHERE "Nome" = NEW."Nome"
    )
    WHERE name = NEW."Nome";
  END IF;

  -- Atualizar para o registro ANTIGO (DELETE ou UPDATE de nome)
  IF (TG_OP = 'DELETE' OR TG_OP = 'UPDATE') THEN
    UPDATE profiles
    SET total_vales = (
      SELECT COALESCE(SUM(
        CASE WHEN "Item" = 'Crédito (Acréscimo)' THEN "valor" ELSE -"valor" END
      ), 0)
      FROM "Vales"
      WHERE "Nome" = OLD."Nome"
    )
    WHERE name = OLD."Nome";
  END IF;

  RETURN NULL;
END;
$$;


ALTER FUNCTION "public"."update_total_vales"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_user_password"("target_user_id" "uuid", "new_password" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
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


ALTER FUNCTION "public"."update_user_password"("target_user_id" "uuid", "new_password" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validar_id_pessoa"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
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
$_$;


ALTER FUNCTION "public"."validar_id_pessoa"() OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."Checklist" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "checklist" "text",
    "person" "text",
    "store" "text",
    "massas" "text",
    "brownies" "text",
    "panos" "text",
    "money_data" "jsonb",
    "reviewer" "text",
    "executor_id" "text",
    "reviewer_id" "text",
    "updated_at" timestamp with time zone,
    "items_count" integer DEFAULT 0,
    "total_items" integer DEFAULT 0,
    "inventory" "jsonb"
);


ALTER TABLE "public"."Checklist" OWNER TO "postgres";


ALTER TABLE "public"."Checklist" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."Checklist_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."Vales" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "Nome" "text",
    "Unidade" "text",
    "Item" "text",
    "valor" numeric
);


ALTER TABLE "public"."Vales" OWNER TO "postgres";


ALTER TABLE "public"."Vales" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."Vales_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."Vouchers" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "voucher_id" "text",
    "active" boolean DEFAULT true,
    "date_consumed" timestamp without time zone,
    "store_consumed" "text",
    "person_consumed" "text",
    "value" "text"
);


ALTER TABLE "public"."Vouchers" OWNER TO "postgres";


ALTER TABLE "public"."Vouchers" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."Vouchers_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."afericao_porcao" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "unit" "text" NOT NULL,
    "employee_name" "text" NOT NULL,
    "cup_number" integer NOT NULL,
    "portion_label" "text",
    "weight_grams" numeric NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."afericao_porcao" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."audit_logs" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "tabela_afetada" "text" NOT NULL,
    "acao" "text" NOT NULL,
    "dados_antigos" "jsonb",
    "dados_novos" "jsonb",
    "usuario_id" "uuid",
    "data_hora" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "audit_logs_acao_check" CHECK (("acao" = ANY (ARRAY['INSERT'::"text", 'UPDATE'::"text", 'DELETE'::"text"])))
);


ALTER TABLE "public"."audit_logs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."cadastro_insumos" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "nome" "text" NOT NULL,
    "nome_simples_unitario" "text",
    "tipo" "text",
    "fornecedor_padrao" "text",
    "quantidade_conversao" numeric,
    "unidade_conversao" "text",
    "custo_considerado" numeric,
    "ativo" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "config_estoque" "jsonb" DEFAULT '{}'::"jsonb",
    "ordem" integer DEFAULT 0,
    "custo_considerado_unitario" numeric,
    "fator_desperdicio" numeric DEFAULT 0,
    "inventario_especial" boolean DEFAULT false,
    "unidade_consumo" "text",
    "estoque_nome" "text",
    "estoque_unidade" "text",
    "estoque_quantidade" numeric
);


ALTER TABLE "public"."cadastro_insumos" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."cadastro_produtos" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "nome" "text" NOT NULL,
    "categoria" "text",
    "ativo" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "preco_venda" numeric,
    "unidade_venda" character varying(50),
    "ordem" integer DEFAULT 0,
    "metodo_preparo" "text",
    "is_sabor" boolean DEFAULT false,
    "is_preparacao" boolean DEFAULT false,
    "codigo" "text",
    "rendimento" numeric DEFAULT 1,
    "preco_venda_food_service" numeric,
    "tipo_gelato" "text"
);


ALTER TABLE "public"."cadastro_produtos" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."caixa_dinheiro_lancamentos" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "data" "date" NOT NULL,
    "descricao" "text" NOT NULL,
    "tipo" "text" NOT NULL,
    "valores_json" "jsonb" NOT NULL,
    "valor_total" numeric NOT NULL,
    "user_id" "uuid",
    CONSTRAINT "caixa_dinheiro_lancamentos_tipo_check" CHECK (("tipo" = ANY (ARRAY['entrada'::"text", 'saida'::"text"])))
);


ALTER TABLE "public"."caixa_dinheiro_lancamentos" OWNER TO "postgres";


ALTER TABLE "public"."caixa_dinheiro_lancamentos" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."caixa_dinheiro_lancamentos_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."cardsahu" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "title" "text" NOT NULL,
    "status" "text" NOT NULL,
    "production_date" "date" NOT NULL,
    "entry_date" "date",
    "created_by" "text" DEFAULT 'A definir'::"text" NOT NULL,
    "last_edited_by" "text" DEFAULT 'A definir'::"text" NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "exit_date" "date",
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "history" "jsonb" DEFAULT '[]'::"jsonb",
    "transferencia_cubas_id" bigint,
    "producao_realizada_id" bigint,
    CONSTRAINT "cards_status_check" CHECK (("status" = ANY (ARRAY['quebras'::"text", 'freezer-estoque'::"text", 'vitrine-atual'::"text", 'cubas-saidas-vitrine'::"text", 'excluidos'::"text"])))
);


ALTER TABLE "public"."cardsahu" OWNER TO "postgres";


COMMENT ON TABLE "public"."cardsahu" IS 'This is a duplicate of cardsaltoxv';



CREATE TABLE IF NOT EXISTS "public"."cardsaltoxv" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "title" "text" NOT NULL,
    "status" "text" NOT NULL,
    "production_date" "date" NOT NULL,
    "entry_date" "date",
    "created_by" "text" DEFAULT 'A definir'::"text" NOT NULL,
    "last_edited_by" "text" DEFAULT 'A definir'::"text" NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "exit_date" "date",
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "history" "jsonb" DEFAULT '[]'::"jsonb",
    "transferencia_cubas_id" bigint,
    "producao_realizada_id" bigint,
    CONSTRAINT "cards_status_check" CHECK (("status" = ANY (ARRAY['quebras'::"text", 'freezer-estoque'::"text", 'vitrine-atual'::"text", 'cubas-saidas-vitrine'::"text", 'excluidos'::"text"])))
);


ALTER TABLE "public"."cardsaltoxv" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."categorias_financeiras" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "nome" "text" NOT NULL,
    "parent_id" "uuid",
    "ativo" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."categorias_financeiras" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."clientes_food_service" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "nome" "text" NOT NULL,
    "email" "text",
    "telefone" "text",
    "cpf_cnpj" "text",
    "endereco" "text",
    "observacoes" "text",
    "ativo" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "status" "text" DEFAULT 'Lead'::"text",
    "cep" "text",
    "latitude" numeric,
    "longitude" numeric,
    "tipo" "text" DEFAULT 'Restaurante'::"text",
    "nome_contato" "text",
    "data_primeiro_contato" "date",
    "data_ultimo_contato" "date",
    "data_proximo_contato" "date"
);


ALTER TABLE "public"."clientes_food_service" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."conciliacao_vendas" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "date" "date" NOT NULL,
    "store" "text" NOT NULL,
    "status" "text" DEFAULT 'Aberto'::"text",
    "caixa_abertura" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "caixa_vendas" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "caixa_ajustes" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "caixa_calculado" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "caixa_informado" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "caixa_real" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "pix_calculado" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "pix_realizado" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "cartao_calculado" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "cartao_realizado" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "ifood_calculado" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "ifood_realizado" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "pix_importado" boolean DEFAULT false,
    "cartao_importado" boolean DEFAULT false,
    "pix_cloudfy_importado" boolean DEFAULT false,
    "cartao_cloudfy_importado" boolean DEFAULT false,
    "caixa_cloudfy_importado" boolean DEFAULT false,
    "ifood_cloudfy_importado" boolean DEFAULT false,
    "qntd_total_vendas" integer,
    "qntd_total_vendas_importado" boolean DEFAULT false NOT NULL,
    CONSTRAINT "conciliacao_vendas_qntd_total_vendas_check" CHECK (("qntd_total_vendas" >= 0))
);


ALTER TABLE "public"."conciliacao_vendas" OWNER TO "postgres";


ALTER TABLE "public"."conciliacao_vendas" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."conciliacao_vendas_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."conferencia_roubos_informes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "item_id" "text" NOT NULL,
    "data" "date" NOT NULL,
    "loja" "text" DEFAULT 'Alto da XV'::"text" NOT NULL,
    "qntd" "text" NOT NULL,
    "created_by" "text"
);


ALTER TABLE "public"."conferencia_roubos_informes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."conferencia_roubos_itens" (
    "id" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "nome" "text" NOT NULL,
    "mapeamentos" "jsonb" DEFAULT '[]'::"jsonb",
    "mapeamentos_vales" "jsonb" DEFAULT '[]'::"jsonb",
    "mapeamentos_entradas" "jsonb" DEFAULT '[]'::"jsonb",
    "ultimo_informe" "text",
    "vendas" "text",
    "vales" "text",
    "entradas" "text",
    "previsto" "text",
    "qntd_real" "text",
    "created_by" "text"
);


ALTER TABLE "public"."conferencia_roubos_itens" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contas" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "banco" "text" NOT NULL,
    "agencia" "text",
    "conta_corrente" "text",
    "data_inicial" "date",
    "saldo_inicial" numeric DEFAULT 0,
    "cnpj" "text",
    "descricao" "text",
    "ativo" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "saldo_informado" numeric,
    "data_saldo_informado" timestamp with time zone
);


ALTER TABLE "public"."contas" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contas_fixas" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone,
    "descricao" "text" NOT NULL,
    "valor" numeric NOT NULL,
    "dia_vencimento" integer NOT NULL,
    "fornecedor_cliente" "text",
    "categoria" "text",
    "user_id" "uuid",
    "ativo" boolean DEFAULT true NOT NULL
);


ALTER TABLE "public"."contas_fixas" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contas_pagar_receber" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "descricao" "text" NOT NULL,
    "data" "date" NOT NULL,
    "valor" numeric NOT NULL,
    "fornecedor_cliente" "text",
    "categoria" "text",
    "user_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "updated_at" timestamp with time zone,
    "status_revisao" "text",
    "is_recorrente" boolean DEFAULT false,
    "arquivo_url" "text"
);


ALTER TABLE "public"."contas_pagar_receber" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."entradas_mercadoria" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "insumo_id" "uuid",
    "data_compra" "date" NOT NULL,
    "fornecedor" "text",
    "quantidade_comprada" numeric NOT NULL,
    "valor_unitario" numeric NOT NULL,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "user_id" "uuid",
    "status_revisao" character varying(20) DEFAULT 'none'::character varying,
    "revisao_observacao" "text",
    "updated_at" timestamp with time zone
);


ALTER TABLE "public"."entradas_mercadoria" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."entrevistas" (
    "id" bigint NOT NULL,
    "nome" "text" NOT NULL,
    "telefone" "text",
    "data" "date" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid",
    "respostas" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    CONSTRAINT "entrevistas_nome_check" CHECK ((TRIM(BOTH FROM "nome") <> ''::"text"))
);


ALTER TABLE "public"."entrevistas" OWNER TO "postgres";


ALTER TABLE "public"."entrevistas" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."entrevistas_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."extrato_transacoes_importadas" (
    "origem" "text" NOT NULL,
    "id_transacao" "text" NOT NULL,
    "lancamento_id" "uuid" NOT NULL,
    "conta" "text",
    "data" "date",
    "valor" numeric,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid"
);


ALTER TABLE "public"."extrato_transacoes_importadas" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."feriados_globais" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "date" "date" NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL
);


ALTER TABLE "public"."feriados_globais" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."feriados_trabalhados" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "employee_id" "uuid" NOT NULL,
    "data_feriado" "date" NOT NULL,
    "nome_feriado" "text" NOT NULL,
    "data_folga" "date",
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "pago_em_dobro" boolean DEFAULT false
);


ALTER TABLE "public"."feriados_trabalhados" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ficha_tecnica" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "produto_id" "uuid",
    "insumo_id" "uuid",
    "quantidade" numeric NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "produto_base_id" "uuid",
    "subgrupo" "text"
);


ALTER TABLE "public"."ficha_tecnica" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."fim_semana_escala" (
    "id" bigint NOT NULL,
    "dia" "text" NOT NULL,
    "loja" "text" NOT NULL,
    "employee_id" "uuid",
    "nome_avulso" "text",
    "horario" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid",
    "intervalos" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    CONSTRAINT "fim_semana_escala_dia_check" CHECK (("dia" = ANY (ARRAY['sabado'::"text", 'domingo'::"text"]))),
    CONSTRAINT "fim_semana_escala_pessoa_chk" CHECK ((("employee_id" IS NOT NULL) OR (COALESCE(TRIM(BOTH FROM "nome_avulso"), ''::"text") <> ''::"text")))
);


ALTER TABLE "public"."fim_semana_escala" OWNER TO "postgres";


ALTER TABLE "public"."fim_semana_escala" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."fim_semana_escala_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."fornecedores" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "ativo" boolean DEFAULT true,
    "nome" "text" NOT NULL,
    "razao_social" "text",
    "metodo_compra" "text",
    "email" "text",
    "telefone" "text",
    "contato_nome" "text",
    "cnpj" "text",
    "observacoes" "text"
);


ALTER TABLE "public"."fornecedores" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."frequencia" (
    "id" bigint NOT NULL,
    "employee_id" "uuid" NOT NULL,
    "date" "date" NOT NULL,
    "status" "text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "observacao" "text",
    "observacao_by" "uuid",
    "observacao_at" timestamp with time zone,
    "hora_entrada" time without time zone,
    "hora_saida_intervalo" time without time zone,
    "hora_retorno_intervalo" time without time zone,
    "hora_saida" time without time zone
);


ALTER TABLE "public"."frequencia" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."frequencia_backup_20261204" (
    "id" bigint,
    "employee_id" "uuid",
    "date" "date",
    "status" "text",
    "updated_at" timestamp with time zone,
    "observacao" "text",
    "observacao_by" "uuid",
    "observacao_at" timestamp with time zone
);


ALTER TABLE "public"."frequencia_backup_20261204" OWNER TO "postgres";


ALTER TABLE "public"."frequencia" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."frequencia_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."historico_colaborador" (
    "id" bigint NOT NULL,
    "employee_id" "uuid" NOT NULL,
    "created_by" "uuid",
    "type" "text" NOT NULL,
    "date" "date" NOT NULL,
    "title" "text" NOT NULL,
    "description" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."historico_colaborador" OWNER TO "postgres";


ALTER TABLE "public"."historico_colaborador" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."historico_colaborador_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."historico_crm" (
    "id" bigint NOT NULL,
    "cliente_id" "uuid" NOT NULL,
    "created_by" "uuid",
    "type" "text" NOT NULL,
    "date" "date" NOT NULL,
    "title" "text" NOT NULL,
    "description" "text",
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL
);


ALTER TABLE "public"."historico_crm" OWNER TO "postgres";


ALTER TABLE "public"."historico_crm" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."historico_crm_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."historico_pagamentos_vt_vr" (
    "id" integer NOT NULL,
    "employee_id" "uuid",
    "mes_referencia" integer NOT NULL,
    "ano_referencia" integer NOT NULL,
    "valor_vt" numeric(10,2) DEFAULT 0,
    "valor_vr" numeric(10,2) DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "data_pagamento" "date",
    "dias_previstos" integer,
    "dias_desconto" integer
);


ALTER TABLE "public"."historico_pagamentos_vt_vr" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."historico_pagamentos_vt_vr_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."historico_pagamentos_vt_vr_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."historico_pagamentos_vt_vr_id_seq" OWNED BY "public"."historico_pagamentos_vt_vr"."id";



CREATE TABLE IF NOT EXISTS "public"."ids_pessoas_usados" (
    "short_id" "text" NOT NULL,
    "profile_id" "uuid",
    "usado_em" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."ids_pessoas_usados" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."inventario_insumos" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "insumo_id" "uuid",
    "data_inventario" "date" NOT NULL,
    "unidade" "text" NOT NULL,
    "quantidade" numeric NOT NULL,
    "user_id" "uuid",
    "updated_at" timestamp with time zone
);


ALTER TABLE "public"."inventario_insumos" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."lancamentos_financeiros" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "data" "date" NOT NULL,
    "descricao" "text" NOT NULL,
    "valor" numeric NOT NULL,
    "fornecedor" "text",
    "categoria" "text",
    "conta" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "user_id" "uuid" DEFAULT "auth"."uid"(),
    "status_revisao" "text",
    "revisao_observacao" "text",
    "updated_at" timestamp with time zone,
    "conciliado" boolean DEFAULT false
);


ALTER TABLE "public"."lancamentos_financeiros" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."lista_compras_manual" (
    "id" bigint NOT NULL,
    "nome" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid",
    "status" "text" DEFAULT 'Aberta'::"text" NOT NULL,
    "criado_por" "text",
    CONSTRAINT "lista_compras_manual_status_check" CHECK (("status" = ANY (ARRAY['Aberta'::"text", 'Fechada'::"text"])))
);


ALTER TABLE "public"."lista_compras_manual" OWNER TO "postgres";


ALTER TABLE "public"."lista_compras_manual" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."lista_compras_manual_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."lista_compras_manual_itens" (
    "id" bigint NOT NULL,
    "lista_id" bigint NOT NULL,
    "insumo_id" "uuid" NOT NULL,
    "quantidade" numeric NOT NULL,
    "comprado" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "origem" "text" DEFAULT 'Manual'::"text" NOT NULL,
    CONSTRAINT "lista_compras_manual_itens_origem_check" CHECK (("origem" = ANY (ARRAY['Estoque'::"text", 'Estoque MH'::"text", 'Loja Ahú'::"text", 'Loja Alto XV'::"text", 'Fábrica'::"text", 'Produção'::"text", 'Manual'::"text"]))),
    CONSTRAINT "lista_compras_manual_itens_quantidade_check" CHECK (("quantidade" > (0)::numeric))
);


ALTER TABLE "public"."lista_compras_manual_itens" OWNER TO "postgres";


ALTER TABLE "public"."lista_compras_manual_itens" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."lista_compras_manual_itens_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."movimentacoes_estoque" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "insumo_id" "uuid",
    "data_movimentacao" "date" NOT NULL,
    "quantidade" numeric NOT NULL,
    "origem" "text" NOT NULL,
    "destino" "text" NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"(),
    "status_revisao" character varying(20) DEFAULT 'none'::character varying,
    "revisao_observacao" "text",
    "updated_at" timestamp with time zone
);


ALTER TABLE "public"."movimentacoes_estoque" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."notificacao_lojas" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "titulo" "text" NOT NULL,
    "mensagem" "text" NOT NULL,
    "loja" "text" DEFAULT 'Todas'::"text",
    "data_agendada" timestamp with time zone,
    "repeticao_diaria" boolean DEFAULT false,
    "dias_semana" "jsonb" DEFAULT '[]'::"jsonb"
);


ALTER TABLE "public"."notificacao_lojas" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."onboarding" (
    "id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "status" "text" DEFAULT 'pendente'::"text" NOT NULL,
    "observacoes" "text",
    CONSTRAINT "onboarding_status_check" CHECK (("status" = ANY (ARRAY['pendente'::"text", 'em_andamento'::"text", 'concluido'::"text"])))
);


ALTER TABLE "public"."onboarding" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."onboarding_categories" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "name" "text" NOT NULL,
    "ordem" integer DEFAULT 0 NOT NULL,
    "type" "text" DEFAULT 'checklist'::"text" NOT NULL,
    CONSTRAINT "onboarding_categories_type_check" CHECK (("type" = ANY (ARRAY['checklist'::"text", 'text'::"text"])))
);


ALTER TABLE "public"."onboarding_categories" OWNER TO "postgres";


ALTER TABLE "public"."onboarding_categories" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."onboarding_categories_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."onboarding_completions" (
    "id" bigint NOT NULL,
    "profile_id" "uuid" NOT NULL,
    "topic_id" bigint NOT NULL,
    "completed" boolean DEFAULT false NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."onboarding_completions" OWNER TO "postgres";


ALTER TABLE "public"."onboarding_completions" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."onboarding_completions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."onboarding_topics" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "category_id" bigint NOT NULL,
    "title" "text" NOT NULL,
    "ordem" integer DEFAULT 0 NOT NULL
);


ALTER TABLE "public"."onboarding_topics" OWNER TO "postgres";


ALTER TABLE "public"."onboarding_topics" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."onboarding_topics_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."ordem_producao" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "produto_id" "uuid" NOT NULL,
    "data_ordem" "date" NOT NULL,
    "quantidade" numeric NOT NULL,
    "user_id" "uuid",
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "data_producao" "date",
    "peso_bruto" numeric,
    "tara" numeric,
    "codigo" "text",
    "status" "text" DEFAULT 'Aberto'::"text" NOT NULL,
    "dia_semana" smallint,
    "ordem_dia" integer,
    "insumos_enviados" boolean DEFAULT false NOT NULL,
    "ordem_informada" boolean DEFAULT false NOT NULL,
    CONSTRAINT "ordem_producao_dia_semana_check" CHECK ((("dia_semana" IS NULL) OR (("dia_semana" >= 1) AND ("dia_semana" <= 7)))),
    CONSTRAINT "ordem_producao_status_check" CHECK (("status" = ANY (ARRAY['Aberto'::"text", 'Fechado'::"text"])))
);


ALTER TABLE "public"."ordem_producao" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."pedidos_food_service" (
    "id" bigint NOT NULL,
    "produto_id" "uuid",
    "data_pedido" "date" NOT NULL,
    "cliente" "text",
    "quantidade" numeric NOT NULL,
    "valor_unitario" numeric,
    "user_id" "uuid",
    "status_revisao" "text",
    "revisao_observacao" "text",
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "quantidade_produzida" numeric,
    "data_entrega" "date",
    "codigo_pedido" "text"
);


ALTER TABLE "public"."pedidos_food_service" OWNER TO "postgres";


ALTER TABLE "public"."pedidos_food_service" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."pedidos_food_service_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."pluggy_conexoes" (
    "id" bigint NOT NULL,
    "item_id" "text" NOT NULL,
    "account_id" "text" NOT NULL,
    "conta" "text" NOT NULL,
    "descricao" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid"
);


ALTER TABLE "public"."pluggy_conexoes" OWNER TO "postgres";


ALTER TABLE "public"."pluggy_conexoes" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."pluggy_conexoes_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."producao_realizada" (
    "id" integer NOT NULL,
    "produto_id" "uuid",
    "data_producao" "date",
    "user_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "codigo" "text",
    "peso_bruto" numeric,
    "tara" numeric,
    "peso_liquido" numeric,
    "data_entrada" "date",
    "destino" "text",
    "validade" "date",
    "status_revisao" character varying(20) DEFAULT 'none'::character varying,
    "revisao_observacao" "text",
    "importado_automaticamente" boolean DEFAULT false NOT NULL,
    "ordem_producao_item_id" "text",
    "data_ordem_producao" "date",
    "transferencia_cubas_id" bigint,
    "categoria_producao" "text" DEFAULT 'Gelato'::"text" NOT NULL,
    "quantidade" integer,
    "cliente" "text",
    "embalagem" "text",
    "quantidade_embalagem" integer
);


ALTER TABLE "public"."producao_realizada" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."producao_realizada_historico" (
    "id" bigint NOT NULL,
    "producao_id" bigint NOT NULL,
    "acao" "text" NOT NULL,
    "alteracoes" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "responsavel_id" "uuid",
    "responsavel_nome" "text",
    "ocorrido_em" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "producao_realizada_historico_acao_check" CHECK (("acao" = ANY (ARRAY['criado'::"text", 'editado'::"text", 'excluido'::"text"])))
);


ALTER TABLE "public"."producao_realizada_historico" OWNER TO "postgres";


ALTER TABLE "public"."producao_realizada_historico" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."producao_realizada_historico_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE SEQUENCE IF NOT EXISTS "public"."producao_realizada_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."producao_realizada_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."producao_realizada_id_seq" OWNED BY "public"."producao_realizada"."id";



CREATE TABLE IF NOT EXISTS "public"."produtos_vale" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "nome" character varying(255) NOT NULL,
    "valor" numeric(10,2) NOT NULL,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL
);


ALTER TABLE "public"."produtos_vale" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."salgados_inventory" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "unit" "text" NOT NULL,
    "collection" "text" NOT NULL,
    "item_name" "text" NOT NULL,
    "quantity" integer DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."salgados_inventory" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."seguranca_backup_policies" (
    "salvo_em" timestamp with time zone DEFAULT "now"() NOT NULL,
    "tabela" "text",
    "regra" "text",
    "tipo" "text",
    "papeis" "text",
    "comando" "text",
    "usando" "text",
    "conferindo" "text"
);


ALTER TABLE "public"."seguranca_backup_policies" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."tarefas_lojas" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "titulo" "text" NOT NULL,
    "loja" "text" DEFAULT 'Todas'::"text" NOT NULL,
    "tipo_repeticao" "text" DEFAULT 'diaria'::"text" NOT NULL,
    "repeticao" "text" DEFAULT 'Todo dia'::"text" NOT NULL,
    "dias_semana" "jsonb",
    "dia_mes" integer,
    "descricao" "text",
    "criado_por" "text",
    "intervalo_semanas" integer,
    "data_ancora" "date",
    "dia_semana_mes" integer,
    "semana_mes" integer
);


ALTER TABLE "public"."tarefas_lojas" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."tarefas_lojas_concluidas" (
    "id" bigint NOT NULL,
    "tarefa_id" bigint,
    "loja" "text" NOT NULL,
    "data_referencia" "date" NOT NULL,
    "concluido_em" timestamp with time zone DEFAULT "now"(),
    "concluido_por" "text"
);


ALTER TABLE "public"."tarefas_lojas_concluidas" OWNER TO "postgres";


ALTER TABLE "public"."tarefas_lojas_concluidas" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."tarefas_lojas_concluidas_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE "public"."tarefas_lojas" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."tarefas_lojas_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."transferencias_cubas" (
    "id" bigint NOT NULL,
    "data_transferencia" "date" DEFAULT CURRENT_DATE NOT NULL,
    "descricao" "text" DEFAULT 'Transf. de Cubas'::"text" NOT NULL,
    "destino" "text",
    "user_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "cubas_ids" bigint[] DEFAULT '{}'::bigint[] NOT NULL,
    "status" "text" DEFAULT 'Pendente'::"text" NOT NULL,
    "concluida_em" timestamp with time zone,
    "concluida_por" "uuid",
    CONSTRAINT "transferencias_cubas_destino_check" CHECK (("destino" = ANY (ARRAY['Loja Ahu'::"text", 'Loja Alto XV'::"text", 'Food Service'::"text", 'Descartado'::"text", 'Outro'::"text"]))),
    CONSTRAINT "transferencias_cubas_status_check" CHECK (("status" = ANY (ARRAY['Pendente'::"text", 'Concluída'::"text", 'Cancelada'::"text"])))
);


ALTER TABLE "public"."transferencias_cubas" OWNER TO "postgres";


ALTER TABLE "public"."transferencias_cubas" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."transferencias_cubas_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE ONLY "public"."historico_pagamentos_vt_vr" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."historico_pagamentos_vt_vr_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."producao_realizada" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."producao_realizada_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."Checklist"
    ADD CONSTRAINT "Checklist_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."Vales"
    ADD CONSTRAINT "Vales_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."Vouchers"
    ADD CONSTRAINT "Vouchers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."afericao_porcao"
    ADD CONSTRAINT "afericao_porcao_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."cadastro_insumos"
    ADD CONSTRAINT "cadastro_insumos_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."cadastro_produtos"
    ADD CONSTRAINT "cadastro_produtos_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."caixa_dinheiro_lancamentos"
    ADD CONSTRAINT "caixa_dinheiro_lancamentos_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."cardsaltoxv"
    ADD CONSTRAINT "cards_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."cardsahu"
    ADD CONSTRAINT "cardsahu_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."categorias_financeiras"
    ADD CONSTRAINT "categorias_financeiras_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."clientes_food_service"
    ADD CONSTRAINT "clientes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."conciliacao_vendas"
    ADD CONSTRAINT "conciliacao_vendas_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."conferencia_roubos_informes"
    ADD CONSTRAINT "conferencia_roubos_informes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."conferencia_roubos_itens"
    ADD CONSTRAINT "conferencia_roubos_itens_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contas_fixas"
    ADD CONSTRAINT "contas_fixas_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contas_pagar_receber"
    ADD CONSTRAINT "contas_pagar_receber_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contas"
    ADD CONSTRAINT "contas_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."entradas_mercadoria"
    ADD CONSTRAINT "entradas_mercadoria_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."entrevistas"
    ADD CONSTRAINT "entrevistas_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."extrato_transacoes_importadas"
    ADD CONSTRAINT "extrato_transacoes_importadas_pkey" PRIMARY KEY ("origem", "id_transacao");



ALTER TABLE ONLY "public"."feriados_globais"
    ADD CONSTRAINT "feriados_globais_date_key" UNIQUE ("date");



ALTER TABLE ONLY "public"."feriados_globais"
    ADD CONSTRAINT "feriados_globais_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."feriados_trabalhados"
    ADD CONSTRAINT "feriados_trabalhados_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ficha_tecnica"
    ADD CONSTRAINT "ficha_tecnica_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."fim_semana_escala"
    ADD CONSTRAINT "fim_semana_escala_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."fornecedores"
    ADD CONSTRAINT "fornecedores_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."frequencia"
    ADD CONSTRAINT "frequencia_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."historico_colaborador"
    ADD CONSTRAINT "historico_colaborador_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."historico_crm"
    ADD CONSTRAINT "historico_crm_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."historico_pagamentos_vt_vr"
    ADD CONSTRAINT "historico_pagamentos_vt_vr_employee_id_mes_referencia_ano_r_key" UNIQUE ("employee_id", "mes_referencia", "ano_referencia");



ALTER TABLE ONLY "public"."historico_pagamentos_vt_vr"
    ADD CONSTRAINT "historico_pagamentos_vt_vr_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ids_pessoas_usados"
    ADD CONSTRAINT "ids_pessoas_usados_pkey" PRIMARY KEY ("short_id");



ALTER TABLE ONLY "public"."inventario_insumos"
    ADD CONSTRAINT "inventario_insumos_insumo_id_unidade_data_inventario_key" UNIQUE ("insumo_id", "unidade", "data_inventario");



ALTER TABLE ONLY "public"."inventario_insumos"
    ADD CONSTRAINT "inventario_insumos_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."lancamentos_financeiros"
    ADD CONSTRAINT "lancamentos_financeiros_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."lista_compras_manual_itens"
    ADD CONSTRAINT "lista_compras_manual_itens_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."lista_compras_manual"
    ADD CONSTRAINT "lista_compras_manual_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."movimentacoes_estoque"
    ADD CONSTRAINT "movimentacoes_estoque_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."notificacao_lojas"
    ADD CONSTRAINT "notificacao_lojas_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."onboarding_categories"
    ADD CONSTRAINT "onboarding_categories_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."onboarding_completions"
    ADD CONSTRAINT "onboarding_completions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."onboarding_completions"
    ADD CONSTRAINT "onboarding_completions_profile_id_topic_id_key" UNIQUE ("profile_id", "topic_id");



ALTER TABLE ONLY "public"."onboarding"
    ADD CONSTRAINT "onboarding_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."onboarding_topics"
    ADD CONSTRAINT "onboarding_topics_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ordem_producao"
    ADD CONSTRAINT "ordem_producao_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."pedidos_food_service"
    ADD CONSTRAINT "pedidos_food_service_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."pluggy_conexoes"
    ADD CONSTRAINT "pluggy_conexoes_account_id_key" UNIQUE ("account_id");



ALTER TABLE ONLY "public"."pluggy_conexoes"
    ADD CONSTRAINT "pluggy_conexoes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."producao_realizada_historico"
    ADD CONSTRAINT "producao_realizada_historico_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."producao_realizada"
    ADD CONSTRAINT "producao_realizada_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."produtos_vale"
    ADD CONSTRAINT "produtos_vale_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_email_key" UNIQUE ("email");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."salgados_inventory"
    ADD CONSTRAINT "salgados_inventory_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."tarefas_lojas_concluidas"
    ADD CONSTRAINT "tarefas_lojas_concluidas_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."tarefas_lojas"
    ADD CONSTRAINT "tarefas_lojas_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."transferencias_cubas"
    ADD CONSTRAINT "transferencias_cubas_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."frequencia"
    ADD CONSTRAINT "unique_employee_date" UNIQUE ("employee_id", "date");



ALTER TABLE ONLY "public"."conciliacao_vendas"
    ADD CONSTRAINT "unique_store_date" UNIQUE ("store", "date");



CREATE INDEX "cardsahu_producao_realizada_id_idx" ON "public"."cardsahu" USING "btree" ("producao_realizada_id");



CREATE INDEX "cardsahu_transferencia_cubas_id_idx" ON "public"."cardsahu" USING "btree" ("transferencia_cubas_id");



CREATE INDEX "cardsaltoxv_producao_realizada_id_idx" ON "public"."cardsaltoxv" USING "btree" ("producao_realizada_id");



CREATE INDEX "cardsaltoxv_transferencia_cubas_id_idx" ON "public"."cardsaltoxv" USING "btree" ("transferencia_cubas_id");



CREATE INDEX "entrevistas_data_idx" ON "public"."entrevistas" USING "btree" ("data");



CREATE INDEX "extrato_transacoes_importadas_data_idx" ON "public"."extrato_transacoes_importadas" USING "btree" ("data");



CREATE INDEX "extrato_transacoes_importadas_lancamento_id_idx" ON "public"."extrato_transacoes_importadas" USING "btree" ("lancamento_id");



CREATE UNIQUE INDEX "fim_semana_escala_func_dia_uq" ON "public"."fim_semana_escala" USING "btree" ("dia", "employee_id") WHERE ("employee_id" IS NOT NULL);



CREATE INDEX "idx_checklist_executor_id" ON "public"."Checklist" USING "btree" ("executor_id");



CREATE INDEX "idx_checklist_reviewer_id" ON "public"."Checklist" USING "btree" ("reviewer_id");



CREATE INDEX "idx_checklist_updated_at" ON "public"."Checklist" USING "btree" ("updated_at" DESC);



CREATE INDEX "idx_tarefas_concluidas_loja_data" ON "public"."tarefas_lojas_concluidas" USING "btree" ("loja", "data_referencia");



CREATE INDEX "lista_compras_manual_itens_lista_id_idx" ON "public"."lista_compras_manual_itens" USING "btree" ("lista_id");



CREATE INDEX "producao_realizada_categoria_producao_idx" ON "public"."producao_realizada" USING "btree" ("categoria_producao");



CREATE INDEX "producao_realizada_historico_producao_idx" ON "public"."producao_realizada_historico" USING "btree" ("producao_id", "ocorrido_em", "id");



CREATE UNIQUE INDEX "producao_realizada_ordem_producao_item_id_uidx" ON "public"."producao_realizada" USING "btree" ("ordem_producao_item_id") WHERE ("ordem_producao_item_id" IS NOT NULL);



CREATE INDEX "producao_realizada_transferencia_cubas_id_idx" ON "public"."producao_realizada" USING "btree" ("transferencia_cubas_id");



CREATE UNIQUE INDEX "salgados_inventory_unit_collection_item_name_idx" ON "public"."salgados_inventory" USING "btree" ("unit", "collection", "item_name");



CREATE OR REPLACE TRIGGER "on_profile_deleted" AFTER DELETE ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."handle_deleted_profile"();



CREATE OR REPLACE TRIGGER "producao_realizada_historico_trigger" AFTER INSERT OR DELETE OR UPDATE ON "public"."producao_realizada" FOR EACH ROW EXECUTE FUNCTION "public"."registrar_historico_producao_realizada"();



CREATE OR REPLACE TRIGGER "trg_audit_checklist" AFTER INSERT OR DELETE OR UPDATE ON "public"."Checklist" FOR EACH ROW EXECUTE FUNCTION "public"."audit_log_trigger"();



CREATE OR REPLACE TRIGGER "trg_audit_frequencia" AFTER INSERT OR DELETE OR UPDATE ON "public"."frequencia" FOR EACH ROW EXECUTE FUNCTION "public"."audit_log_trigger"();



CREATE OR REPLACE TRIGGER "trg_audit_historico_colaborador" AFTER INSERT OR DELETE OR UPDATE ON "public"."historico_colaborador" FOR EACH ROW EXECUTE FUNCTION "public"."audit_log_trigger"();



CREATE OR REPLACE TRIGGER "trg_audit_profiles" AFTER INSERT OR DELETE OR UPDATE ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."audit_log_trigger"();



CREATE OR REPLACE TRIGGER "trg_audit_vales" AFTER INSERT OR DELETE OR UPDATE ON "public"."Vales" FOR EACH ROW EXECUTE FUNCTION "public"."audit_log_trigger"();



CREATE OR REPLACE TRIGGER "trg_audit_vouchers" AFTER INSERT OR DELETE OR UPDATE ON "public"."Vouchers" FOR EACH ROW EXECUTE FUNCTION "public"."audit_log_trigger"();



CREATE OR REPLACE TRIGGER "trg_validar_id_pessoa" BEFORE INSERT OR UPDATE OF "short_id" ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."validar_id_pessoa"();



CREATE OR REPLACE TRIGGER "trigger_update_total_vales" AFTER INSERT OR DELETE OR UPDATE ON "public"."Vales" FOR EACH ROW EXECUTE FUNCTION "public"."update_total_vales"();



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_usuario_id_fkey" FOREIGN KEY ("usuario_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."caixa_dinheiro_lancamentos"
    ADD CONSTRAINT "caixa_dinheiro_lancamentos_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."cardsahu"
    ADD CONSTRAINT "cardsahu_producao_realizada_id_fkey" FOREIGN KEY ("producao_realizada_id") REFERENCES "public"."producao_realizada"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."cardsahu"
    ADD CONSTRAINT "cardsahu_transferencia_cubas_id_fkey" FOREIGN KEY ("transferencia_cubas_id") REFERENCES "public"."transferencias_cubas"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."cardsaltoxv"
    ADD CONSTRAINT "cardsaltoxv_producao_realizada_id_fkey" FOREIGN KEY ("producao_realizada_id") REFERENCES "public"."producao_realizada"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."cardsaltoxv"
    ADD CONSTRAINT "cardsaltoxv_transferencia_cubas_id_fkey" FOREIGN KEY ("transferencia_cubas_id") REFERENCES "public"."transferencias_cubas"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."categorias_financeiras"
    ADD CONSTRAINT "categorias_financeiras_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."categorias_financeiras"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."conferencia_roubos_informes"
    ADD CONSTRAINT "conferencia_roubos_informes_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."conferencia_roubos_itens"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contas_fixas"
    ADD CONSTRAINT "contas_fixas_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."contas_pagar_receber"
    ADD CONSTRAINT "contas_pagar_receber_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."entradas_mercadoria"
    ADD CONSTRAINT "entradas_mercadoria_insumo_id_fkey" FOREIGN KEY ("insumo_id") REFERENCES "public"."cadastro_insumos"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."entrevistas"
    ADD CONSTRAINT "entrevistas_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."extrato_transacoes_importadas"
    ADD CONSTRAINT "extrato_transacoes_importadas_lancamento_id_fkey" FOREIGN KEY ("lancamento_id") REFERENCES "public"."lancamentos_financeiros"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."extrato_transacoes_importadas"
    ADD CONSTRAINT "extrato_transacoes_importadas_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."feriados_trabalhados"
    ADD CONSTRAINT "feriados_trabalhados_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ficha_tecnica"
    ADD CONSTRAINT "ficha_tecnica_insumo_id_fkey" FOREIGN KEY ("insumo_id") REFERENCES "public"."cadastro_insumos"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ficha_tecnica"
    ADD CONSTRAINT "ficha_tecnica_produto_base_id_fkey" FOREIGN KEY ("produto_base_id") REFERENCES "public"."cadastro_produtos"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ficha_tecnica"
    ADD CONSTRAINT "ficha_tecnica_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "public"."cadastro_produtos"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fim_semana_escala"
    ADD CONSTRAINT "fim_semana_escala_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fim_semana_escala"
    ADD CONSTRAINT "fim_semana_escala_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."entradas_mercadoria"
    ADD CONSTRAINT "fk_entradas_mercadoria_user_id" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."frequencia"
    ADD CONSTRAINT "frequencia_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."frequencia"
    ADD CONSTRAINT "frequencia_observacao_by_fkey" FOREIGN KEY ("observacao_by") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."historico_colaborador"
    ADD CONSTRAINT "historico_colaborador_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."historico_colaborador"
    ADD CONSTRAINT "historico_colaborador_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."historico_crm"
    ADD CONSTRAINT "historico_crm_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "public"."clientes_food_service"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."historico_crm"
    ADD CONSTRAINT "historico_crm_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."historico_pagamentos_vt_vr"
    ADD CONSTRAINT "historico_pagamentos_vt_vr_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."inventario_insumos"
    ADD CONSTRAINT "inventario_insumos_insumo_id_fkey" FOREIGN KEY ("insumo_id") REFERENCES "public"."cadastro_insumos"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."inventario_insumos"
    ADD CONSTRAINT "inventario_insumos_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."lancamentos_financeiros"
    ADD CONSTRAINT "lancamentos_financeiros_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."lista_compras_manual_itens"
    ADD CONSTRAINT "lista_compras_manual_itens_insumo_id_fkey" FOREIGN KEY ("insumo_id") REFERENCES "public"."cadastro_insumos"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."lista_compras_manual_itens"
    ADD CONSTRAINT "lista_compras_manual_itens_lista_id_fkey" FOREIGN KEY ("lista_id") REFERENCES "public"."lista_compras_manual"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."lista_compras_manual"
    ADD CONSTRAINT "lista_compras_manual_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."movimentacoes_estoque"
    ADD CONSTRAINT "movimentacoes_estoque_insumo_id_fkey" FOREIGN KEY ("insumo_id") REFERENCES "public"."cadastro_insumos"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."movimentacoes_estoque"
    ADD CONSTRAINT "movimentacoes_estoque_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."onboarding_completions"
    ADD CONSTRAINT "onboarding_completions_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."onboarding_completions"
    ADD CONSTRAINT "onboarding_completions_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "public"."onboarding_topics"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."onboarding"
    ADD CONSTRAINT "onboarding_id_fkey" FOREIGN KEY ("id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."onboarding_topics"
    ADD CONSTRAINT "onboarding_topics_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."onboarding_categories"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ordem_producao"
    ADD CONSTRAINT "ordem_producao_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "public"."cadastro_produtos"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ordem_producao"
    ADD CONSTRAINT "ordem_producao_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."pedidos_food_service"
    ADD CONSTRAINT "pedidos_food_service_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "public"."cadastro_produtos"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."pedidos_food_service"
    ADD CONSTRAINT "pedidos_food_service_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."pluggy_conexoes"
    ADD CONSTRAINT "pluggy_conexoes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."producao_realizada"
    ADD CONSTRAINT "producao_realizada_produto_id_fkey" FOREIGN KEY ("produto_id") REFERENCES "public"."cadastro_produtos"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."producao_realizada"
    ADD CONSTRAINT "producao_realizada_transferencia_cubas_id_fkey" FOREIGN KEY ("transferencia_cubas_id") REFERENCES "public"."transferencias_cubas"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."producao_realizada"
    ADD CONSTRAINT "producao_realizada_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."tarefas_lojas_concluidas"
    ADD CONSTRAINT "tarefas_lojas_concluidas_tarefa_id_fkey" FOREIGN KEY ("tarefa_id") REFERENCES "public"."tarefas_lojas"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."transferencias_cubas"
    ADD CONSTRAINT "transferencias_cubas_concluida_por_fkey" FOREIGN KEY ("concluida_por") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."transferencias_cubas"
    ADD CONSTRAINT "transferencias_cubas_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



CREATE POLICY "Acesso autenticado aos itens de compras manuais" ON "public"."lista_compras_manual_itens" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Acesso autenticado às listas de compras manuais" ON "public"."lista_compras_manual" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Acesso autenticado às transferências de cubas" ON "public"."transferencias_cubas" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Admins podem fazer tudo em entrevistas" ON "public"."entrevistas" TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."is_admin" = true))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."is_admin" = true)))));



CREATE POLICY "Admins podem fazer tudo em feriados_globais" ON "public"."feriados_globais" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."is_admin" = true)))));



CREATE POLICY "Admins podem fazer tudo em feriados_trabalhados" ON "public"."feriados_trabalhados" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."is_admin" = true)))));



CREATE POLICY "Allow Delete Cards" ON "public"."cardsahu" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Allow Delete Cards" ON "public"."cardsaltoxv" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Allow delete access to authenticated users" ON "public"."conciliacao_vendas" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Allow delete frequencia" ON "public"."frequencia" FOR DELETE TO "authenticated", "anon" USING (true);



CREATE POLICY "Allow delete historico_colaborador" ON "public"."historico_colaborador" FOR DELETE TO "authenticated", "anon" USING (true);



CREATE POLICY "Allow insert access to authenticated users" ON "public"."conciliacao_vendas" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Allow insert cards" ON "public"."cardsahu" FOR INSERT TO "authenticated", "anon" WITH CHECK (true);



CREATE POLICY "Allow insert cards" ON "public"."cardsaltoxv" FOR INSERT TO "authenticated", "anon" WITH CHECK (true);



CREATE POLICY "Allow insert frequencia" ON "public"."frequencia" FOR INSERT TO "authenticated", "anon" WITH CHECK (true);



CREATE POLICY "Allow insert historico_colaborador" ON "public"."historico_colaborador" FOR INSERT TO "authenticated", "anon" WITH CHECK (true);



CREATE POLICY "Allow read access to authenticated users" ON "public"."conciliacao_vendas" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Allow read cards" ON "public"."cardsahu" FOR SELECT TO "authenticated", "anon" USING (true);



CREATE POLICY "Allow read cards" ON "public"."cardsaltoxv" FOR SELECT TO "authenticated", "anon" USING (true);



CREATE POLICY "Allow read frequencia" ON "public"."frequencia" FOR SELECT TO "authenticated", "anon" USING (true);



CREATE POLICY "Allow read historico_colaborador" ON "public"."historico_colaborador" FOR SELECT TO "authenticated", "anon" USING (true);



CREATE POLICY "Allow update access to authenticated users" ON "public"."conciliacao_vendas" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "Allow update cards" ON "public"."cardsahu" FOR UPDATE TO "authenticated", "anon" USING (true) WITH CHECK (true);



CREATE POLICY "Allow update cards" ON "public"."cardsaltoxv" FOR UPDATE TO "authenticated", "anon" USING (true) WITH CHECK (true);



CREATE POLICY "Allow update frequencia" ON "public"."frequencia" FOR UPDATE TO "authenticated", "anon" USING (true) WITH CHECK (true);



CREATE POLICY "Allow update historico_colaborador" ON "public"."historico_colaborador" FOR UPDATE TO "authenticated", "anon" USING (true) WITH CHECK (true);



CREATE POLICY "Enable ALL for authenticated users" ON "public"."contas_pagar_receber" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Enable all for authenticated users" ON "public"."contas_fixas" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Enable delete access for all authenticated users" ON "public"."fornecedores" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Enable delete for authenticated users" ON "public"."lancamentos_financeiros" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Enable delete for authenticated users" ON "public"."ordem_producao" FOR DELETE USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Enable delete for authenticated users only" ON "public"."clientes_food_service" FOR DELETE USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Enable insert access for all authenticated users" ON "public"."fornecedores" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Enable insert for authenticated users" ON "public"."lancamentos_financeiros" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Enable insert for authenticated users" ON "public"."ordem_producao" FOR INSERT WITH CHECK (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Enable insert for authenticated users only" ON "public"."clientes_food_service" FOR INSERT WITH CHECK (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Enable read access for all authenticated users" ON "public"."fornecedores" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Enable read access for all authenticated users" ON "public"."lancamentos_financeiros" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Enable read access for all authenticated users" ON "public"."ordem_producao" FOR SELECT USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Enable read access for all users" ON "public"."Vouchers" FOR SELECT USING (true);



CREATE POLICY "Enable read access for all users" ON "public"."clientes_food_service" FOR SELECT USING (true);



CREATE POLICY "Enable update access for all authenticated users" ON "public"."fornecedores" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "Enable update for authenticated users" ON "public"."lancamentos_financeiros" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Enable update for authenticated users" ON "public"."ordem_producao" FOR UPDATE USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Enable update for authenticated users only" ON "public"."clientes_food_service" FOR UPDATE USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Ler histórico de produção realizada" ON "public"."producao_realizada_historico" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Logados leem as colunas liberadas" ON "public"."profiles" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir ALL em cadastro_produtos" ON "public"."cadastro_produtos" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir ALL em ficha_tecnica" ON "public"."ficha_tecnica" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir INSERT em notificacao_lojas" ON "public"."notificacao_lojas" FOR INSERT WITH CHECK (true);



CREATE POLICY "Permitir SELECT em cadastro_produtos" ON "public"."cadastro_produtos" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir SELECT em ficha_tecnica" ON "public"."ficha_tecnica" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir UPDATE em notificacao_lojas" ON "public"."notificacao_lojas" FOR UPDATE USING (true) WITH CHECK (true);



CREATE POLICY "Permitir acesso total" ON "public"."entradas_mercadoria" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir acesso total a usuários autenticados" ON "public"."cadastro_insumos" USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Permitir acesso total a usuários autenticados" ON "public"."conferencia_roubos_itens" USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Permitir acesso total na producao_realizada" ON "public"."producao_realizada" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir atualizacao para usuarios autenticados" ON "public"."inventario_insumos" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "Permitir atualizacao para usuarios autenticados" ON "public"."movimentacoes_estoque" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "Permitir atualização de categorias para autenticados" ON "public"."onboarding_categories" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir atualização de conclusões para autenticados" ON "public"."onboarding_completions" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir atualização de onboarding para autenticados" ON "public"."onboarding" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir atualização de tópicos para autenticados" ON "public"."onboarding_topics" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir atualização de vouchers para autenticados" ON "public"."Vouchers" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "Permitir atualização em produtos_vale" ON "public"."produtos_vale" FOR UPDATE USING (true);



CREATE POLICY "Permitir atualização para autenticados" ON "public"."lancamentos_financeiros" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "Permitir atualização para usuários autenticados" ON "public"."caixa_dinheiro_lancamentos" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir atualização para usuários autenticados" ON "public"."categorias_financeiras" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "Permitir atualização para usuários autenticados" ON "public"."contas" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "Permitir atualização para usuários autenticados" ON "public"."fim_semana_escala" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir atualização para usuários autenticados" ON "public"."pluggy_conexoes" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir atualização tarefas_lojas" ON "public"."tarefas_lojas" FOR UPDATE USING (true);



CREATE POLICY "Permitir atualização tarefas_lojas_concluidas" ON "public"."tarefas_lojas_concluidas" FOR UPDATE USING (true);



CREATE POLICY "Permitir criação de vouchers para autenticados" ON "public"."Vouchers" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir deleção em produtos_vale" ON "public"."produtos_vale" FOR DELETE USING (true);



CREATE POLICY "Permitir deleção tarefas_lojas" ON "public"."tarefas_lojas" FOR DELETE USING (true);



CREATE POLICY "Permitir deleção tarefas_lojas_concluidas" ON "public"."tarefas_lojas_concluidas" FOR DELETE USING (true);



CREATE POLICY "Permitir edição para usuários logados" ON "public"."Vales" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusao para usuarios autenticados" ON "public"."inventario_insumos" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusao para usuarios autenticados" ON "public"."movimentacoes_estoque" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão de categorias para autenticados" ON "public"."onboarding_categories" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão de conclusões para autenticados" ON "public"."onboarding_completions" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão de onboarding para autenticados" ON "public"."onboarding" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão de tópicos para autenticados" ON "public"."onboarding_topics" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão de vouchers para autenticados" ON "public"."Vouchers" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão para autenticados" ON "public"."lancamentos_financeiros" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão para usuários autenticados" ON "public"."caixa_dinheiro_lancamentos" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão para usuários autenticados" ON "public"."categorias_financeiras" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão para usuários autenticados" ON "public"."contas" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão para usuários autenticados" ON "public"."extrato_transacoes_importadas" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão para usuários autenticados" ON "public"."fim_semana_escala" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão para usuários autenticados" ON "public"."pluggy_conexoes" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir exclusão para usuários logados" ON "public"."Vales" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Permitir insercao para usuarios autenticados" ON "public"."inventario_insumos" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir insercao para usuarios autenticados" ON "public"."movimentacoes_estoque" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção de categorias para autenticados" ON "public"."onboarding_categories" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção de conclusões para autenticados" ON "public"."onboarding_completions" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção de onboarding para autenticados" ON "public"."onboarding" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção de tópicos para autenticados" ON "public"."onboarding_topics" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção e atualização" ON "public"."historico_pagamentos_vt_vr" USING (("auth"."role"() = 'authenticated'::"text")) WITH CHECK (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Permitir inserção em produtos_vale" ON "public"."produtos_vale" FOR INSERT WITH CHECK (true);



CREATE POLICY "Permitir inserção para autenticados" ON "public"."lancamentos_financeiros" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção para usuários autenticados" ON "public"."caixa_dinheiro_lancamentos" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção para usuários autenticados" ON "public"."categorias_financeiras" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção para usuários autenticados" ON "public"."contas" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção para usuários autenticados" ON "public"."extrato_transacoes_importadas" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção para usuários autenticados" ON "public"."fim_semana_escala" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção para usuários autenticados" ON "public"."pluggy_conexoes" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção para usuários logados" ON "public"."Vales" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Permitir inserção tarefas_lojas" ON "public"."tarefas_lojas" FOR INSERT WITH CHECK (true);



CREATE POLICY "Permitir inserção tarefas_lojas_concluidas" ON "public"."tarefas_lojas_concluidas" FOR INSERT WITH CHECK (true);



CREATE POLICY "Permitir leitura de categorias para autenticados" ON "public"."onboarding_categories" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura de conclusões para autenticados" ON "public"."onboarding_completions" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura de onboarding para autenticados" ON "public"."onboarding" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura de produtos_vale" ON "public"."produtos_vale" FOR SELECT USING (true);



CREATE POLICY "Permitir leitura de tópicos para autenticados" ON "public"."onboarding_topics" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura de vouchers para autenticados" ON "public"."Vouchers" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para autenticados" ON "public"."lancamentos_financeiros" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para logados" ON "public"."historico_pagamentos_vt_vr" FOR SELECT USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Permitir leitura para usuarios autenticados" ON "public"."inventario_insumos" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para usuarios autenticados" ON "public"."movimentacoes_estoque" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para usuários autenticados" ON "public"."caixa_dinheiro_lancamentos" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para usuários autenticados" ON "public"."categorias_financeiras" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para usuários autenticados" ON "public"."contas" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para usuários autenticados" ON "public"."extrato_transacoes_importadas" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para usuários autenticados" ON "public"."fim_semana_escala" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para usuários autenticados" ON "public"."pluggy_conexoes" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura para usuários logados" ON "public"."Vales" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Permitir leitura pública" ON "public"."notificacao_lojas" FOR SELECT USING (true);



CREATE POLICY "Permitir leitura tarefas_lojas" ON "public"."tarefas_lojas" FOR SELECT USING (true);



CREATE POLICY "Permitir leitura tarefas_lojas_concluidas" ON "public"."tarefas_lojas_concluidas" FOR SELECT USING (true);



CREATE POLICY "Permitir tudo no historico_crm" ON "public"."historico_crm" USING (true);



CREATE POLICY "Permitir tudo para admin" ON "public"."notificacao_lojas" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Permitir tudo para usuários autenticados" ON "public"."pedidos_food_service" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Só admins cadastram pessoas" ON "public"."profiles" FOR INSERT TO "authenticated" WITH CHECK ("public"."eh_admin"());



CREATE POLICY "Só admins editam pessoas" ON "public"."profiles" FOR UPDATE TO "authenticated" USING ("public"."eh_admin"()) WITH CHECK ("public"."eh_admin"());



CREATE POLICY "Só admins excluem pessoas" ON "public"."profiles" FOR DELETE TO "authenticated" USING ("public"."eh_admin"());



CREATE POLICY "Só admins leem os logs" ON "public"."audit_logs" FOR SELECT TO "authenticated" USING ("public"."eh_admin"());



CREATE POLICY "Todos podem visualizar feriados_globais" ON "public"."feriados_globais" FOR SELECT USING (true);



CREATE POLICY "Usuários podem ver seus próprios feriados trabalhados" ON "public"."feriados_trabalhados" FOR SELECT USING (("auth"."uid"() = "employee_id"));



ALTER TABLE "public"."Vales" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."Vouchers" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."audit_logs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."cadastro_insumos" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."cadastro_produtos" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."caixa_dinheiro_lancamentos" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."cardsahu" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."cardsaltoxv" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."categorias_financeiras" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."clientes_food_service" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."conciliacao_vendas" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."conferencia_roubos_itens" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contas" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contas_fixas" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contas_pagar_receber" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."entradas_mercadoria" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."entrevistas" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."extrato_transacoes_importadas" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."feriados_globais" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."feriados_trabalhados" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ficha_tecnica" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."fim_semana_escala" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."fornecedores" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."frequencia" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."frequencia_backup_20261204" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."historico_colaborador" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."historico_crm" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."historico_pagamentos_vt_vr" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ids_pessoas_usados" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."inventario_insumos" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."lancamentos_financeiros" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."lista_compras_manual" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."lista_compras_manual_itens" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."movimentacoes_estoque" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."notificacao_lojas" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."onboarding" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."onboarding_categories" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."onboarding_completions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."onboarding_topics" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ordem_producao" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."pedidos_food_service" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."pluggy_conexoes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."producao_realizada" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."producao_realizada_historico" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."produtos_vale" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."seguranca_backup_policies" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."tarefas_lojas" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."tarefas_lojas_concluidas" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."transferencias_cubas" ENABLE ROW LEVEL SECURITY;




ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";






ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."caixa_dinheiro_lancamentos";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."cardsahu";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."cardsaltoxv";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."entradas_mercadoria";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."lancamentos_financeiros";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."movimentacoes_estoque";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."onboarding";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."onboarding_categories";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."onboarding_completions";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."onboarding_topics";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."producao_realizada";






GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";









































































































































































































GRANT ALL ON FUNCTION "public"."audit_log_trigger"() TO "anon";
GRANT ALL ON FUNCTION "public"."audit_log_trigger"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."audit_log_trigger"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."concluir_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."concluir_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) TO "anon";
GRANT ALL ON FUNCTION "public"."concluir_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."concluir_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."eh_admin"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."eh_admin"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."eh_admin"() TO "service_role";



GRANT ALL ON FUNCTION "public"."handle_deleted_profile"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_deleted_profile"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_deleted_profile"() TO "service_role";



GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."id_pessoa_livre"("p_short_id" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."id_pessoa_livre"("p_short_id" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."id_pessoa_livre"("p_short_id" "text") TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."profiles" TO "service_role";
GRANT INSERT,DELETE,UPDATE ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("id") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("email") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("name") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("updated_at") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("short_id") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("is_admin") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("controlar_frequencia") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("folgas_fixas") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("ativo") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("data_registro") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("passagens_urbs") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("passagens_metrocard") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("cargo") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("unidade_registrada") ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT("is_lider") ON TABLE "public"."profiles" TO "authenticated";



REVOKE ALL ON FUNCTION "public"."listar_pessoas_admin"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."listar_pessoas_admin"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."listar_pessoas_admin"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."proximo_id_pessoa"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."proximo_id_pessoa"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."proximo_id_pessoa"() TO "service_role";



GRANT ALL ON FUNCTION "public"."registrar_historico_producao_realizada"() TO "anon";
GRANT ALL ON FUNCTION "public"."registrar_historico_producao_realizada"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."registrar_historico_producao_realizada"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."retificar_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."retificar_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) TO "anon";
GRANT ALL ON FUNCTION "public"."retificar_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."retificar_transferencia_cubas"("p_transferencia_id" bigint, "p_cubas_ids" bigint[]) TO "service_role";



GRANT ALL ON FUNCTION "public"."update_total_vales"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_total_vales"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_total_vales"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_user_password"("target_user_id" "uuid", "new_password" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_user_password"("target_user_id" "uuid", "new_password" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_user_password"("target_user_id" "uuid", "new_password" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."validar_id_pessoa"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validar_id_pessoa"() TO "service_role";

































GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."Checklist" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."Checklist" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."Checklist" TO "service_role";



GRANT ALL ON SEQUENCE "public"."Checklist_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."Checklist_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."Checklist_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."Vales" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."Vales" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."Vales" TO "service_role";



GRANT ALL ON SEQUENCE "public"."Vales_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."Vales_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."Vales_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."Vouchers" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."Vouchers" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."Vouchers" TO "service_role";



GRANT ALL ON SEQUENCE "public"."Vouchers_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."Vouchers_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."Vouchers_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."afericao_porcao" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."afericao_porcao" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."afericao_porcao" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."audit_logs" TO "service_role";
GRANT SELECT ON TABLE "public"."audit_logs" TO "authenticated";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cadastro_insumos" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cadastro_insumos" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cadastro_insumos" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cadastro_produtos" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cadastro_produtos" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cadastro_produtos" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."caixa_dinheiro_lancamentos" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."caixa_dinheiro_lancamentos" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."caixa_dinheiro_lancamentos" TO "service_role";



GRANT ALL ON SEQUENCE "public"."caixa_dinheiro_lancamentos_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."caixa_dinheiro_lancamentos_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."caixa_dinheiro_lancamentos_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cardsahu" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cardsahu" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cardsahu" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cardsaltoxv" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cardsaltoxv" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."cardsaltoxv" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."categorias_financeiras" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."categorias_financeiras" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."categorias_financeiras" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."clientes_food_service" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."clientes_food_service" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."clientes_food_service" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."conciliacao_vendas" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."conciliacao_vendas" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."conciliacao_vendas" TO "service_role";



GRANT ALL ON SEQUENCE "public"."conciliacao_vendas_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."conciliacao_vendas_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."conciliacao_vendas_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."conferencia_roubos_informes" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."conferencia_roubos_informes" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."conferencia_roubos_informes" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."conferencia_roubos_itens" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."conferencia_roubos_itens" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."conferencia_roubos_itens" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."contas" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."contas" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."contas" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."contas_fixas" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."contas_fixas" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."contas_fixas" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."contas_pagar_receber" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."contas_pagar_receber" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."contas_pagar_receber" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."entradas_mercadoria" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."entradas_mercadoria" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."entradas_mercadoria" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."entrevistas" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."entrevistas" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."entrevistas" TO "service_role";



GRANT ALL ON SEQUENCE "public"."entrevistas_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."entrevistas_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."entrevistas_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."extrato_transacoes_importadas" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."extrato_transacoes_importadas" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."extrato_transacoes_importadas" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."feriados_globais" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."feriados_globais" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."feriados_globais" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."feriados_trabalhados" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."feriados_trabalhados" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."feriados_trabalhados" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."ficha_tecnica" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."ficha_tecnica" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."ficha_tecnica" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."fim_semana_escala" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."fim_semana_escala" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."fim_semana_escala" TO "service_role";



GRANT ALL ON SEQUENCE "public"."fim_semana_escala_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."fim_semana_escala_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."fim_semana_escala_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."fornecedores" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."fornecedores" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."fornecedores" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."frequencia" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."frequencia" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."frequencia" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."frequencia_backup_20261204" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."frequencia_backup_20261204" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."frequencia_backup_20261204" TO "service_role";



GRANT ALL ON SEQUENCE "public"."frequencia_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."frequencia_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."frequencia_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."historico_colaborador" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."historico_colaborador" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."historico_colaborador" TO "service_role";



GRANT ALL ON SEQUENCE "public"."historico_colaborador_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."historico_colaborador_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."historico_colaborador_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."historico_crm" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."historico_crm" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."historico_crm" TO "service_role";



GRANT ALL ON SEQUENCE "public"."historico_crm_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."historico_crm_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."historico_crm_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."historico_pagamentos_vt_vr" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."historico_pagamentos_vt_vr" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."historico_pagamentos_vt_vr" TO "service_role";



GRANT ALL ON SEQUENCE "public"."historico_pagamentos_vt_vr_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."historico_pagamentos_vt_vr_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."historico_pagamentos_vt_vr_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."ids_pessoas_usados" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."inventario_insumos" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."inventario_insumos" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."inventario_insumos" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."lancamentos_financeiros" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."lancamentos_financeiros" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."lancamentos_financeiros" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."lista_compras_manual" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."lista_compras_manual" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."lista_compras_manual" TO "service_role";



GRANT ALL ON SEQUENCE "public"."lista_compras_manual_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."lista_compras_manual_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."lista_compras_manual_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."lista_compras_manual_itens" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."lista_compras_manual_itens" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."lista_compras_manual_itens" TO "service_role";



GRANT ALL ON SEQUENCE "public"."lista_compras_manual_itens_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."lista_compras_manual_itens_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."lista_compras_manual_itens_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."movimentacoes_estoque" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."movimentacoes_estoque" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."movimentacoes_estoque" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."notificacao_lojas" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."notificacao_lojas" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."notificacao_lojas" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding_categories" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding_categories" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding_categories" TO "service_role";



GRANT ALL ON SEQUENCE "public"."onboarding_categories_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."onboarding_categories_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."onboarding_categories_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding_completions" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding_completions" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding_completions" TO "service_role";



GRANT ALL ON SEQUENCE "public"."onboarding_completions_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."onboarding_completions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."onboarding_completions_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding_topics" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding_topics" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."onboarding_topics" TO "service_role";



GRANT ALL ON SEQUENCE "public"."onboarding_topics_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."onboarding_topics_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."onboarding_topics_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."ordem_producao" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."ordem_producao" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."ordem_producao" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."pedidos_food_service" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."pedidos_food_service" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."pedidos_food_service" TO "service_role";



GRANT ALL ON SEQUENCE "public"."pedidos_food_service_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."pedidos_food_service_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."pedidos_food_service_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."pluggy_conexoes" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."pluggy_conexoes" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."pluggy_conexoes" TO "service_role";



GRANT ALL ON SEQUENCE "public"."pluggy_conexoes_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."pluggy_conexoes_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."pluggy_conexoes_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."producao_realizada" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."producao_realizada" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."producao_realizada" TO "service_role";



GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE ON TABLE "public"."producao_realizada_historico" TO "anon";
GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE ON TABLE "public"."producao_realizada_historico" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."producao_realizada_historico" TO "service_role";



GRANT ALL ON SEQUENCE "public"."producao_realizada_historico_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."producao_realizada_historico_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."producao_realizada_historico_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."producao_realizada_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."producao_realizada_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."producao_realizada_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."produtos_vale" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."produtos_vale" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."produtos_vale" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."salgados_inventory" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."salgados_inventory" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."salgados_inventory" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."seguranca_backup_policies" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."tarefas_lojas" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."tarefas_lojas" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."tarefas_lojas" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."tarefas_lojas_concluidas" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."tarefas_lojas_concluidas" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."tarefas_lojas_concluidas" TO "service_role";



GRANT ALL ON SEQUENCE "public"."tarefas_lojas_concluidas_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."tarefas_lojas_concluidas_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."tarefas_lojas_concluidas_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."tarefas_lojas_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."tarefas_lojas_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."tarefas_lojas_id_seq" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."transferencias_cubas" TO "anon";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."transferencias_cubas" TO "authenticated";
GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."transferencias_cubas" TO "service_role";



GRANT ALL ON SEQUENCE "public"."transferencias_cubas_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."transferencias_cubas_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."transferencias_cubas_id_seq" TO "service_role";









ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT,INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLES TO "service_role";































