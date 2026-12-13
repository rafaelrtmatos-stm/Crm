-- Destinação própria do adicional do feriado trabalhado (Pagar | Banco de horas).
-- NULL = não definida: o adicional do feriado segue a mesma escolha das horas extras (destinacao_extra), como era antes.
-- Só adiciona a coluna; não apaga nem altera nenhum dado existente. Pode rodar mais de uma vez.
alter table ponto_funcionarios add column if not exists destinacao_feriado text;
alter table ponto_funcionarios drop constraint if exists ponto_funcionarios_destinacao_feriado_chk;
alter table ponto_funcionarios add constraint ponto_funcionarios_destinacao_feriado_chk
  check (destinacao_feriado is null or destinacao_feriado in ('pagar','folga'));

NOTIFY pgrst, 'reload schema';
