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

// Somente categorias fixas saem do servidor. Nunca envie o erro bruto ou a URL de teste.
function storageFailure(error: unknown, probe: boolean) {
  const e = (error ?? {}) as Record<string, unknown>;
  const status = Number(e.statusCode ?? e.status);
  const text = [e.code, e.error, e.message, e.name].filter(v => typeof v === "string").join(" ");
  let result = error ? "ERRO_STORAGE" : "SEM_URL_ASSINADA";
  if (/NoSuchBucket|bucket.*not found|bucket.*does not exist/i.test(text)) result = "BUCKET_NAO_ENCONTRADO";
  else if (/invalid api key|invalidapikey|invalid jwt|InvalidJWT|jwt expired|invalid signature/i.test(text)) result = "CREDENCIAL_SUPABASE_RECUSADA";
  else if (/row.level security|AccessDenied|permission denied|not authorized|unauthorized/i.test(text) || status === 403) result = "ACESSO_NEGADO";
  else if (/paused|project.*inactive/i.test(text)) result = "PROJETO_INATIVO";
  else if (/fetch failed|network|timeout|ENOTFOUND|ECONN/i.test(text)) result = "FALHA_CONEXAO";
  else if (status === 401) result = "AUTH_SUPABASE";
  else if (status === 404) result = "RECURSO_NAO_ENCONTRADO";
  else if (status === 429) result = "LIMITE_REQUISICOES";
  else if (status >= 500) result = "SERVICO_STORAGE";
  const report = {ok:false, diagnostico: result, httpStorage: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null};
  console.error("[bridge-v1112]", report);
  return NextResponse.json(report, {status: probe ? 200 : 502, headers: {"Cache-Control":"no-store"}});
}

export async function POST(req: Request) {
  // V11.1.2 — Diagnóstico de autenticação sem registrar credenciais.
  const raw = process.env.BRIDGE_UPLOAD_SECRET ?? "";
  const secret = raw.trim();
  if (secret.length < 32) {
    console.error("[bridge-v1112] CONFIG_INVALIDA");
    return NextResponse.json({ ok: false, error: "Serviço indisponível" }, { status: 503 });
  }
  if (secret !== raw) console.warn("[bridge-v1112] ESPACOS_EXTERNOS_REMOVIDOS");

  const auth = req.headers.get("authorization") ?? "";
  const provided = /^Bearer +(\S+)$/i.exec(auth)?.[1] ?? "";
  if (!secureMatch(provided, secret)) {
    let motivo = "CHAVES_DIFERENTES";
    if (!auth) motivo = "SEM_AUTHORIZATION";
    else if (!provided) motivo = "BEARER_INVALIDO";
    else if (provided.length !== secret.length) motivo = "TAMANHOS_DIFERENTES";
    console.warn("[bridge-v1112]", motivo, {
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
  const probe = "checkStorage" in body && body.checkStorage === true;
  if (!probe) {
    const { filename, size } = body as { filename?: unknown; size?: unknown };
    if (typeof filename !== "string" || !/^[\w .()\-]{1,150}\.mp4$/i.test(filename)) {
      return NextResponse.json({ ok: false, error: "Envie somente arquivos .mp4" }, { status: 400 });
    }
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES) {
      return NextResponse.json({ ok: false, error: "Tamanho inválido (máximo: 250 MiB; o bucket pode ter limite menor)" }, { status: 400 });
    }
  
  }
  const date = new Date().toISOString().slice(0, 10);
  const path = `bridge/${date}/${randomUUID()}.mp4`;
  try {
    const { data, error } = await supabaseAdmin.storage.from("videos")
      .createSignedUploadUrl(path, { upsert: false });
    if (error || !data?.signedUrl) return storageFailure(error, probe);
    if (probe) {
      return NextResponse.json({ok:true, diagnostico:"ASSINATURA_OK"}, {
        headers: {"Cache-Control":"no-store"}
      });
    }
    return NextResponse.json({
      ok: true,
      video_path: path,
      signed_upload_url: data.signedUrl,
      message: "URL temporária criada. Nenhum post ou agendamento foi criado.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return storageFailure(error, probe);
  }
}
