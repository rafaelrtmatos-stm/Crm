import React,{useEffect,useMemo,useState}from'react';
import{supabase}from'../../supabase';
import{formatCurrency}from'../utils/storage';
import{getWorkWeekBounds,getDescontosValesBounds}from'../utils/caixaSemanalStorage';
import{diaEspecial,diasEspeciaisDoAno,diasEntre,ehFeriado}from'../../lib/feriados';
import{PontoJornada,PontoRegistro,limitarInicioPonto,PONTO_DATA_INICIO,fmtHM,hhmm,hojeStr,jornadaDoDia,minutosPrevistos,somarDias}from'../../lib/pontoCalc';
import{analisarSemanaPonto,calcularSalarioPonto,minutosDiferencaSemanaBanco,normalizarDestinacao,normalizarDestinacaoFeriado,lerDestinacaoLocal,setDestinacaoExtras}from'../utils/salarioPonto';
import{Clock3,CalendarDays,WalletCards,Coffee,ChevronLeft,ChevronRight,Pencil,LogIn,LogOut,Utensils,Undo2,Check,XCircle,AlertTriangle,Layers,Minus}from'lucide-react';
import{BancoHorasLancamentos}from'../../components/ponto/BancoHorasLancamentos';
import{RegistroModal}from'../../components/ponto/PontoModals';
import{salvarRegistroPonto}from'../../lib/pontoRegistroSalvar';
import{buscarDecisaoDsr,buscarUltimaAlteracaoDsr,salvarDecisaoDsr}from'../../lib/pontoDsr';
import{showAlert}from'../../lib/notify';
import{useRealtimeReload}from'../../lib/useRealtimeReload';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

const DsrControle:React.FC<{faltas:string[];desconta:boolean;automatico:boolean;valor:number;info:{alterado_por:string|null;alterado_em:string}|null;salvando:boolean;onChange:(v:boolean)=>void}>=({faltas,desconta,automatico,valor,info,salvando,onChange})=>(
  <div className={'rounded-xl border px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 '+(desconta?'border-rose-500/30 bg-rose-500/10':'border-[var(--border-color)] bg-[var(--bg-card-sec)]')}>
    <div className="text-xs">
      <b className={desconta?'text-rose-400':'text-[var(--text-main)]'}>DSR da semana: {desconta?`descontar ${formatCurrency(valor)}`:'não descontar'}</b>
      <span className="block text-[10px] text-[var(--text-muted)]">
        Referente a: {faltas.join(' · ')} — desconto aplicado uma única vez na semana{automatico?' · automático':''}
        {info?` · alterado${info.alterado_por?` por ${info.alterado_por}`:''} em ${new Date(info.alterado_em).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})}`:''}
      </span>
    </div>
    <div className="flex gap-1 shrink-0">
        {([true,false] as const).map(v=>(
          <button key={String(v)} type="button" disabled={salvando} onClick={()=>desconta!==v&&onChange(v)} className={'px-3 py-1 rounded-lg text-xs font-bold border transition-all '+(salvando?'opacity-60 cursor-wait ':'cursor-pointer ')+(desconta===v?'bg-[var(--accent-red)] border-[var(--accent-red)] text-white':'bg-[var(--bg-card)] border-[var(--border-color)] text-[var(--text-muted)]')}>{v?'Descontar DSR':'Não descontar'}</button>
        ))}
    </div>
  </div>
);

