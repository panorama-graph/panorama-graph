import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { allowCors } from "../auth/guard";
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

/**
 * Identidade dos nós: apelidos e mescla. Quem pede é a identidade da requisição, registrada no apelido e na mescla;
 * só uma pessoa mescla nós. Com CORS, porque a pessoa faz isso pelo console.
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
  };
}
