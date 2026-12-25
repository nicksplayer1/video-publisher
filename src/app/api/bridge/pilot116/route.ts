import { timingSafeEqual,createHash } from "node:crypto";
import { Readable } from "node:stream";
import { supabaseAdmin as db } from "@/lib/supabase-admin";
import { getYoutubeClient } from "@/lib/youtube-client";
import { getYoutubeRefreshToken } from "@/lib/youtube-token";

export const runtime="nodejs";
export const maxDuration=60;
const table="youtube_pilot_116";
const response=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
const fail=(error:string,status=409)=>response({ok:false,error},status);
const enabled=()=>process.env.YT_PILOT_ENABLED?.trim()==="true";
function matches(secret:string|undefined,input:string|null,min:number){
  const a=Buffer.from(secret?.trim()??""), b=Buffer.from(input??"");
  return a.length>=min && a.length===b.length && timingSafeEqual(a,b);
}
async function channel(){
  const yt=getYoutubeClient(await getYoutubeRefreshToken());
  const {data}=await yt.channels.list({part:["snippet"],mine:true,maxResults:1},{timeout:9000,retry:false});
  const c=data.items?.[0];
  if(!c?.id||!c.snippet?.title)throw Error("channel");
  return {yt,id:c.id,title:c.snippet.title};
}
async function file(path:string,digest:string){
  const {data,error}=await db.storage.from("videos").download(path);
  if(error||!data||data.size>64*1024**2)throw Error("size");
  const buf=Buffer.from(await data.arrayBuffer());
  if(buf.toString("ascii",4,8)!=="ftyp"||createHash("sha256").update(buf).digest("hex")!==digest)
    throw Error("file");
  return buf;
}
async function run(){
  if(!enabled())return response({ok:true,ran:0,state:"disabled"});
  const {data:r,error}=await db.from(table).update({state:"processing"}).eq("slot",1)
    .eq("state","queued").lte("due",new Date().toISOString()).select("*").maybeSingle();
  if(error)return fail("FILA_INDISPONIVEL",502);
  if(!r){
    const current=await db.from(table).select("state").eq("slot",1).maybeSingle();
    if(current.error)return fail("FILA_INDISPONIVEL",502);
    return response({ok:true,ran:0,state:current.data?.state??"empty"});
  }
  let state="failed",note="Confira o canal e o arquivo. Nenhum envio iniciado.",video:string|null=null;
  try{
    const {yt,id}=await channel();
    if(id!==r.channel)throw Error("changed");
    const buf=await file(r.path,r.digest);
    const title=Array.from(String(r.caption).split(/\r?\n/)[0]).slice(0,75).join("");
    state="verify";note="Resultado incerto. Confira o YouTube Studio antes de qualquer nova tentativa.";
    const res=await yt.videos.insert({
      part:["snippet","status"],notifySubscribers:false,
      requestBody:{snippet:{title,description:r.caption},status:{privacyStatus:"private"}},
      media:{mimeType:"video/mp4",body:Readable.from([buf])}
    },{timeout:30000,retry:false});
    video=res.data.id??null;
    if(video&&res.data.status?.privacyStatus==="private"&&res.data.snippet?.channelId===id){
      state="private";note="YouTube confirmou o envio privado. Confira o processamento no Studio.";
    }
  }catch{ /* Nenhum dado de autenticação ou erro bruto é devolvido. */ }
  const saved=await db.from(table).update({state,note,video_id:video}).eq("id",r.id)
    .eq("state","processing").select("id").single();
  if(saved.error||!saved.data)return fail("CONFIRA_YOUTUBE_STUDIO",502);
  return state==="private"?response({ok:true,ran:1,state}):fail("CONFIRA_TESTE_NO_PAINEL",502);
}
export async function POST(req:Request){
  try{
    if(req.headers.has("x-worker-secret")){
      if(!matches(process.env.WORKER_SECRET,req.headers.get("x-worker-secret"),1))return fail("NEGADO",401);
      return await run();
    }
    const token=/^Bearer +(\S+)$/i.exec(req.headers.get("authorization")??"")?.[1]??"";
    if(!matches(process.env.BRIDGE_UPLOAD_SECRET,token,32))return fail("NEGADO",401);
    const b=await req.json().catch(()=>null);
    if(b?.mode==="status"){
      const {data,error}=await db.from(table).select("id,state,due,video_id,note,caption").eq("slot",1).maybeSingle();
      return error?fail("CONFIRA_SQL_116",502):response({ok:true,enabled:enabled(),job:data});
    }
    if(b?.mode==="cancel"&&typeof b.id==="string"){
      const {data,error}=await db.from(table).delete().eq("id",b.id).eq("state","queued").select("id").maybeSingle();
      return error||!data?fail("ATUALIZE_O_TESTE"):response({ok:true});
    }
    if(!enabled())return fail("TESTE_DESLIGADO",403);
    if(!b||!["preview","confirm"].includes(b.mode)||!Array.isArray(b.networks)||
      b.networks.length!==1||b.networks[0]!=="youtube"||typeof b.digest!=="string"||
      !/^[a-f0-9]{64}$/.test(b.digest)||typeof b.path!=="string"||
      !/^bridge\/\d{4}-\d\d-\d\d\/[a-f0-9-]{8,36}\.mp4$/.test(b.path)||
      typeof b.caption!=="string"||!b.caption.trim()||b.caption.length>2200||/[<>]/.test(b.caption)||
      typeof b.at!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00-03:00$/.test(b.at)||
      !(Date.parse(b.at)>Date.now()+120000))return fail("CONFIRA_DADOS_E_HORARIO",400);
    const commit=b.mode==="confirm";
    if(commit&&(b.word!=="PRIVADO"||typeof b.channel!=="string"))return fail("CONFIRMACAO_AUSENTE",403);
    const {data,error}=await db.rpc("bridge_v112",{p_path:b.path,p_caption:b.caption.trim(),
      p_at:b.at,p_networks:["youtube"],p_commit:false});
    if(error||!data?.ok||data.mode!=="preview")return fail("CONFIRA_ARQUIVO_OU_HORARIO");
    const c=await channel();
    if(commit&&(c.id!==b.channel||data.video_path!==b.path))return fail("REFACA_A_PREVIA");
    try{await file(data.video_path,b.digest)}catch{return fail("MP4_DIFERENTE_OU_MAIOR_64_MIB")}
    if(!commit)return response({ok:true,mode:"preview",video_path:data.video_path,channel:c.id,title:c.title});
    const saved=await db.from(table).insert({slot:1,path:b.path,digest:b.digest,caption:b.caption.trim(),
      channel:c.id,due:b.at}).select("id").single();
    if(saved.error||!saved.data)return fail("CONFIRA_TESTE_EXISTENTE_OU_SQL");
    return response({ok:true,post:saved.data.id});
  }catch{return fail("CONFIRA_PAINEL_E_YOUTUBE_STUDIO",502)}
}
