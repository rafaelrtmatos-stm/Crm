// Google Agenda — cria o evento de um agendamento pedido pelo Robozinho.
// Roda no navegador, no clique do atendente (mesmo login Google por popup usado em googleContacts.ts),
// porque o CRM não guarda credencial Google no servidor.
import { auth } from '../firebase';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';

const SCOPE_CALENDAR = 'https://www.googleapis.com/auth/calendar.events';
let tokenAgenda: string | null = null;

async function obterToken(forcar = false): Promise<string> {
  if (tokenAgenda && !forcar) return tokenAgenda;
  const provider = new GoogleAuthProvider();
  provider.addScope(SCOPE_CALENDAR);
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) throw new Error('Não foi possível acessar a Google Agenda.');
  tokenAgenda = credential.accessToken;
  return tokenAgenda;
}

export async function criarEventoAgenda(ev: { titulo: string; descricao?: string; inicio: Date; duracaoMin: number; local?: string }): Promise<string> {
  const corpo = {
    summary: ev.titulo,
    description: ev.descricao || '',
    location: ev.local || undefined,
    start: { dateTime: ev.inicio.toISOString() },
    end: { dateTime: new Date(ev.inicio.getTime() + ev.duracaoMin * 60000).toISOString() },
  };
  const enviar = (token: string) => fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  let resp = await enviar(await obterToken());
  if (resp.status === 401) resp = await enviar(await obterToken(true)); // token vencido: pede de novo
  const dados = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(dados?.error?.message || 'A Google Agenda recusou o evento.');
  return dados.id as string;
}
