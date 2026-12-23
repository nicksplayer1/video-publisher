import { timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { getYoutubeClient } from "@/lib/youtube-client";
import { getYoutubeRefreshToken } from "@/lib/youtube-token";

export const runtime = "nodejs";
const reply = (data: unknown, status = 200) =>
  Response.json(data, {status, headers: {"Cache-Control":"no-store"}});

async function youtube() {
  try {
    const yt = getYoutubeClient(await getYoutubeRefreshToken());
    const {data} = await yt.channels.list({part:["snippet"],mine:true,maxResults:1},
      {timeout:12000, retry:false});
    const channel = data.items?.[0];
    return channel?.id ? "Canal consultado: " + (channel.snippet?.title || channel.id) +
      " · Permissão de envio ainda não testada." : "Nenhum canal retornado.";
  } catch (err: unknown) {
    const e = err as {code?: unknown; response?: {status?:number;data?:{error?:unknown}}};
    const status=Number(e?.response?.status ?? e?.code);
    if (e?.response?.data?.error==="invalid_grant") return "Google recusou a renovação. Reconecte a conta.";
    if (status===403) return "Leitura do canal recusada (403). Verifique escopo de leitura e cota.";
    if (status===401) return "Google recusou a autenticação (401).";
    return "Não foi possível consultar o canal agora.";
  }
}

async function profile(url:string,token:string) {
  const res=await fetch(url,{headers:{Authorization:"Bearer "+token},redirect:"error",
    signal:AbortSignal.timeout(10000),cache:"no-store"});
  const body=await res.json().catch(()=>null);
  if(res.status===401 || body?.error?.code===190 || body?.error?.code==="access_token_invalid")
    throw new Error("auth");
  if(res.status===429) throw new Error("quota");
  if(!res.ok || !body) throw new Error("api");
  return body;
}
function failure(e:unknown){
  if(e instanceof Error && e.message==="auth")return "Acesso recusado. Confira a validade ou reconecte a conta.";
  if(e instanceof Error && e.message==="quota")return "Limite de consultas atingido. Aguarde para repetir.";
  return "Consulta indisponível. Verifique a conexão e as permissões.";
}
async function tiktok(){
  try{
    const {data:r,error}=await supabaseAdmin.from("tiktok_tokens")
      .select("open_id,scope,access_token,expires_at").eq("id","main").maybeSingle();
    if(error||!r?.access_token||!r.open_id)return "Confira a conta main e o identificador salvo.";
    const body=await profile("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name",r.access_token);
    const u=body?.data?.user;
    if(!u?.open_id)return "Perfil indisponível. Confira user.info.basic.";
    if(u.open_id!==r.open_id)return "Conta diferente da cadastrada. Não envie vídeos.";
    const scope=String(r.scope??"").split(/[,\s]+/).includes("video.upload");
    const ms=Date.parse(r.expires_at??"")-Date.now();
    return "Perfil confirmado · "+String(u.display_name||"sem nome").slice(0,70)+
      (scope?" · Rascunhos (video.upload registrado)":" · Sem video.upload registrado")+
      (Number.isFinite(ms)?" · Validade cadastrada: "+(ms<=0?"vencida":Math.ceil(ms/60000)+" min"):" · Validade desconhecida");
  }catch(e){return failure(e)}
}
async function instagram(){
  try{
    const {data:r,error}=await supabaseAdmin.from("instagram_tokens")
      .select("instagram_user_id,username,scope,access_token,expires_at").maybeSingle();
    if(error||!r?.access_token||!r.instagram_user_id)return "Confira se existe exatamente uma conta cadastrada.";
    const u=await profile("https://graph.instagram.com/v23.0/me?fields=user_id,username",r.access_token);
    if(!u?.user_id||!u.username)return "Perfil indisponível. Confira as permissões.";
    if(String(u.user_id)!==String(r.instagram_user_id))return "Conta diferente da cadastrada. Não envie vídeos.";
    const date=Date.parse(r.expires_at??"");
    return "Perfil confirmado · @"+String(u.username).slice(0,50)+
      (String(r.scope).split(/[,\s]+/).includes("instagram_business_content_publish")?" · Publicação registrada":" · Permissão de publicação ausente no cadastro")+
      (Number.isFinite(date)?" · Validade cadastrada: "+new Date(date).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"}):" · Validade desconhecida");
  }catch(e){return failure(e)}
}

async function queue() {
  try {
    const {count,error}=await supabaseAdmin.from("post_targets")
      .select("id,posts!inner(status)",{count:"exact",head:true})
      .eq("status","queued").eq("posts.status","queued");
    return error||count===null?"Consulta indisponível. Confira no Supabase.":count+" destino(s) em fila, incluindo horários futuros.";
  } catch {return "Falha ao consultar a fila.";}
}

export async function POST(req: Request) {
  const a=Buffer.from((process.env.BRIDGE_UPLOAD_SECRET??"").trim());
  const b=Buffer.from(/^Bearer +(\S+)$/i.exec(req.headers.get("authorization")??"")?.[1]??"");
  if(a.length<32 || a.length!==b.length || !timingSafeEqual(a,b))
    return reply({error:"NAO_AUTORIZADO"},401);
  const [yt,ig,tt,q]=await Promise.all([youtube(),instagram(),tiktok(),queue()]);
  return reply({ok:true,checks:[
    ["YouTube",yt],["Instagram",ig],["TikTok",tt],["Fila ativa",q],
    ["Agendamento da ponte",process.env.BRIDGE_SCHEDULE_ENABLED?.trim()==="true"?"Habilitado no servidor":"Bloqueado no servidor"],
    ["Worker Cron",process.env.WORKER_SECRET?.trim()?"Segredo do servidor configurado. Confira a execução em GitHub Actions.":"WORKER_SECRET ausente no servidor."]
  ]});
}
