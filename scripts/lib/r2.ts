// The few S3 calls that the upload scripts make to Cloudflare R2, signed here (AWS Signature
// Version 4) so the project does not need an AWS client.

import { createHash, createHmac } from "node:crypto";
import { failure, fetchWithRetries } from "./upload";

export interface Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/** The headers of a signed request. The path must already be encoded, and the query empty or in order. */
export function signedHeaders(
  request: { method: string; url: string; headers?: Record<string, string>; body?: string | Uint8Array },
  credentials: Credentials,
  region: string,
  now = new Date(),
): Record<string, string> {
  const url = new URL(request.url);
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const scope = `${time.slice(0, 8)}/${region}/s3/aws4_request`;
  const payload = sha256(request.body ?? "");
  const headers: Record<string, string> = { ...request.headers, "x-amz-content-sha256": payload, "x-amz-date": time };
  const signed = Object.entries({ ...headers, host: url.host })
    .map(([name, value]) => [name.toLowerCase(), value.trim()])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const names = signed.map(([name]) => name).join(";");
  const canonical = [
    request.method,
    url.pathname,
    url.search.slice(1),
    ...signed.map(([name, value]) => `${name}:${value}`),
    "",
    names,
    payload,
  ].join("\n");
  const key = [scope.slice(0, 8), region, "s3", "aws4_request"].reduce<string | Buffer>(hmac, `AWS4${credentials.secretAccessKey}`);
  const signature = createHmac("sha256", key)
    .update(["AWS4-HMAC-SHA256", time, scope, sha256(canonical)].join("\n"))
    .digest("hex");
  headers.Authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope},SignedHeaders=${names},Signature=${signature}`;
  return headers;
}

/** The bucket named by R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. Errors never show their values. */
export function r2FromEnv(env: Record<string, string | undefined> = process.env) {
  const names = ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"] as const;
  const missing = names.filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`Falta ${missing.join(", ")} (en el entorno o en .env.local)`);
  const [account, bucket, accessKeyId, secretAccessKey] = names.map((name) => env[name]!);
  if (!/^[0-9a-f]{32}$/.test(account)) throw new Error("R2_ACCOUNT_ID no tiene la forma de un id de cuenta de Cloudflare");
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error("R2_BUCKET no es un nombre de bucket válido");

  const send = (method: string, key: string, body?: Uint8Array, headers?: Record<string, string>) => {
    const url = `https://${account}.r2.cloudflarestorage.com/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
    return fetchWithRetries(url, () => ({
      method,
      body: body as Uint8Array<ArrayBuffer> | undefined,
      headers: signedHeaders({ method, url, headers, body }, { accessKeyId, secretAccessKey }, "auto"),
    }));
  };

  return {
    bucket,
    async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
      const res = await send("PUT", key, body, { "content-type": contentType });
      if (!res.ok) throw await failure(res, `subir ${key}`);
      await res.body?.cancel();
    },
    /** Null when it does not exist. */
    async get(key: string): Promise<Response | null> {
      const res = await send("GET", key);
      if (res.ok) return res;
      if (res.status !== 404) throw await failure(res, `leer ${key}`);
      await res.body?.cancel();
      return null;
    },
    /** Size in bytes, or null when it does not exist. */
    async size(key: string): Promise<number | null> {
      const res = await send("HEAD", key);
      if (res.status === 404) return null;
      if (!res.ok) throw await failure(res, `consultar ${key}`);
      return Number(res.headers.get("content-length"));
    },
    async remove(key: string): Promise<void> {
      const res = await send("DELETE", key);
      if (!res.ok) throw await failure(res, `borrar ${key}`);
      await res.body?.cancel();
    },
  };
}
