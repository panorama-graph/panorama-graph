import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { allowCors, requireSource } from "../auth/guard";
import { ANONYMOUS } from "../auth/identity";
import type { NodeService } from "../graph/NodeService";

export const aliasBodySchema = z.object({ alias: z.string().min(1), reason: z.string().optional() }).strict();

export const mergeBodySchema = z
  .object({
    from: z.string().min(1).describe("Nó que deixa de existir e vira apelido"),
    into: z.string().min(1).describe("Nó que permanece"),
    reason: z.string().min(1),
    actor: z.string().optional().describe("Obsoleto e ignorado: quem pede a mescla é a identidade da requisição"),
  })
  .strict();

export const retireNodeBodySchema = z
  .object({
    reason: z.string().min(1).max(1000).describe("Por que o nó deixou de existir"),
    evidence: z.string().min(1).max(2000).describe("Onde isso está registrado (ex.: o ticket da remoção)"),
    parts: z
      .array(z.string().min(1))
      .max(500)
      .optional()
      .describe("Partes do nó que deixam de existir junto (chaves de node_parts); as demais continuam"),
  })
  .strict();

/**
 * Identidade dos nós: apelidos, mescla e aposentadoria do nó. Quem pede é a identidade da requisição, registrada no
 * que ela pediu; só uma pessoa mescla ou aposenta nós. Com CORS, porque a pessoa faz isso pelo console.
 */
export function nodeRoutes(nodes: NodeService) {
  return async (fastify: FastifyInstance) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();
    allowCors(fastify, "/nodes/*");

    app.post(
      "/nodes/:key/aliases",
      {
        schema: {
          tags: ["identidade"],
          summary: "Registra um apelido para o nó (chave URL-encoded)",
          params: z.object({ key: z.string().min(1) }),
          body: aliasBodySchema,
        },
      },
      async (req, reply) => {
        requireSource(req);
        const res = await nodes.addAlias(req.params.key, req.body.alias, req.body.reason, req.identity ?? ANONYMOUS);
        return reply.code(res.created ? 201 : 200).send(res);
      },
    );

    app.post(
      "/nodes/merge",
      {
        schema: {
          tags: ["identidade"],
          summary: "Mescla dois nós do mesmo tipo, em nome de quem pede (auditado; só uma pessoa mescla)",
          body: mergeBodySchema,
        },
      },
      async (req) => nodes.merge(req.body.from, req.body.into, req.body.reason, req.identity ?? ANONYMOUS),
    );

    app.post(
      "/nodes/:key/retire",
      {
        schema: {
          tags: ["identidade"],
          summary: "O nó deixou de existir: o que as fontes afirmam sobre ele, e sobre as partes escolhidas, vira stale",
          description:
            "Em nome de quem pede (auditado; só uma pessoa aposenta um nó). Vale para todas as fontes e escopos, sem " +
            "apagar o histórico, e não é definitivo: a próxima carga de qualquer fonte que ainda afirme o nó o traz de " +
            "volta. As partes (node_parts) só vão junto se vierem em `parts`. 422: chave que não é parte do nó (details.foreign).",
          params: z.object({ key: z.string().min(1) }),
          body: retireNodeBodySchema,
        },
      },
      async (req) => nodes.retire(req.params.key, req.body.reason, req.body.evidence, req.body.parts ?? [], req.identity ?? ANONYMOUS),
    );
  };
}
