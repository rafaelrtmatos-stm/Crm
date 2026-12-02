-- MÍDIAS DO WHATSAPP NO SUPABASE SÓ DE PASSAGEM.
--
-- Para enviar foto/vídeo/PDF pelo CRM, o arquivo sobe para o Storage (whatsapp-media/enviados/...) e a
-- Evolution baixa dali (o servidor da Vercel não aceita arquivos grandes). Depois de enviado, o WhatsApp
-- do cliente e o da loja têm a cópia, e o CRM consegue mostrar a mídia buscando na Evolution
-- (/api/whatsapp-media?messageId=...), como já faz com as recebidas desde 23/09/2026.
--
-- Esta rotina (a cada hora, pg_cron) pega arquivos de enviados/ e rafa-arts/ (as antigas, de antes de
-- 23/09) com mais de 1 hora, que pertencem a uma mensagem JÁ ENVIADA (tem whatsapp_message_id):
--   1. troca o link da mensagem para a Evolution;
--   2. apaga o arquivo do Storage (API do Storage via pg_net).
-- Não mexe em bots/, stickers/, respostas-rapidas/, recibos/ nem em arquivo sem mensagem (ex.: agendada).

-- O Storage só apaga com permissão: liberada SOMENTE para essas duas pastas de passagem.
drop policy if exists "whatsapp-media apagar passagem" on storage.objects;
create policy "whatsapp-media apagar passagem" on storage.objects for delete to public
  using (bucket_id = 'whatsapp-media' and (name like 'enviados/%' or name like 'rafa-arts/%'));

create or replace function public.limpar_midias_enviadas(lote int default 100)
returns int language plpgsql security definer set search_path = public, storage as $$
declare
  r record;
  nomes text[] := '{}';
  chave constant text := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFyZXFvdWV6cmJkdWJmdXRqemtpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODYwMTI3MTIsImV4cCI6MjEwMTU4ODcxMn0.egoOGWkaMN5r0GPpGJvTlHlzGLLiKjQpvnWiKlGHABE';
begin
  for r in
    select o.name, m.whatsapp_message_id as wid
    from storage.objects o
    join lateral (
      select whatsapp_message_id from public.crm_messages m
      where m.media_url like '%/storage/v1/object/public/whatsapp-media/' || o.name
        and m.whatsapp_message_id is not null
      limit 1
    ) m on true
    where o.bucket_id = 'whatsapp-media'
      and (o.name like 'enviados/%' or o.name like 'rafa-arts/%')
      and o.created_at < now() - interval '1 hour'
    order by o.created_at
    limit lote
  loop
    update public.crm_messages
      set media_url = '/api/whatsapp-media?messageId=' || r.wid
      where media_url like '%/storage/v1/object/public/whatsapp-media/' || r.name;
    nomes := nomes || r.name;
  end loop;
  if coalesce(array_length(nomes, 1), 0) > 0 then
    perform net.http_delete(
      url := 'https://areqouezrbdubfutjzki.supabase.co/storage/v1/object/whatsapp-media',
      headers := jsonb_build_object('apikey', chave, 'Authorization', 'Bearer ' || chave, 'Content-Type', 'application/json'),
      body := jsonb_build_object('prefixes', to_jsonb(nomes)),
      timeout_milliseconds := 30000
    );
  end if;
  return coalesce(array_length(nomes, 1), 0);
end
$$;
revoke all on function public.limpar_midias_enviadas(int) from public, anon, authenticated;

select cron.unschedule('limpar-midias-enviadas') where exists (select 1 from cron.job where jobname = 'limpar-midias-enviadas');
select cron.schedule('limpar-midias-enviadas', '17 * * * *', 'select public.limpar_midias_enviadas(200)');