export const MeuPontoView:React.FC<{colaboradorId:string;nome:string;salarioBase:number;canEdit?:boolean;alteradoPor?:string}>=({colaboradorId,nome,salarioBase,canEdit=false,alteradoPor})=>{
 const[func,setFunc]=useState<any>(null);
 const[registros,setRegistros]=useState<PontoRegistro[]>([]);
 const[jornadas,setJornadas]=useState<PontoJornada[]>([]);
 const[banco,setBanco]=useState<any[]>([]);
 const[loading,setLoading]=useState(true);
 const[editReg,setEditReg]=useState<{funcionario_id:string;data:string;reg:PontoRegistro|null}|null>(null);
 const[reloadKey,setReloadKey]=useState(0);
 // Tempo real: batidas, banco de horas e decisão do DSR (de outro admin/aba) atualizam a semana na hora.
 const rtTick=useRealtimeReload(['ponto_funcionarios','ponto_registros','ponto_banco_horas','ponto_dsr_semanal','ponto_jornadas']);
 // Decisão do DSR da semana exibida: true/false salvo no Supabase; null = automático (sem decisão salva).
 const[dsrDecisao,setDsrDecisao]=useState<boolean|null>(null);
 const[dsrInfo,setDsrInfo]=useState<{alterado_por:string|null;alterado_em:string}|null>(null);
 const[dsrSalvando,setDsrSalvando]=useState(false);

 // Semana de pagamento do ponto: sempre o ciclo anterior ao exibido (ex.: ciclo 17/10 a 23/10, inclusive no sábado 24/10 -> ponto de 10/10 a 16/10).
 const pagamentoOffset=-1;
 const[weekOffset,setWeekOffset]=useState<number>(pagamentoOffset);
 // Vem do banco (ponto_funcionarios.destinacao_extra): o que o admin escolhe aparece igual no celular do colaborador.
 const [destinacaoExtra, setDestinacaoExtra] = useState<'pagar' | 'folga'>('pagar');
 const handleSetDestinacao = async (val: 'pagar' | 'folga') => {
   if (!canEdit || !func) return;
   const anterior = destinacaoExtra;
   setDestinacaoExtra(val);
   setDestinacaoExtras(colaboradorId, val);
   const { error } = await supabase.from('ponto_funcionarios').update({ destinacao_extra: val }).eq('id', func.id);
   if (error) {
     setDestinacaoExtra(anterior);
     setDestinacaoExtras(colaboradorId, anterior);
     showAlert(`Erro ao salvar a destinação das horas extras: ${error.message}`);
   }
 };

 // Destinação só do adicional do feriado trabalhado. null = segue as horas extras (ponto_funcionarios.destinacao_feriado).
 const [destinacaoFeriado, setDestinacaoFeriado] = useState<'pagar' | 'folga' | null>(null);
 const handleSetDestinacaoFeriado = async (val: 'pagar' | 'folga' | null) => {
   if (!canEdit || !func) return;
   const anterior = destinacaoFeriado;
   setDestinacaoFeriado(val);
   const { error } = await supabase.from('ponto_funcionarios').update({ destinacao_feriado: val }).eq('id', func.id);
   if (error) {
     setDestinacaoFeriado(anterior);
     showAlert(`Erro ao salvar a destinação do feriado: ${error.message}. Rode o SQL add_destinacao_feriado_ponto_funcionarios.sql no Supabase.`);
   }
 };

 const bounds=useMemo(()=>getWorkWeekBounds(weekOffset),[weekOffset]);

 // Recarrega só o banco de horas depois de lançar/editar/apagar horas (o saldo do card é recalculado).
 const recarregarBanco=async()=>{
   if(!func)return;
   const{data}=await supabase.from('ponto_banco_horas').select('*').eq('funcionario_id',func.id);
   setBanco(data||[]);
 };

 useEffect(()=>{
   let ok=true;
   (async()=>{
     // destinacao_feriado só existe depois do SQL novo; sem ela, cai no select antigo e o feriado segue as extras.
     let{data:f,error:fErr}=await supabase.from('ponto_funcionarios').select('id,numero_relogio,tolerancia_minutos,destinacao_extra,destinacao_feriado').eq('colaborador_id',colaboradorId).eq('ativo',true).maybeSingle();
     if(fErr){
       const r2=await supabase.from('ponto_funcionarios').select('id,numero_relogio,tolerancia_minutos,destinacao_extra').eq('colaborador_id',colaboradorId).eq('ativo',true).maybeSingle();
       f=r2.data as any;
     }
     if(!ok)return;
     setFunc(f||null);
     if(f){
       let dest=normalizarDestinacao(f.destinacao_extra);
       // Migração única: admin que já tinha 'banco de horas' salvo só neste navegador passa a gravar no banco.
       if(canEdit&&dest==='pagar'&&lerDestinacaoLocal(colaboradorId)==='folga'){
         dest='folga';
         await supabase.from('ponto_funcionarios').update({destinacao_extra:'folga'}).eq('id',f.id);
       }
       if(ok){setDestinacaoExtra(dest);setDestinacaoFeriado(normalizarDestinacaoFeriado((f as any).destinacao_feriado));}
     }
     if(f){
       const [rRes,jRes,bRes,dsrDec,dsrAlt]=await Promise.all([
         supabase.from('ponto_registros').select('*').eq('funcionario_id',f.id).gte('data',limitarInicioPonto(bounds.start)).lte('data',bounds.end),
         supabase.from('ponto_jornadas').select('*').eq('funcionario_id',f.id),
         supabase.from('ponto_banco_horas').select('*').eq('funcionario_id',f.id),
         buscarDecisaoDsr(f.id,bounds.start),
         buscarUltimaAlteracaoDsr(f.id,bounds.start)
       ]);
       if(ok){
         setDsrDecisao(dsrDec);
         setDsrInfo(dsrDec===null?null:dsrAlt);
         setRegistros(rRes.data||[]);
         setJornadas(jRes.data||[]);
         setBanco(bRes.data||[]);
       }
     }
     setLoading(false);
   })();
   return()=>{ok=false};
 },[colaboradorId,bounds.start,bounds.end,reloadKey,rtTick]);

 // Admin corrige as batidas do dia (mesma gravação do Registro de Ponto no Controle de Ponto) e recarrega a semana.
 const salvarRegistro=async(fid:string,data:string,h:Partial<PontoRegistro>)=>{
   const{error}=await salvarRegistroPonto(fid,data,h);
   if(error){showAlert(`Erro ao salvar registro de ponto: ${error.message}`);return;}
   setEditReg(null);
   setReloadKey(k=>k+1);
   showAlert('Registro de ponto salvo com sucesso.');
 };

 // Ativa/desativa o desconto do DSR SÓ desta semana (funcionário + sábado do ciclo) e persiste no Supabase.
 const alterarDsr=async(desconta:boolean)=>{
   if(!func||dsrSalvando)return;
   const anterior=dsrDecisao,infoAnterior=dsrInfo;
   setDsrSalvando(true);
   setDsrDecisao(desconta);
   const{error}=await salvarDecisaoDsr(func.id,bounds.start,desconta,alteradoPor||null);
   setDsrSalvando(false);
   if(error){setDsrDecisao(anterior);setDsrInfo(infoAnterior);showAlert(`Erro ao salvar o DSR da semana: ${error.message}`);return;}
   setDsrInfo({alterado_por:alteradoPor||null,alterado_em:new Date().toISOString()});
 };

 const semana=useMemo(()=>analisarSemanaPonto(bounds.start,registros,jornadas,func?.tolerancia_minutos??10,hojeStr()),[bounds.start,registros,jornadas,func]);

  const hoje = hojeStr();
  const horas=semana.reduce((s,d)=>s+d.a.trabalhados,0);
 const prev=semana.reduce((s,d)=>s+minutosPrevistos(d.j),0);

 // Saldo do banco (em tela): com destinação 'pagar' as extras já saem no salário e NÃO entram no banco.
 const diferencaSemana=minutosDiferencaSemanaBanco(semana.map(d=>d.dia),destinacaoExtra,func?.tolerancia_minutos??10,hoje,destinacaoFeriado);
 const saldoBancoRegistrado=banco.filter(m=>m.minutos<0||!m.validade||m.validade>=hoje).reduce((s,m)=>s+m.minutos,0);
 const saldoTotal=saldoBancoRegistrado+diferencaSemana;
 
 const esp=diaEspecial(hojeStr());
 const anoSelecao=Number(bounds.start.slice(0,4));
 const mesSelecao=Number(bounds.start.slice(5,7));
 const anoFim=Number(bounds.end.slice(0,4));
 const mesFim=Number(bounds.end.slice(5,7));
 const feriadosMes=useMemo(()=>{
   const meses=new Set([anoSelecao+'-'+mesSelecao,anoFim+'-'+mesFim]);
   return [...new Set([anoSelecao,anoFim])].flatMap(a=>diasEspeciaisDoAno(a)).filter(d=>meses.has(Number(d.data.slice(0,4))+'-'+Number(d.data.slice(5,7))));
 },[anoSelecao,mesSelecao,anoFim,mesFim]);

 // Resumo salarial: mesma fonte de cálculo do Meu Salário, Dashboard e Caixa (salarioPonto.ts).
 const sal=calcularSalarioPonto({salarioMensal:salarioBase,tolerancia:func?.tolerancia_minutos??10,dias:semana.map(d=>d.dia),destinacao:destinacaoExtra,destinacaoFeriado,descontarDSR:dsrDecisao});
 const extras=sal.extras;
 const pagaExtras=sal.pagaExtras;
 const pagaFeriado=sal.pagaFeriado;
 const salarioHorasTrabalhadas=sal.salarioHorasTrabalhadas;
 const descontoDSR=sal.descontoDSR;
 const valorFeriadosPago=sal.valorFeriadosPago;
 const valorExtrasPago=sal.valorExtrasPago;
 const totalSemana=sal.base;

 // O controle do DSR fica logo acima do primeiro dia com falta injustificada (inteira ou só um período) da semana.
 const primeiroDiaFalta=semana.find(d=>d.dia.falta||!!d.dia.faltaParcial)?.data;

 const faltasDescricao=semana.filter(d=>d.dia.falta||!!d.dia.faltaParcial).map(d=>new Date(d.data+'T12:00:00').toLocaleDateString('pt-BR',{weekday:'short',day:'2-digit',month:'2-digit'})+(d.dia.faltaParcial?` (${d.dia.faltaParcial==='manha'?'manhã':'tarde'})`:' (dia inteiro)'));

 const card='bg-[var(--bg-card)] border border-[var(--border-color)] rounded-2xl p-3 sm:p-4 shadow-sm min-w-0';
 if(loading)return <div className="p-8 text-center text-sm text-[var(--text-muted)]">Carregando Meu Ponto...</div>;
 if(!func)return <div className={card}><h2 className="text-lg font-black">Meu Ponto</h2><p className="text-sm text-[var(--text-muted)] mt-2">Seu cadastro ainda não está vinculado ao ponto eletrônico.</p></div>;

 const formatLabelData=(d:string)=>{
   const p=d.split('-');
   return `${p[2]}/${p[1]}`;
 };

 return <div className="space-y-5">
  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
    <div>
      <h2 className="text-2xl font-black">Meu Ponto</h2>
      <p className="text-sm text-[var(--text-muted)] mt-1">{nome} · acompanhamento individual da jornada</p>
    </div>

    {/* Navegação entre Semanas */}
    <div className="flex flex-wrap items-center justify-between gap-1 bg-[var(--bg-card)] p-1 rounded-2xl border border-[var(--border-color)] shadow-sm">
      <button
        type="button"
        onClick={()=>setWeekOffset(v=>v-1)}
        disabled={bounds.start<=PONTO_DATA_INICIO}
        className="flex items-center gap-1 shrink-0 whitespace-nowrap px-2 sm:px-3 py-1.5 rounded-xl bg-[var(--bg-card-sec)] hover:bg-[var(--border-color)] text-[var(--text-main)] text-xs font-bold transition-all cursor-pointer"
        title="Semana anterior"
      >
        <ChevronLeft className="w-4 h-4 text-[var(--accent-red)]"/>
        <span>Anterior</span>
      </button>

      <div className="px-1 sm:px-3 py-1 text-center flex-1 min-w-[8.5rem] order-first sm:order-none basis-full sm:basis-auto">
        <span className="text-xs font-black font-mono text-[var(--text-main)] block">
          {formatLabelData(bounds.start)} a {formatLabelData(bounds.end)}
        </span>
        <span className={`text-[10px] font-black uppercase tracking-wider block ${weekOffset === pagamentoOffset ? 'text-amber-400' : weekOffset === 0 ? 'text-emerald-400' : 'text-[var(--text-muted)]'}`}>
          {weekOffset === pagamentoOffset ? '◀ Semana Passada (Pagamento)' : weekOffset === 0 ? '● Semana Atual' : `${Math.abs(weekOffset)} semanas atrás`}
        </span>
      </div>

      <button
        type="button"
        onClick={()=>setWeekOffset(v=>v+1)}
        className="flex items-center gap-1 shrink-0 whitespace-nowrap px-2 sm:px-3 py-1.5 rounded-xl bg-[var(--bg-card-sec)] hover:bg-[var(--border-color)] text-[var(--text-main)] text-xs font-bold transition-all cursor-pointer"
        title="Próxima semana"
      >
        <span>Próxima</span>
        <ChevronRight className="w-4 h-4 text-[var(--accent-red)]"/>
      </button>
    </div>
  </div>

  {esp&&<div className={'rounded-2xl border p-4 text-sm '+(esp.tipo==='feriado'?'bg-amber-500/10 border-amber-500/30 text-amber-200':'bg-sky-500/10 border-sky-500/30 text-sky-200')}><b>{esp.tipo==='feriado'?'Hoje é feriado':'Hoje é ponto facultativo'}: {esp.nome}.</b> {esp.tipo==='feriado'?'Se trabalhar hoje, as horas trabalhadas valem o dobro (em dinheiro ou no banco de horas). Se não vier, o dia é abonado e não desconta.':(esp.apartirDe?'Ponto facultativo a partir das '+esp.apartirDe.replace(':00','h')+'; antes disso o expediente é normal. Não é feriado: sem dobra.':'Ponto facultativo não é feriado oficial; ausência sem acordo pode gerar falta.')}</div>}
  
  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
    <div className={card}><Clock3 className="w-5 h-5 mb-3 text-[var(--accent-red)]"/><b className="text-lg sm:text-2xl whitespace-nowrap">{fmtHM(horas)}</b><p className="text-xs text-[var(--text-muted)]">Horas na semana</p></div>
    <div className={card}><CalendarDays className="w-5 h-5 mb-3 text-[var(--accent-red)]"/><b className="text-lg sm:text-2xl whitespace-nowrap">{fmtHM(prev)}</b><p className="text-xs text-[var(--text-muted)]">Meta prevista</p></div>
    <div className={card}><WalletCards className="w-5 h-5 mb-3 text-[var(--accent-red)]"/><b className={`text-lg sm:text-2xl whitespace-nowrap ${saldoTotal < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>{saldoTotal > 0 ? '+' : ''}{fmtHM(saldoTotal)}</b><p className="text-xs text-[var(--text-muted)]">Banco de horas</p></div>
    <div className={card}><Coffee className="w-5 h-5 mb-3 text-[var(--accent-red)]"/><b className="text-base sm:text-xl">{weekOffset === 0 ? 'Semana Atual' : 'Histórico'}</b><p className="text-xs text-[var(--text-muted)]">Período selecionado</p></div>
  </div>

  {canEdit&&(
    <div className={card}>
      <BancoHorasLancamentos funcionarioId={func.id} onChanged={recarregarBanco}/>
    </div>
  )}

  {salarioBase>0&&(
    <div className={card}>
      <h3 className="font-black mb-3 text-emerald-400">Resumo Salarial da Semana</h3>
      <div className="space-y-2 text-sm">
        <div className="flex justify-between">
          <span className="text-[var(--text-muted)]">Proporcional às horas trabalhadas ({fmtHM(horas)}):</span>
          <b className="text-[var(--text-main)]">{formatCurrency(salarioHorasTrabalhadas)}</b>
        </div>
        {sal.dsrDesconta && (
          <div className="flex justify-between">
            <span className="text-rose-400">Desconto DSR (Folga perdida por falta):</span>
            <b className="text-rose-400">-{formatCurrency(descontoDSR)}</b>
          </div>
        )}
        {sal.dsrAplicavel && !sal.dsrDesconta && (
          <div className="flex justify-between">
            <span className="text-[var(--text-muted)]">DSR da semana mantido (falta registrada, sem desconto):</span>
            <b className="text-[var(--text-muted)]">{formatCurrency(0)}</b>
          </div>
        )}
        {extras.feriadosAbonados>0&&(
          <div className="flex justify-between">
            <span className="text-amber-400">Feriado abonado ({extras.feriadosAbonados}×, sem desconto):</span>
            <b className="text-amber-400">{formatCurrency(extras.valorAbonos)}</b>
          </div>
        )}
        {extras.feriadosTrabalhados>0&&(
          <div className="flex justify-between">
            <span className="text-amber-400">Feriado trabalhado ({extras.feriadosTrabalhados}×, adicional do dobro{pagaFeriado?'':' → banco de horas'}) ({fmtHM(extras.minutosFeriadoAdicional)}):</span>
            <b className="text-amber-400">{formatCurrency(valorFeriadosPago)}</b>
          </div>
        )}
        {extras.minutosExtra>0&&(
          <div className="flex justify-between">
            <span className="text-sky-400">Horas extras ({fmtHM(extras.minutosExtra)}){pagaExtras?'':' → banco de horas'}:</span>
            <b className="text-sky-400">{formatCurrency(valorExtrasPago)}</b>
          </div>
        )}
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-xs text-[var(--text-muted)]">Horas extras:</span>
          {canEdit ? (
            <div className="flex gap-1">
              {(['pagar','folga'] as const).map(v=>(
                <button key={v} type="button" onClick={()=>handleSetDestinacao(v)} className={'px-3 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer '+(destinacaoExtra===v?'bg-[var(--accent-red)] border-[var(--accent-red)] text-white':'bg-[var(--bg-card-sec)] border-[var(--border-color)] text-[var(--text-muted)]')}>{v==='pagar'?'Pagar':'Banco de horas'}</button>
              ))}
            </div>
          ) : (
            <span className="text-xs text-[var(--text-muted)]">{destinacaoExtra==='pagar'?'Pagamento':'Banco de horas (definido pelo administrador)'}</span>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-xs text-[var(--text-muted)]">Adicional do feriado trabalhado:</span>
          {canEdit ? (
            <div className="flex gap-1">
              {([['igual',null,'Igual às extras'],['pagar','pagar','Pagar'],['folga','folga','Banco de horas']] as const).map(([k,v,rot])=>(
                <button key={k} type="button" onClick={()=>handleSetDestinacaoFeriado(v)} className={'px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer '+(destinacaoFeriado===v?'bg-[var(--accent-red)] border-[var(--accent-red)] text-white':'bg-[var(--bg-card-sec)] border-[var(--border-color)] text-[var(--text-muted)]')}>{rot}</button>
              ))}
            </div>
          ) : (
            <span className="text-xs text-[var(--text-muted)]">{pagaFeriado?'Pagamento':'Banco de horas (definido pelo administrador)'}</span>
          )}
        </div>
        <div className="pt-2 border-t border-[var(--border-color)] flex justify-between text-base font-black">
          <span className="text-[var(--text-main)]">Total a Receber na Semana:</span>
          <span className="text-emerald-400">{formatCurrency(totalSemana)}</span>
        </div>
      </div>
    </div>
  )}

  <div className={card}>
    <div className="flex flex-col gap-2.5 mb-4">
      <h3 className="flex items-center gap-2 font-black text-sm sm:text-base uppercase tracking-wide text-[var(--text-main)]">
        <CalendarDays className="w-5 h-5 shrink-0"/>
        <span className="truncate">Jornada ({formatLabelData(bounds.start)} a {formatLabelData(bounds.end)})</span>
      </h3>
      <div className="flex items-center justify-center gap-2 rounded-xl px-3 py-2 font-bold text-sm sm:text-base border bg-emerald-950/40 border-emerald-500/50 text-emerald-300 claro:bg-emerald-100 claro:border-emerald-200 claro:text-emerald-800">
        <Clock3 className="w-4 h-4 shrink-0"/>
        <span>Total: {fmtHM(horas)} <span className="opacity-60 mx-1">/</span> Meta: {fmtHM(prev)}</span>
      </div>
    </div>

    {/* Lista de dias da semana em cards organizados (sem precisar rolar pro lado no mobile) */}
    <div className="space-y-3">
      {semana.map(d => {
        const prevDia = minutosPrevistos(d.j);
        const isFer = ehFeriado(d.data);
        // Feriado já está cumprido (indo ou não): nunca fica com saldo negativo, só pode sobrar crédito.
        const saldoDia = isFer ? Math.max(0, d.a.trabalhados - prevDia) : d.a.trabalhados - prevDia;
        const isTrabalha = d.j?.trabalha;
        const dow = new Date(d.data + 'T12:00:00').getDay();
        const dataFmt = new Date(d.data + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
        
        // Domingo não aparece (folga), a não ser que tenha registro de ponto nele
        if (dow === 0 && !d.r?.entrada && !d.r?.saida) {
          return canEdit && d.data === primeiroDiaFalta ? (
            <div key={d.data} className="mb-2">
              <DsrControle faltas={faltasDescricao} desconta={sal.dsrDesconta} automatico={dsrDecisao===null} valor={descontoDSR} info={dsrInfo} podeEditar={canEdit} salvando={dsrSalvando} onChange={alterarDsr}/>
            </div>
          ) : null;
        }
        const especial = diaEspecial(d.data);
        // Dia que cobra os registros: dia de trabalho que já passou (hoje ainda está em andamento) e não é feriado sem trabalho
        const ehHoje = d.data === hojeStr();
        const diaCobrado = !!isTrabalha && d.data < hojeStr() && !isFer && !(especial && d.a.trabalhados === 0);
        // Jornada sem intervalo (ex.: sábado meio período): Almoço/Retorno não são cobrados nem mostrados
        const temIntervalo = !!(d.j?.inicio_intervalo || d.r?.inicio_intervalo || d.r?.fim_intervalo);
        const linhas = [
          { rotulo: 'Entrada', Icone: LogIn, valor: d.r?.entrada },
          ...(temIntervalo ? [
            { rotulo: 'Almoço', Icone: Utensils, valor: d.r?.inicio_intervalo },
            { rotulo: 'Retorno', Icone: Undo2, valor: d.r?.fim_intervalo },
          ] : []),
          { rotulo: 'Saída', Icone: LogOut, valor: d.r?.saida },
        ];
        const temPendente = diaCobrado && linhas.some(l => !l.valor);
        // Status do dia (texto + cor da etiqueta)
        const statusDia: { texto: string; cor: 'ok' | 'ruim' | 'aviso' | 'neutro' } = (() => {
          if (dow === 0 && sal.dsrDesconta) return { texto: 'Folga perdida (DSR)', cor: 'ruim' };
          if (d.dia.faltaParcial) return { texto: `Falta parcial (${d.dia.faltaParcial === 'manha' ? 'manhã' : 'tarde'})`, cor: 'ruim' };
          if (d.dia.falta) return { texto: 'Falta injustificada', cor: 'ruim' };
          if (especial) return d.a.trabalhados === 0
            ? { texto: `${especial.tipo === 'feriado' ? 'Feriado' : 'Facultativo'} · ${especial.nome}`, cor: 'aviso' }
            : { texto: `${especial.tipo === 'feriado' ? 'Feriado (dobro)' : 'Facultativo'}`, cor: 'ok' };
          const st = String(d.a.status || '');
          if (st === 'atrasado') return { texto: 'Atrasado', cor: 'ruim' };
          if (st === 'incompleto' || temPendente) return { texto: 'Incompleto', cor: 'ruim' };
          if (st === 'ausente') return { texto: 'Ausente', cor: 'ruim' };
          if (st === 'folga' || !isTrabalha) return { texto: 'Folga', cor: 'neutro' };
          if (ehHoje || st === 'aguardando') return { texto: ehHoje ? 'Hoje · em andamento' : 'A registrar', cor: 'neutro' };
          if (saldoDia < -10) return { texto: 'Horas a menos', cor: 'aviso' };
          return { texto: 'Em dia', cor: 'ok' };
        })();
        const pilula = {
          ok: 'bg-emerald-900/60 border-emerald-500/50 text-emerald-200 claro:bg-emerald-100 claro:border-emerald-200 claro:text-emerald-800',
          ruim: 'bg-rose-900/60 border-rose-500/50 text-rose-200 claro:bg-rose-100 claro:border-rose-200 claro:text-rose-700',
          aviso: 'bg-amber-900/50 border-amber-500/40 text-amber-200 claro:bg-amber-100 claro:border-amber-200 claro:text-amber-800',
          neutro: 'bg-white/5 border-white/10 text-white/50 claro:bg-slate-100 claro:border-slate-200 claro:text-slate-500',
        };
        const [diaSemana, diaMes] = dataFmt.replace('.', '').split(',').map(x => x.trim());

        return (
          <React.Fragment key={d.data}>
            {canEdit && d.data === primeiroDiaFalta && (
              <div className="mb-2">
                <DsrControle faltas={faltasDescricao} desconta={sal.dsrDesconta} automatico={dsrDecisao===null} valor={descontoDSR} info={dsrInfo} podeEditar={canEdit} salvando={dsrSalvando} onChange={alterarDsr}/>
              </div>
            )}

            <div className="rounded-2xl border p-3 sm:p-4 flex flex-col gap-3 bg-zinc-950/60 border-white/10 claro:bg-white claro:border-slate-200 claro:shadow-sm">
              {/* Cabeçalho do dia: data, trabalhado/saldo e editar */}
              <div className="flex items-center gap-2 sm:gap-3">
                <CalendarDays className="w-5 h-5 sm:w-6 sm:h-6 shrink-0 text-[var(--text-main)]"/>
                <div className="leading-tight shrink-0 whitespace-nowrap">
                  <span className="block font-black text-[13px] sm:text-sm uppercase text-[var(--text-main)]">{diaSemana}</span>
                  <span className="block font-black text-[13px] sm:text-sm text-[var(--text-main)]">{diaMes}</span>
                  {d.r?.editado_manual && <span title="Editado manualmente" className="text-[10px] text-emerald-400 claro:text-emerald-700 font-bold">✎ Manual</span>}
                </div>
                <div className="ml-auto text-right min-w-0 flex flex-wrap justify-end items-baseline gap-x-1.5 leading-tight">
                  <span className="w-full text-[10px] sm:text-[11px] text-white/50 font-semibold">Trabalhado / Saldo</span>
                  <span className="text-[13px] sm:text-sm font-black text-[var(--text-main)] whitespace-nowrap">{fmtHM(d.a.trabalhados)}</span>
                  <span className={cn("text-[11px] sm:text-xs font-bold whitespace-nowrap", saldoDia < 0 ? 'text-rose-400 claro:text-rose-600' : saldoDia > 0 ? 'text-emerald-400 claro:text-emerald-700' : 'text-white/50')}>
                    ({saldoDia > 0 ? `+${fmtHM(saldoDia)}` : saldoDia < 0 ? fmtHM(saldoDia) : '0h'})
                  </span>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    title="Editar registro"
                    onClick={() => setEditReg({ funcionario_id: func.id, data: d.data, reg: d.r || null })}
                    className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center bg-white/5 hover:bg-white/10 text-white/70 hover:text-emerald-400 cursor-pointer transition-colors"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Tabela: cada registro com OK (verde) ou Pendente (vermelho) -- o funcionário vê o que faltou bater */}
              <div className="rounded-xl overflow-hidden border border-white/10 claro:border-slate-200">
                <div className="grid grid-cols-[1fr_auto] sm:grid-cols-2 gap-2 px-2.5 text-xs sm:text-sm font-bold py-1.5 bg-white/5 text-white/80 claro:bg-slate-100 claro:text-slate-700">
                  <span className="text-left sm:text-center">Registro</span><span className="text-center min-w-[4.5rem] sm:min-w-0">Status</span>
                </div>
                {linhas.map(({ rotulo, Icone, valor }) => {
                  const ok = !!valor;
                  const pendente = !ok && diaCobrado;
                  return (
                    <div key={rotulo} className="grid grid-cols-[1fr_auto] sm:grid-cols-2 items-center gap-2 px-2.5 py-1.5 border-t border-white/5 claro:border-slate-100">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0 min-w-0 text-[11px] sm:text-sm text-[var(--text-main)] whitespace-nowrap">
                        <span className="flex items-center gap-1.5 min-w-[4.6rem] sm:w-[5.5rem]"><Icone className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 opacity-80"/>{rotulo}:</span>
                        <span className="font-mono font-bold">{ok ? hhmm(valor) : '--:--'}</span>
                      </div>
                      <span className={cn(
                        "flex items-center justify-center gap-1 sm:gap-1.5 rounded-lg border py-1 px-2 min-w-[4.5rem] sm:min-w-0 whitespace-nowrap text-[11px] sm:text-sm font-semibold",
                        ok ? pilula.ok : pendente ? pilula.ruim : pilula.neutro
                      )}>
                        {ok ? <Check className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0"/> : pendente ? <XCircle className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0"/> : <Minus className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0"/>}
                        {ok ? 'OK' : pendente ? 'Pendente' : '—'}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Status geral do dia */}
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 shrink-0 whitespace-nowrap text-xs sm:text-sm text-[var(--text-main)]"><Layers className="w-4 h-4 opacity-80"/> Status:</span>
                <span className={cn("flex items-center gap-1.5 rounded-lg border px-2.5 sm:px-3 py-1 text-[11px] sm:text-sm font-bold text-right leading-tight", pilula[statusDia.cor])}>
                  {statusDia.cor === 'ok' ? <Check className="w-4 h-4"/> : statusDia.cor === 'ruim' ? <AlertTriangle className="w-4 h-4"/> : null}
                  {statusDia.texto}
                </span>
              </div>
            </div>
          </React.Fragment>
        );
      })}
    </div>

    {/* Rodapé Total da Semana */}
    <div className="mt-4 p-3.5 rounded-2xl bg-[var(--bg-card-sec)] border border-[var(--border-color)] flex flex-wrap items-center justify-between gap-3">
      <div>
        <span className="text-[10px] text-white/50 uppercase font-bold block">Resumo Acumulado</span>
        <span className="text-xs font-black text-white uppercase tracking-wider">Total da Semana</span>
      </div>
      
      <div className="flex items-center gap-4 text-xs font-mono font-black">
        <div>
          <span className="text-[10px] text-white/50 block font-bold text-right">Trabalhado</span>
          <span className="text-emerald-400 text-sm">{fmtHM(horas)}</span>
        </div>
        <div>
          <span className="text-[10px] text-white/50 block font-bold text-right">Saldo Geral</span>
          {(() => {
            const saldoSemana = horas - prev;
            return (
              <span className={cn("text-sm", saldoSemana < 0 ? 'text-rose-400' : saldoSemana > 0 ? 'text-emerald-400' : 'text-white/50')}>
                {saldoSemana > 0 ? `+${fmtHM(saldoSemana)}` : saldoSemana < 0 ? fmtHM(saldoSemana) : '0h 00min'}
              </span>
            );
          })()}
        </div>
      </div>
    </div>
  </div>
  
  <div className={card}>
    <div className="flex items-center justify-between mb-3">
      <div>
        <h3 className="font-black text-sm uppercase tracking-wider text-[var(--text-main)]">
          Calendário de Feriados e Facultativos ({mesSelecao}/{anoSelecao})
        </h3>
        <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
          Feriados oficiais (dobro se trabalhado / abonado se folga) e pontos facultativos.
        </p>
      </div>
    </div>
    
    {feriadosMes.length === 0 ? (
      <p className="text-xs text-[var(--text-muted)] italic py-3 text-center">Nenhum feriado ou ponto facultativo registrado para este mês.</p>
    ) : (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {feriadosMes.map(f => {
          const n = diasEntre(hojeStr(), f.data);
          const dtFmt = new Date(f.data + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
          const isFeriado = f.tipo === 'feriado';
          return (
            <div key={f.data} className={'p-3 rounded-xl border flex flex-col justify-between gap-2 ' + (isFeriado ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-sky-500/10 border-sky-500/30 text-sky-200')}>
              <div className="flex items-start justify-between gap-2">
                <span className="font-black text-xs leading-tight text-white">{f.nome}</span>
                <span className={'text-[9px] font-black uppercase px-2 py-0.5 rounded-full border whitespace-nowrap ' + (isFeriado ? 'border-amber-500/40 text-amber-300 bg-amber-950/40' : 'border-sky-500/40 text-sky-300 bg-sky-950/40')}>
                  {isFeriado ? 'Feriado' : f.tipo === 'folga_abonada' ? 'Folga Abonada' : 'Facultativo'}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] pt-2 border-t border-white/10 font-mono">
                <span className="font-bold text-white/90">{dtFmt}{f.apartirDe ? ` (a partir ${f.apartirDe.replace(':00', 'h')})` : ''}</span>
                <span className="text-[10px] font-semibold text-[var(--text-muted)]">{n === 0 ? 'É HOJE' : n > 0 ? `em ${n} dias` : `há ${Math.abs(n)} dias`}</span>
              </div>
            </div>
          );
        })}
      </div>
    )}
  </div>
  {canEdit&&editReg&&<RegistroModal ctx={editReg} onClose={()=>setEditReg(null)} onSave={salvarRegistro}/>}
 </div>
};