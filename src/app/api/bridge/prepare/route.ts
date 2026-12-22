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
  // V11.1.1 — Diagnóstico de autenticação sem registrar credenciais.
  const raw = process.env.BRIDGE_UPLOAD_SECRET ?? "";
  const secret = raw.trim();
  if (secret.length < 32) {
    console.error("[bridge-v1111] CONFIG_INVALIDA");
    return NextResponse.json({ ok: false, error: "Serviço indisponível" }, { status: 503 });
  }
  if (secret !== raw) console.warn("[bridge-v1111] ESPACOS_EXTERNOS_REMOVIDOS");

  const auth = req.headers.get("authorization") ?? "";
  const provided = /^Bearer +(\S+)$/i.exec(auth)?.[1] ?? "";
  if (!secureMatch(provided, secret)) {
    let motivo = "CHAVES_DIFERENTES";
    if (!auth) motivo = "SEM_AUTHORIZATION";
    else if (!provided) motivo = "BEARER_INVALIDO";
    else if (provided.length !== secret.length) motivo = "TAMANHOS_DIFERENTES";
    console.warn("[bridge-v1111]", motivo, {
      servidorFormato64: /^[A-Za-z0-9_-]{64}$/.test(secret),
      clienteFormato64: /^[A-Za-z0-9_-]{64}$/.test(provided),
    });
    return NextResponse.json({ ok: false, error: "Não autorizado" }, { status: 401 });
  }

  let body: unknown;
  try { body = await req.json(); }
  catch { return NextResponse.json({ ok: false, error: "JSON inválido" }, { status: 400 }); }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ ok: false, error: "Parâmetros ausentes" }, { status: 400 });
  }
  if ("checkOnly" in body && body.checkOnly === true) {
    return NextResponse.json({ ok: true, authenticated: true });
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
    return NextResponse.json({ ok: false, error: "Não foi possível preparar o envio" }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    video_path: path,
    signed_upload_url: data.signedUrl,
    message: "URL temporária criada. Nenhum post ou agendamento foi criado.",
  }, { headers: { "Cache-Control": "no-store" } });
}
