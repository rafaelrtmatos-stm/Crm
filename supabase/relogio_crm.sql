-- Relógio do CRM: a cada minuto acorda o servidor (POST /api/ai?rota=enviar-agendadas), que envia as
-- mensagens agendadas, retoma bots com espera, faz o acompanhamento de 23h da IA e as regras de etapa.
-- Sem ele, nada disso acontece com o CRM fechado (o servidor da Vercel só roda quando alguém chama).
-- O segredo é lido na hora da tabela cron_secrets (não fica escrito no comando do cron).
create or replace function public.chamar_relogio_crm()
returns bigint language plpgsql security definer set search_path = public as $$
declare
  segredo text;
begin
  select value into segredo from public.cron_secrets where name = 'enviar_agendadas';
  if segredo is null then return null; end if;
  return net.http_post(
    url := 'https://pro.rafaartsgraphics.com.br/api/ai?rota=enviar-agendadas',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', segredo),
    timeout_milliseconds := 25000
  );
end
$$;
revoke all on function public.chamar_relogio_crm() from public, anon, authenticated;

select cron.unschedule('relogio-crm') where exists (select 1 from cron.job where jobname = 'relogio-crm');
select cron.schedule('relogio-crm', '* * * * *', 'select public.chamar_relogio_crm()');
-- Desligar: select cron.unschedule('relogio-crm');
