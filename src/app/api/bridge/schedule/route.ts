import { timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";

export const runtime = "nodejs";
const reply = (value: unknown, status = 200) =>
  Response.json(value, {status, headers: {"Cache-Control":"no-store"}});

export async function POST(req: Request) {
  const expected = Buffer.from((process.env.BRIDGE_UPLOAD_SECRET ?? "").trim());
  const received = Buffer.from(/^Bearer +(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "");
  if (expected.length < 32 || received.length !== expected.length || !timingSafeEqual(received, expected))
    return reply({error:"NAO_AUTORIZADO"},401);
  try {
    const b = await req.json().catch(() => null);
    if (!b || !["preview","confirm"].includes(b.mode) ||
        typeof b.path !== "string" || typeof b.caption !== "string" ||
        typeof b.at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:00-03:00$/.test(b.at) ||
        !Number.isFinite(Date.parse(b.at)) || !Array.isArray(b.networks) ||
        b.networks.length > 3 || b.path.length > 60 || b.caption.length > 4400 ||
        !b.networks.every((n:unknown) => typeof n === "string" && ["youtube","instagram","tiktok"].includes(n)))
      return reply({error:"DADOS_INVALIDOS"},400);

    const commit = b.mode === "confirm";
    if (commit && (b.confirmation !== "AGENDAR" || process.env.BRIDGE_SCHEDULE_ENABLED?.trim() !== "true"))
      return reply({error:"AGENDAMENTO_BLOQUEADO"},403);
    const {data, error} = await supabaseAdmin.rpc("bridge_v112", {
      p_path:b.path, p_caption:b.caption.trim(), p_at:b.at,
      p_networks:b.networks, p_commit:commit,
    });
    if (error) {
      const code = /^[A-Z0-9]{5,10}$/.test(error.code ?? "") ? error.code : "RPC";
      return reply({error:"SUPABASE_"+code},502);
    }
    return reply(data, data?.ok ? 200 : 409);
  } catch {
    return reply({error:"VERIFIQUE_A_FILA_ANTES_DE_REPETIR"},502);
  }
}
