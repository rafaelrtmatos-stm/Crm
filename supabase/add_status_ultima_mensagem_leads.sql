-- TIQUES NA LISTA (funil, Conversas, popup): status da ÚLTIMA mensagem de cada lead.
--
-- leads.last_message_status  = sent / delivered / read / played (só quando a última foi nossa; null se foi do cliente)
-- leads.last_message_by      = cliente / equipe / ia / bot / sistema (quem mandou a última)
-- leads.last_message_msg_id  = crm_messages.id da última (para o tique "subir" de entregue para lida)
--
-- Mantido por gatilho em crm_messages: vale para TODO caminho de envio (CRM, celular, IA, bots, sistema)
-- sem mexer no código de cada um. A lista lê só o lead (já carregado), sem baixar mensagens.

alter table public.leads
  add column if not exists last_message_status text,
  add column if not exists last_message_by text,
  add column if not exists last_message_msg_id uuid;

create or replace function public.crm_msg_autor(sender text, direcao text)
returns text language sql immutable as $$
  select case
    when direcao = 'incoming' then 'cliente'
    when sender = 'Agente de IA' then 'ia'
    when sender like 'Bot%' then 'bot'
    when sender = 'Sistema' then 'sistema'
    else 'equipe'
  end
$$;

create or replace function public.crm_msg_atualiza_lead_ultima()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if coalesce(new.is_note, false) or new.direction not in ('incoming', 'outgoing') or new.phone is null then
      return new;
    end if;
    update public.leads l set
      last_message_msg_id = new.id,
      last_message_status = case when new.direction = 'outgoing' then coalesce(new.delivery_status, 'sent') else null end,
      last_message_by = public.crm_msg_autor(new.sender_name, new.direction)
    where l.company_id = new.company_id and l.phone = new.phone
      -- só se for a mais nova (mensagem antiga importada não mexe)
      and (l.last_message_at is null or l.last_message_at <= new.created_at + interval '5 seconds');
  elsif tg_op = 'UPDATE' and new.delivery_status is distinct from old.delivery_status then
    update public.leads l set last_message_status = new.delivery_status
    where l.last_message_msg_id = new.id and l.last_message_status is distinct from new.delivery_status;
  end if;
  return new;
end
$$;

drop trigger if exists crm_messages_ultima_no_lead on public.crm_messages;
create trigger crm_messages_ultima_no_lead
  after insert or update of delivery_status on public.crm_messages
  for each row execute function public.crm_msg_atualiza_lead_ultima();

create index if not exists idx_leads_last_message_msg_id on public.leads (last_message_msg_id);

-- Preenche os leads que já existem com a última mensagem de cada um.
update public.leads l set
  last_message_msg_id = m.id,
  last_message_status = case when m.direction = 'outgoing' then coalesce(m.delivery_status, 'sent') else null end,
  last_message_by = public.crm_msg_autor(m.sender_name, m.direction)
from (
  select distinct on (company_id, phone) id, company_id, phone, direction, delivery_status, sender_name
  from public.crm_messages
  where not coalesce(is_note, false) and direction in ('incoming', 'outgoing')
  order by company_id, phone, created_at desc
) m
where m.company_id = l.company_id and m.phone = l.phone;
