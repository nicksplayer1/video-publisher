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

async function tiktok() {
  try {
    const {data,error}=await supabaseAdmin.from("tiktok_tokens")
      .select("scope,expires_at").eq("id","main").maybeSingle();
    if(error) return "Falha ao consultar o cadastro.";
    if(!data) return "Cadastro main ausente.";
    const expiry=Date.parse(data.expires_at??"");
    const scopes=String(data.scope??"").split(/[,\s]+/);
    const expiryText=!Number.isFinite(expiry)?"Validade desconhecida":
      expiry<=Date.now()?"Acesso vencido":"Dentro da validade registrada";
    return expiryText + (scopes.includes("video.upload")?" · video.upload registrado":" · Sem video.upload registrado") +
      ". Renovação não testada.";
  } catch {return "Falha ao consultar o cadastro.";}
}

async function instagram() {
  try {
    const {count,error}=await supabaseAdmin.from("instagram_tokens")
      .select("*",{count:"exact",head:true});
    return error||count===null?"Falha ao consultar o cadastro.":count+" cadastro(s). Acesso à rede ainda não testado.";
  } catch {return "Falha ao consultar o cadastro.";}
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
