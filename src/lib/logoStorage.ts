// Logos da empresa: ficam no Storage (arquivo com cache longo), e a tabela `configuracoes` guarda so a URL.
// Antes era base64 (ate ~1 MB por logo) DENTRO da linha da tabela -- e essa linha era baixada por todo aparelho
// ao abrir o CRM e reenviada pelo Realtime a cada alteracao em `configuracoes`, pesando no egress do Supabase.
import { supabase } from '../supabase';

export type VarianteLogo = 'light' | 'dark';
const COLUNA: Record<VarianteLogo, 'logo_light_url' | 'logo_dark_url'> = { light: 'logo_light_url', dark: 'logo_dark_url' };

const extDoMime = (mime: string) => (mime.includes('png') ? 'png' : mime.includes('svg') ? 'svg' : mime.includes('webp') ? 'webp' : 'jpg');

/** Sobe a logo para o Storage e devolve a URL publica (ou null se falhar). */
export async function subirLogo(arquivo: Blob, variante: VarianteLogo): Promise<string | null> {
  try {
    const mime = arquivo.type || 'image/png';
    const caminho = `logos/${variante}-${Date.now()}.${extDoMime(mime)}`;
    const { error } = await supabase.storage.from('whatsapp-media').upload(caminho, arquivo, { cacheControl: '31536000', contentType: mime, upsert: false });
    if (error) return null;
    return supabase.storage.from('whatsapp-media').getPublicUrl(caminho).data?.publicUrl || null;
  } catch { return null; }
}

let migrando = false;
/**
 * Se alguma logo ainda estiver salva como base64 (data:), sobe para o Storage e troca na tabela pela URL.
 * Roda em segundo plano; se algo falhar, mantem o base64 como esta (nada quebra). Devolve true se migrou alguma.
 */
export async function migrarLogosBase64(atuais: { light?: string | null; dark?: string | null }): Promise<boolean> {
  if (migrando) return false;
  const pendentes = (['light', 'dark'] as VarianteLogo[]).filter(v => (atuais[v] || '').startsWith('data:'));
  if (!pendentes.length) return false;
  migrando = true;
  try {
    const novos: Record<string, string> = {};
    for (const v of pendentes) {
      const blob = await (await fetch(atuais[v] as string)).blob();
      const url = await subirLogo(blob, v);
      if (url) novos[COLUNA[v]] = url;
    }
    if (!Object.keys(novos).length) return false;
    const { error } = await supabase.from('configuracoes').update({ ...novos, updated_at: new Date().toISOString() }).eq('company_id', 'rafa-arts');
    return !error;
  } catch { return false; } finally { migrando = false; }
}
