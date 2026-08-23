import { serviceUnavailable, upstreamError } from "@infra/errors";
import { getOriginalEnvValue } from "@server/services/envSettings";
import { DOCX_MIME } from "@shared/job-document-classification.js";

const DEFAULT_DOCLING_URL = "http://docling-api:5001";
const DEFAULT_DOCLING_TIMEOUT_MS = 180_000;

function getDoclingBaseUrl(): string {
  return getOriginalEnvValue("DOCLING_URL") || DEFAULT_DOCLING_URL;
}

function getDoclingTimeoutMs(): number {
  const raw = getOriginalEnvValue("DOCLING_TIMEOUT_MS");
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_DOCLING_TIMEOUT_MS;
}

function doclingFromFormat(
  mediaType: "application/pdf" | typeof DOCX_MIME,
): "pdf" | "docx" {
  return mediaType === "application/pdf" ? "pdf" : "docx";
}

type DoclingConvertResponse = {
  document?: { md_content?: string | null };
  status?: string;
  errors?: unknown[];
};

export async function convertDocumentToMarkdown(args: {
  decoded: Buffer;
  fileName: string;
  mediaType: "application/pdf" | typeof DOCX_MIME;
}): Promise<string> {
  const baseUrl = getDoclingBaseUrl().replace(/\/+$/, "");
  const url = `${baseUrl}/v1/convert/file`;

  const form = new FormData();
  form.append(
    "files",
    new Blob([args.decoded], { type: args.mediaType }),
    args.fileName,
  );
  form.append("to_formats", "md");
  form.append("from_formats", doclingFromFormat(args.mediaType));

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(getDoclingTimeoutMs()),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw serviceUnavailable(
      `Docling document conversion service is unavailable: ${message}`,
    );
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw upstreamError(
      `Docling returned ${response.status}${detail ? ` - ${detail.slice(0, 400)}` : ""}.`,
    );
  }

  const payload = (await response.json()) as DoclingConvertResponse;
  const status = payload.status ?? "";
  const markdown = payload.document?.md_content?.trim() ?? "";

  if (
    (status !== "success" && status !== "partial_success") ||
    !markdown
  ) {
    throw upstreamError(
      `Docling failed to convert "${args.fileName}" to markdown (status: ${status || "unknown"}).`,
    );
  }

  return markdown;
}
