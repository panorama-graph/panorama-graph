import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { CurationService, CurationTarget } from "../graph/CurationService";
import { allowCors } from "../auth/guard";
import { ANONYMOUS } from "../auth/identity";
import { RELATION_TYPE_NAMES, type RelationType } from "../model/model";

const relationTarget = z
  .object({
    type: z.enum(RELATION_TYPE_NAMES as [RelationType, ...RelationType[]]),
    from: z.string().min(1).describe("Chave (ou apelido) do nó de origem"),
    to: z.string().min(1).describe("Chave (ou apelido) do nó de destino"),
    identity: z
      .record(z.union([z.string(), z.number(), z.boolean()]))
      .optional()
      .describe("Propriedades de identidade da relação, quando o tipo tem (ex.: DEPLOYED_IN: commit)"),
  })
  .strict();

export const curationBodySchema = z
  .object({
    relation: relationTarget.optional().describe("A relação lógica sobre a qual se decide"),
    node: z.string().min(1).optional().describe("Ou: o nó cuja existência se decide"),
    reason: z.string().min(1).max(2000).describe("Por que a pessoa decidiu assim"),
  })
  .strict()
  .refine((b) => (b.relation ? 1 : 0) + (b.node ? 1 : 0) === 1, { message: "informe relation ou node, um dos dois" })
  .describe("Uma decisão sobre um fato inferido: a relação ou o nó, e o motivo");

export const revokeBodySchema = z
  .object({ reason: z.string().min(1).max(2000).describe("Por que a decisão deixa de valer") })
  .strict();

type CurationBody = z.infer<typeof curationBodySchema>;

const targetOf = (b: CurationBody): CurationTarget => (b.relation ? { relation: b.relation } : { node: b.node as string });

/**
 * Curadoria: confirmar ou rejeitar um fato inferido, e revogar a decisão. Quem decide é a identidade da requisição,
 * e só uma pessoa decide (a instância anônima conta como uma). Com CORS, porque quem decide é a pessoa no console.
 */
export function curationRoutes(curation: CurationService) {
  return async (fastify: FastifyInstance) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();
    allowCors(fastify, "/curation/*");

    app.post(
      "/curation/confirm",
      {
        schema: {
          tags: ["curadoria"],
          summary: "Confirma um fato inferido: cria uma afirmação confirmed da fonte curadoria",
          body: curationBodySchema,
        },
      },
      async (req, reply) => reply.code(201).send(await curation.confirm(targetOf(req.body), req.body.reason, req.identity ?? ANONYMOUS)),
    );

    app.post(
      "/curation/reject",
      {
        schema: {
          tags: ["curadoria"],
          summary: "Rejeita um fato inferido: as afirmações inferidas dele saem do retrato, inclusive as de cargas futuras",
          body: curationBodySchema,
        },
      },
      async (req, reply) => reply.code(201).send(await curation.reject(targetOf(req.body), req.body.reason, req.identity ?? ANONYMOUS)),
    );

    app.post(
      "/curation/:id/revoke",
      {
        schema: {
          tags: ["curadoria"],
          summary: "Revoga uma confirmação ou uma rejeição",
          params: z.object({ id: z.string().min(1) }),
          body: revokeBodySchema,
        },
      },
      async (req) => curation.revoke(req.params.id, req.body.reason, req.identity ?? ANONYMOUS),
    );
  };
}
