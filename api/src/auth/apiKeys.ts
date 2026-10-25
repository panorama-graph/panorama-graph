import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { ensureConstraints } from "../db/constraints";
import type { GraphDb } from "../db/neo4j";
import { ApiError } from "../errors";
import { who, type Identity } from "./identity";

/** Prefixo das chaves geradas: distingue a chave de um JWT e ajuda os scanners de segredo a achá-la. */
export const API_KEY_PREFIX = "pgk_";

/** Validades oferecidas, em dias: não há chave sem validade. */
export const API_KEY_DAYS = [30, 90, 180, 365] as const;

/** Atualiza o último uso no máximo uma vez por este intervalo, para a leitura não virar escrita a cada requisição. */
const LAST_USED_EVERY_MS = 60_000;

export const apiKeySchema = z
  .object({
    id: z.string(),
    name: z.string().describe("Para que serve a chave; é o nome de quem a usa nas cargas e no log"),
    access: z.enum(["read", "write"]).describe("read: só consultas; write: consultas e cargas"),
    sources: z.array(z.string()).describe("Fontes que a chave pode carregar; vazio: qualquer uma"),
    hint: z.string().describe("O começo da chave, para reconhecê-la sem o segredo"),
    createdAt: z.string(),
    createdBy: z.string(),
    expiresAt: z.string(),
    lastUsedAt: z.string().nullable(),
    revoked: z.object({ by: z.string(), reason: z.string(), at: z.string() }).nullable(),
  })
  .describe("Uma chave de API de serviço, sem o segredo");

export type ApiKey = z.infer<typeof apiKeySchema>;

export const createApiKeyBodySchema = z
  .object({
    name: z.string().trim().min(1).max(100).describe("Para que serve (ex.: receptor de builds, CronJob do cluster prd)"),
    access: z.enum(["read", "write"]).describe("read: só consultas; write: consultas e cargas"),
    sources: z
      .array(z.string().trim().min(1).max(100))
      .max(50)
      .default([])
      .describe("Com write: as fontes (`source`) que a chave pode carregar. Vazio: qualquer fonte, e também apelidos e aposentadoria de escopo"),
    expiresInDays: z
      .number()
      .int()
      .refine((d) => (API_KEY_DAYS as readonly number[]).includes(d), `validade em dias: ${API_KEY_DAYS.join(", ")}`)
      .default(90)
      .describe(`Validade em dias (${API_KEY_DAYS.join(", ")})`),
  })
  .strict()
  .refine((b) => b.access === "write" || b.sources.length === 0, { message: "sources só vale com access write", path: ["sources"] });

export const revokeApiKeyBodySchema = z
  .object({ reason: z.string().trim().min(1).max(1000).describe("Por que a chave deixa de valer") })
  .strict();

export const apiKeyCreatedSchema = z
  .object({
    key: apiKeySchema,
    secret: z.string().describe("A chave, para `Authorization: Bearer`. Aparece só nesta resposta: a API guarda apenas o hash"),
  })
  .describe("A chave criada, com o segredo");

/** O que uma chave permite, além da identidade: o guarda confere a escrita e as rotas de carga, as fontes. */
export type ApiKeyGrant = { access: "read" | "write"; sources: string[] };

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");

const RETURN_KEY = `k {.id, .name, .access, .sources, .hint, .createdAt, .createdBy, .expiresAt, .lastUsedAt,
  revoked: CASE WHEN k.revokedAt IS NULL THEN null ELSE {by: k.revokedBy, reason: k.revokeReason, at: k.revokedAt} END} AS k`;

/**
 * Chaves de API de serviço, geradas na própria instância por quem administra (`ADMIN_USERS`). Cada uma é um nó
 * `:ApiKey` com o hash do segredo (o segredo aparece só na criação), quem a criou e quem a revogou, com o motivo.
 * Na requisição, a chave vira uma identidade de serviço com o nome dela, e o que ela permite (`ApiKeyGrant`).
 */
export class ApiKeyService {
  constructor(private readonly db: GraphDb) {}

  async create(req: z.infer<typeof createApiKeyBodySchema>, identity: Identity, now = new Date()): Promise<{ key: ApiKey; secret: string }> {
    const secret = API_KEY_PREFIX + randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + req.expiresInDays * 86_400_000).toISOString();
    await ensureConstraints(this.db);
    const res = await this.db.write(
      `CREATE (k:ApiKey {id: $id, name: $name, access: $access, sources: $sources, hint: $hint, hash: $hash,
         createdAt: $at, createdBy: $by, createdBySubject: $subject, expiresAt: $expiresAt, lastUsedAt: null})
       RETURN ${RETURN_KEY}`,
      {
        id: randomUUID(),
        name: req.name,
        access: req.access,
        sources: [...new Set(req.sources)].sort(),
        hint: `${secret.slice(0, API_KEY_PREFIX.length + 6)}…`,
        hash: hash(secret),
        at: now.toISOString(),
        by: who(identity),
        subject: identity.subject,
        expiresAt,
      },
    );
    return { key: res.records[0].get("k") as ApiKey, secret };
  }

  async list(): Promise<ApiKey[]> {
    const res = await this.db.read(`MATCH (k:ApiKey) RETURN ${RETURN_KEY} ORDER BY k.createdAt DESC`);
    return res.records.map((r) => r.get("k") as ApiKey);
  }

  async revoke(id: string, reason: string, identity: Identity, now = new Date()): Promise<ApiKey> {
    const res = await this.db.write(
      `MATCH (k:ApiKey {id: $id})
       SET k.revokedAt = coalesce(k.revokedAt, $at), k.revokedBy = coalesce(k.revokedBy, $by),
           k.revokedBySubject = coalesce(k.revokedBySubject, $subject), k.revokeReason = coalesce(k.revokeReason, $reason)
       RETURN ${RETURN_KEY}`,
      { id, at: now.toISOString(), by: who(identity), subject: identity.subject, reason },
    );
    if (res.records.length === 0) throw new ApiError(404, `Chave ${id} não encontrada`);
    return res.records[0].get("k") as ApiKey;
  }

  /** A identidade e o que a chave permite, ou null se ela não existe, venceu ou foi revogada. */
  async verify(secret: string, now = new Date()): Promise<{ identity: Identity; grant: ApiKeyGrant } | null> {
    const res = await this.db.read(
      `MATCH (k:ApiKey {hash: $hash}) WHERE k.revokedAt IS NULL AND k.expiresAt > $now
       RETURN k.id AS id, k.name AS name, k.access AS access, k.sources AS sources, k.lastUsedAt AS lastUsedAt`,
      { hash: hash(secret), now: now.toISOString() },
    );
    if (res.records.length === 0) return null;
    const k = res.records[0].toObject() as { id: string; name: string; access: "read" | "write"; sources: string[]; lastUsedAt: string | null };
    if (!k.lastUsedAt || now.getTime() - Date.parse(k.lastUsedAt) > LAST_USED_EVERY_MS) {
      // Não segura a requisição nem a derruba: o último uso é informação, não controle.
      this.db.write("MATCH (k:ApiKey {id: $id}) SET k.lastUsedAt = $now", { id: k.id, now: now.toISOString() }).catch(() => undefined);
    }
    return {
      identity: { kind: "service", subject: `api-key:${k.id}`, name: k.name, groups: [] },
      grant: { access: k.access, sources: k.sources },
    };
  }
}
