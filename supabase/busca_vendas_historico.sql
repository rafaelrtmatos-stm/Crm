-- Busca do Histórico de Pedidos direto no banco (nome, telefone, etiqueta do serviço, nº do pedido e produto).
-- Rode no SQL Editor do Supabase. É seguro rodar de novo (create or replace).
-- Sem este script o app ainda busca por nome, telefone, etiqueta e nº do pedido; só a busca por PRODUTO precisa dele.

create or replace function public.buscar_vendas_historico(
  p_termo text default null,
  p_de timestamptz default null,
  p_ate timestamptz default null,
  p_limite int default 201,
  p_offset int default 0
)
returns setof public.vendas
language sql
stable
security invoker
as $$
  with t as (
    select
      nullif(btrim(coalesce(p_termo, '')), '') as termo,
      '%' || replace(replace(replace(btrim(coalesce(p_termo, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%' as padrao,
      regexp_replace(coalesce(p_termo, ''), '\D', '', 'g') as digitos
  )
  select v.*
  from public.vendas v, t
  where v.deleted_at is null
    and (p_de  is null or v.created_at >= p_de)
    and (p_ate is null or v.created_at <= p_ate)
    and (
      t.termo is null
      or v.customer_name ilike t.padrao
      or v.servico_etiqueta ilike t.padrao
      or v.order_number ilike t.padrao
      or v.id::text ilike t.padrao
      or (length(t.digitos) >= 3
          and regexp_replace(coalesce(v.customer_phone, ''), '\D', '', 'g') like '%' || t.digitos || '%')
      or exists (
        select 1
        from jsonb_array_elements(
          case when jsonb_typeof(v.items) = 'array' then v.items else '[]'::jsonb end
        ) i
        where i->>'name' ilike t.padrao
      )
    )
  order by v.created_at desc, v.id desc
  limit greatest(coalesce(p_limite, 201), 1)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

grant execute on function public.buscar_vendas_historico(text, timestamptz, timestamptz, int, int) to anon, authenticated;

notify pgrst, 'reload schema';
