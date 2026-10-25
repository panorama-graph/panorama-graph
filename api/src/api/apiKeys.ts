import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { type ApiKeyService, createApiKeyBodySchema, revokeApiKeyBodySchema } from "../auth/apiKeys";
import { allowCors, type Auth } from "../auth/guard";
import type { Identity } from "../auth/identity";
import { ApiError } from "../errors";

/**
 * Chaves de API de serviço, geradas na instância. Só quem administra (`ADMIN_USERS`, com a sessão do SSO) cria, lista
 * e revoga: uma chave não gera outra. Com CORS, porque a pessoa as gerencia pelo console. A listagem não é consulta
 * (nem ferramenta do MCP): as chaves não são fatos do grafo.
 */
export function apiKeyRoutes(apiKeys: ApiKeyService, auth: Auth) {
  const admin = (req: FastifyRequest): Identity => {
    if (!auth.isAdmin(req.identity)) {
      throw new ApiError(
        403,
        auth.mode === "sso"
          ? "Só quem administra a instância (ADMIN_USERS) gerencia as chaves de API, com a sessão do SSO"
          : "As chaves de API pedem o SSO: sem ele, não há quem administre a instância",
      );
    }
    return req.identity!;
  };

  return async (fastify: FastifyInstance) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();
    allowCors(fastify, "/api-keys");
    allowCors(fastify, "/api-keys/*");

    app.get(
      "/api-keys",
      { schema: { tags: ["chaves de API"], summary: "As chaves de API da instância, sem os segredos (só quem administra)" } },
      async (req) => {
        admin(req);
        return { keys: await apiKeys.list() };
      },
    );

    app.post(
      "/api-keys",
      {
        schema: {
          tags: ["chaves de API"],
          summary: "Cria uma chave de API de serviço; o segredo vem só nesta resposta (só quem administra)",
          body: createApiKeyBodySchema,
        },
      },
      async (req, reply) => reply.code(201).send(await apiKeys.create(req.body, admin(req))),
    );

    app.post(
      "/api-keys/:id/revoke",
      {
        schema: {
          tags: ["chaves de API"],
          summary: "Revoga uma chave de API, com o motivo (só quem administra)",
          params: z.object({ id: z.string().min(1) }),
          body: revokeApiKeyBodySchema,
        },
      },
      async (req) => apiKeys.revoke(req.params.id, req.body.reason, admin(req)),
    );
  };
}
