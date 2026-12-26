import {randomUUID} from "node:crypto";
import {supabaseAdmin as db} from "@/lib/supabase-admin";

export class Issue extends Error {}
function stop(code:string):never{throw new Issue(code)}
const tt="https://open.tiktokapis.com/v2/";
const ig="https://graph.instagram.com/v23.0/";
type Profile={id:string;title:string;access:string};
async function request(url:string,opts:RequestInit,ms=7500){
  const res=await fetch(url,{...opts,signal:AbortSignal.timeout(ms),cache:"no-store",redirect:"error"});
  const data=await res.json().catch(()=>null);
  return {res,data};
}
async function refresh(owner:string,scope:string){
  const key=process.env.TIKTOK_CLIENT_KEY,secret=process.env.TIKTOK_CLIENT_SECRET;
  if(!key||!secret)stop("TT_CONFIG");
  const lock=randomUUID();
  const {data:old,error}=await db.rpc("vp119_lock",{p_owner:owner,p_lock:lock});
  if(error||!old)stop("TT_LOCK");
  const {res,data:d}=await request(tt+"oauth/token/",{method:"POST",
    body:new URLSearchParams({grant_type:"refresh_token",client_key:key,client_secret:secret,refresh_token:old})});
  if(d?.error==="invalid_grant")stop("TT_LOGIN");
  if(d?.error==="invalid_client")stop("TT_CONFIG");
  if(!res.ok||!d?.access_token||!d?.refresh_token||!(Number(d.expires_in)>0))stop("TT_REFRESH");
  if(d.open_id!==owner)stop("CONTA_DIFERENTE");
  const saved=await db.rpc("vp119_save",{p_owner:owner,p_lock:lock,p_old:old,
    p_access:d.access_token,p_refresh:d.refresh_token,p_scope:d.scope||scope,
    p_until:new Date(Date.now()+Number(d.expires_in)*1000).toISOString()});
  if(saved.error||saved.data!==true)stop("TT_SAVE");
  return {token:String(d.access_token),scope:String(d.scope||scope)};
}
export async function tiktok(expected?:string):Promise<Profile>{
  const {data:r,error}=await db.from("tiktok_tokens").select("open_id,scope,access_token,expires_at,refresh_token").eq("id","main").maybeSingle();
  if(error||!r?.open_id)stop("TT_LOGIN");
  if(expected&&r.open_id!==expected)stop("CONTA_DIFERENTE");
  let access=r.access_token,scope=String(r.scope??""),renewed=false;
  const owner=r.open_id, canRenew=!!r.refresh_token;
  async function renew(){
    if(!canRenew)stop("TT_LOGIN");
    const fresh=await refresh(owner,scope);
    access=fresh.token;scope=fresh.scope;renewed=true;
  }
  if(!access||!(Date.parse(r.expires_at)>Date.now()+180000))await renew();
  const read=()=>request(tt+"user/info/?fields=open_id,display_name",{headers:{Authorization:"Bearer "+access}});
  let check=await read();
  if(!renewed&&(check.res.status===401||check.data?.error?.code==="access_token_invalid")){
    await renew();check=await read();
  }
  const user=check.data?.data?.user;
  if(!check.res.ok||!user?.open_id)stop("TT_PERFIL");
  if(user.open_id!==r.open_id)stop("CONTA_DIFERENTE");
  if(!scope.split(/[,\s]+/).includes("video.upload"))stop("TT_SCOPE");
  return {id:r.open_id,title:String(user.display_name||"TikTok").slice(0,70),access};
}
export async function instagram(expected?:string):Promise<Profile>{
  const {data:r,error}=await db.from("instagram_tokens").select("instagram_user_id,access_token,scope").maybeSingle();
  if(error||!r?.access_token)stop("IG_LOGIN");
  const id=String(r.instagram_user_id);
  if(!/^\d+$/.test(id)||(expected&&id!==expected))stop("CONTA_DIFERENTE");
  const {res,data}=await request(ig+"me?fields=user_id,username",{headers:{Authorization:"Bearer "+r.access_token}});
  if(!res.ok||!data?.username)stop("IG_LOGIN");
  if(String(data.user_id)!==id)stop("CONTA_DIFERENTE");
  if(!String(r.scope).split(/[,\s]+/).includes("instagram_business_content_publish"))stop("IG_SCOPE");
  return {id,title:"@"+data.username,access:r.access_token};
}
export async function igPrepare(p:Profile,path:string,caption:string){
  const signed=await db.storage.from("videos").createSignedUrl(path,3600);
  if(signed.error||!signed.data?.signedUrl)stop("IG_URL");
  const {data,res}=await request(ig+p.id+"/media",{method:"POST",
   headers:{Authorization:"Bearer "+p.access},body:new URLSearchParams({media_type:"REELS",caption,
   video_url:signed.data.signedUrl,share_to_feed:"false"})},12000);
  if(!res.ok||!data?.id)stop("IG_PREPARO");
  return String(data.id);
}
export async function igStatus(p:Profile,ref:string){
  const {data,res}=await request(ig+encodeURIComponent(ref)+"?fields=status_code",{headers:{Authorization:"Bearer "+p.access}});
  if(!res.ok||!data?.status_code)stop("IG_STATUS");
  return String(data.status_code);
}
export async function igPublish(p:Profile,ref:string){
  const {res,data}=await request(ig+p.id+"/media_publish",{method:"POST",headers:{Authorization:"Bearer "+p.access},
    body:new URLSearchParams({creation_id:ref})},16000);
  if(!res.ok||!data?.id)stop("IG_VERIFICAR");
  return String(data.id);
}
async function api(p:Profile,path:string,body:object){
  const {res,data}=await request(tt+path,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+p.access},body:JSON.stringify(body)});
  if(!res.ok||!data?.data||(data.error?.code&&data.error.code!=="ok"))stop("TT_API");
  return data.data;
}
export async function ttInit(p:Profile,size:number){
  const d=await api(p,"post/publish/inbox/video/init/",{source_info:{source:"FILE_UPLOAD",video_size:size,chunk_size:size,total_chunk_count:1}});
  if(!d.upload_url||!d.publish_id)stop("TT_API");
  const u=new URL(d.upload_url);
  if(u.protocol!=="https:"||u.username||u.password||!/(^|\.)tiktokapis\.com$/.test(u.hostname))stop("TT_URL");
  return {url:u.href,id:String(d.publish_id)};
}
export async function ttUpload(url:string,buf:Buffer){
  const res=await fetch(url,{method:"PUT",headers:{"Content-Type":"video/mp4","Content-Range":"bytes 0-"+(buf.length-1)+"/"+buf.length},
    body:new Uint8Array(buf),signal:AbortSignal.timeout(20000),redirect:"error"});
  if(!res.ok)stop("TT_ENVIO");
}
export async function ttStatus(p:Profile,ref:string){
  const d=await api(p,"post/publish/status/fetch/",{publish_id:ref});
  return String(d.status);
}
