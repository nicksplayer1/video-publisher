import {Issue,instagram,tiktok,ttInit,ttUpload,ttStatus,igPrepare,igStatus,igPublish} from "./social";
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

const flags=()=>({youtube:enabled(),instagram:process.env.IG_REELS_ENABLED==="true",tiktok:process.env.TT_INBOX_ENABLED==="true"});
type Net=keyof ReturnType<typeof flags>;
async function account(platform:Net){
  if(!flags()[platform])throw new Issue("DESLIGADO_"+platform.toUpperCase());
  const {id,title}=await (platform==="youtube"?channel():platform==="instagram"?instagram():tiktok());
  return {platform,id,title};
}
async function run(){
  const {data:r,error}=await db.rpc("vp119_claim");
  if(error)return fail("CONFIRA_FILA",502);
  if(!r)return response({ok:true,ran:0,state:"empty"});
  let state="failed",note="Confira a conta e o arquivo.",video:string|null=null;
  let ref:string|null=r.remote_ref;
  const checks=Number(r.checks);
  function wait(){
    state=checks>=10?"verify":"queued";
    note=checks>=10?"Tempo esgotado. Confira na rede antes de repetir.":"Aguardando processamento pela rede.";
  }
  try{
    if(!flags()[r.platform as Net])throw new Issue("REDE_DESATIVADA");
    if(r.platform==="youtube"){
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
    }else if(r.platform==="instagram"&&r.confirmed_ig===true){
      const ig=await instagram(r.channel);
      if(!ref){
        await file(r.path,r.digest);
        ref=await igPrepare(ig,r.path,r.caption);wait();
      }else{
        const status=await igStatus(ig,ref);
        if(status==="FINISHED"){
          state="verify";
          ref=await igPublish(ig,ref);
          state="reel";note="Reel publicado. Confira o perfil do Instagram.";
        }else if(status==="IN_PROGRESS")wait();
        else if(["ERROR","EXPIRED"].includes(status)){state="failed";note="O Instagram não preparou o Reel."}
        else{state="verify";note="Confira o Reel no perfil antes de repetir."}
      }
    }else if(r.platform==="tiktok"){
      const tt=await tiktok(r.channel);
      if(!ref){
        const buf=await file(r.path,r.digest);
        const init=await ttInit(tt,buf.length);
        ref=init.id;state="verify";
        await ttUpload(init.url,buf);wait();
      }else{
        const status=await ttStatus(tt,ref);
        if(status==="SEND_TO_USER_INBOX"){state="inbox";note="Abra a notificação no TikTok e adicione a legenda."}
        else if(status==="PUBLISH_COMPLETE"){state="tt_done";note="TikTok confirmou a conclusão. Confira no aplicativo."}
        else if(status==="FAILED"){state="failed";note="O TikTok informou falha no processamento."}
        else wait();
      }
    }
  }catch(e){
    if(ref||state==="verify"){state="verify";note="Resultado incerto. Confira na rede antes de repetir."}
    if(e instanceof Issue)note+=" ("+e.message+")";
  }
  const saved=await db.from(table).update({state,note,video_id:video,remote_ref:ref,checks:checks+1,
    finished_at:state==="queued"?null:new Date().toISOString()}).eq("id",r.id)
    .eq("state","processing").select("id").single();
  if(saved.error||!saved.data)return fail("CONFIRA_FILA",502);
  return response({ok:true,ran:1,state,platform:r.platform});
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
      const fields="platform,checks,id,state,due,video_id,note,caption,channel_name,created_at,started_at,finished_at";
      const page=Number.isSafeInteger(b.page)&&b.page>=0&&b.page<100000?b.page:0;
      const [cron,active,past]=await Promise.all([
        db.rpc("vp118_status"),
        db.from(table).select(fields).in("state",["queued","processing"]).order("due").limit(101),
        db.from(table).select(fields,{count:"exact"}).in("state",["reel","inbox","tt_done","private","failed","verify","cancelled"])
          .order("created_at",{ascending:false}).order("slot",{ascending:false}).range(page*15,page*15+14)
      ]);
      if(cron.error||!cron.data||active.error||past.error)return fail("CONFIRA_SQL_119",502);
      return response({ok:true,version:119,serverTime:Date.now(),flags:flags(),enabled:enabled(),cron:cron.data,active:active.data,
        history:past.data,total:past.count,page});
    }
    if(b?.mode==="cancel"&&typeof b.id==="string"){
      const {data,error}=await db.rpc("vp118_cancel",{p_id:b.id});
      return error||!data?fail("CANCELAMENTO_INDISPONIVEL"):response({ok:true});
    }
    if(b?.mode==="checkTT"){
      const {title}=await tiktok();
      return response({ok:true,title});
    }
    if(!b||!["preview","confirm"].includes(b.mode)||!Array.isArray(b.networks)||
      !b.networks.length||b.networks.length>3||new Set(b.networks).size!==b.networks.length||
      b.networks.some((n:unknown)=>typeof n!=="string"||!["youtube","instagram","tiktok"].includes(n))||typeof b.digest!=="string"||
      !/^[a-f0-9]{64}$/.test(b.digest)||typeof b.path!=="string"||
      !/^bridge\/\d{4}-\d\d-\d\d\/[a-f0-9-]{8,36}\.mp4$/.test(b.path)||
      typeof b.caption!=="string"||!b.caption.trim()||b.caption.length>2200||/[<>]/.test(b.caption)||
      typeof b.at!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00-03:00$/.test(b.at)||
      !(Date.parse(b.at)>Date.now()+120000))return fail("CONFIRA_DADOS_E_HORARIO",400);
    if(b.version!==119)return fail("ABRA_V119");
    const clock=await db.rpc("vp118_status");
    if(clock.error||!clock.data?.active||!clock.data?.recent)return fail("CONFIRA_CRON");
    const commit=b.mode==="confirm";

    const nets:Net[]=b.networks;
    const word=nets.includes("instagram")?"PUBLICAR REEL":nets.includes("tiktok")?"RASCUNHO":"PRIVADO";
    if(commit&&(b.word!==word||!Array.isArray(b.accounts)))return fail("CONFIRMACAO_AUSENTE",403);
    if(nets.includes("instagram")&&b.digest.startsWith("749576fe6560b31d"))return fail("DEMO_PRIVADA");
    const {data,error}=await db.rpc("bridge_v112",{p_path:b.path,p_caption:b.caption.trim(),
      p_at:b.at,p_networks:nets,p_commit:false});
    if(error||!data?.ok||data.mode!=="preview"||data.video_path!==b.path)return fail("CONFIRA_ARQUIVO_OU_HORARIO");
    const accounts=await Promise.all(nets.map(account));
    const queued=await db.from(table).select("platform,due,state,started_at").in("state",["queued","processing"]).limit(101);
    if(queued.error||!queued.data||queued.data.length+nets.length>100)return fail("CONFIRA_FILA");
    if(queued.data.some((r:{platform:Net;due:string})=>nets.includes(r.platform)&&Date.parse(r.due)===Date.parse(b.at)))return fail("HORARIO_OCUPADO");
    for(const [i,c] of accounts.entries()){
      if(commit&&(b.accounts[i]?.platform!==c.platform||b.accounts[i]?.id!==c.id))return fail("REFACA_A_PREVIA");
      const previous=await db.from(table).select("state").eq("platform",c.platform).eq("channel",c.id)
        .eq("digest",b.digest).in("state",["reel","private","inbox","tt_done","queued","processing","verify"]).limit(1);
      if(previous.error)return fail("CONFIRA_SQL_119",502);
      if(previous.data?.length)return fail("VIDEO_JA_USADO");
    }
    try{await file(data.video_path,b.digest)}catch{return fail("MP4_DIFERENTE_OU_MAIOR_64_MIB")}
    if(!commit)return response({ok:true,mode:"preview",video_path:data.video_path,accounts,word});
    if(Date.parse(b.at)<Date.now()+120000)return fail("REFACA_A_PREVIA");
    const rows=accounts.map(c=>({platform:c.platform,confirmed_ig:c.platform==="instagram",channel_name:c.title,
      path:b.path,digest:b.digest,caption:b.caption.trim(),channel:c.id,due:b.at}));
    const saved=await db.from(table).insert(rows).select("id");
    if(saved.error||saved.data?.length!==rows.length)return fail("CONFIRA_VIDEO_E_HORARIO");
    return response({ok:true,count:rows.length});
  }catch(e){return fail(e instanceof Issue?e.message:"CONFIRA_CONEXOES_E_FILA",502)}
}
