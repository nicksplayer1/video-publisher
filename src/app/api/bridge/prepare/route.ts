import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";

export const runtime = "nodejs";

const MAX_BYTES = 250 * 1024 * 1024;

function secureMatch(received: string, expected: string): boolean {
  const a = Buffer.from(received, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const secret = process.env.BRIDGE_UPLOAD_SECRET;
  if (!secret || secret.length < 32) {
    return NextResponse.json({ ok: false, error: "BRIDGE_UPLOAD_SECRET ausente ou muito curto" }, { status: 503 });
  }

  const auth = req.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!secureMatch(provided, secret)) {
    return NextResponse.json({ ok: false, error: "Não autorizado" }, { status: 401 });
  }

  let body: unknown;
  try { body = await req.json(); }
  catch { return NextResponse.json({ ok: false, error: "JSON inválido" }, { status: 400 }); }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ ok: false, error: "Parâmetros ausentes" }, { status: 400 });
  }
  const { filename, size } = body as { filename?: unknown; size?: unknown };
  if (typeof filename !== "string" || !/^[\w .()\-]{1,150}\.mp4$/i.test(filename)) {
    return NextResponse.json({ ok: false, error: "Envie somente arquivos .mp4" }, { status: 400 });
  }
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: "Tamanho inválido (máximo: 250 MiB; o bucket pode ter limite menor)" }, { status: 400 });
  }

  const date = new Date().toISOString().slice(0, 10);
  const path = `bridge/${date}/${randomUUID()}.mp4`;
  const { data, error } = await supabaseAdmin.storage.from("videos").createSignedUploadUrl(path, { upsert: false });
  if (error || !data?.signedUrl) {
    return NextResponse.json({ ok: false, error: error?.message ?? "Não foi possível preparar o envio" }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    video_path: path,
    signed_upload_url: data.signedUrl,
    message: "URL temporária criada. Nenhum post ou agendamento foi criado.",
  }, { headers: { "Cache-Control": "no-store" } });
}
