-- Rode no SQL Editor do Supabase. Idempotente.
-- Faz a escolha "Pagar / Banco de horas" (ponto_funcionarios.destinacao_extra) chegar em tempo real no celular do colaborador.
DO $$
BEGIN
  IF to_regclass('public.ponto_funcionarios') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'ponto_funcionarios') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE ponto_funcionarios;
  END IF;
END $$;
