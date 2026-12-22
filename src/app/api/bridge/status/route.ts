import { timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";

export const runtime = "nodejs";
const reply = (value: unknown, status=200) => Response.json(value, {
  status, headers: { "Cache-Control": "no-store" }
});
export async function POST(req: Request) {
  const secret = Buffer.from((process.env.BRIDGE_UPLOAD_SECRET ?? "").trim());
  const received = Buffer.from(/^Bearer +(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "");
  if (secret.length < 32 || received.length !== secret.length || !timingSafeEqual(secret,received))
    return reply({error:"NAO_AUTORIZADO"},401);
  try {
    const {data, error} = await supabaseAdmin.from("posts")
      .select("id,video_path,caption,status,scheduled_at")
      .like("video_path","bridge/%").is("user_id",null)
      .order("scheduled_at",{ascending:false}).limit(30);
    if(error) return reply({error:"FALHA_POSTS"},502);
    if(!data?.length) return reply({ok:true,posts:[]});
    const result = await supabaseAdmin.from("post_targets")
      .select("post_id,platform,status").in("post_id",data.map(p=>p.id));
    if(result.error) return reply({error:"FALHA_DESTINOS"},502);
    return reply({ok:true,posts:data.map(p=>({
      at:p.scheduled_at, caption:p.caption, status:p.status, path:p.video_path,
      targets:(result.data??[]).filter(t=>t.post_id===p.id)
        .map(t=>({platform:t.platform,status:t.status}))
    }))});
  } catch { return reply({error:"FALHA_CONSULTA"},502); }
}
