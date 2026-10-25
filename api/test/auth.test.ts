import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import type { AuthConfig } from "../src/auth/config";
import { ApiKeyService } from "../src/auth/apiKeys";
import type { Identity } from "../src/auth/identity";
import { Signer } from "../src/auth/session";
import { createTestDb, silentLogger } from "./setup";

const db = createTestDb();
const CONSOLE = "http://localhost:5180";
const INGEST_TOKEN = "token-de-ingestao-de-teste";

/** Provedor OIDC falso: descoberta, chaves, token (o código "codigo-valido") e logout. */
class FakeIdp {
  issuer = "";
  nonce = "";
  private server!: Server;
  private key!: CryptoKey;
  private jwk!: object;

  async start() {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    this.key = privateKey;
    this.jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    this.server = createServer((req, res) => void this.handle(req.url ?? "", req, res));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    return new Promise((r) => this.server.close(r));
  }

  sign(claims: Record<string, unknown>, opts: { audience: string; issuer?: string; expiresIn?: string }) {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(opts.issuer ?? this.issuer)
      .setAudience(opts.audience)
      .setIssuedAt()
      .setExpirationTime(opts.expiresIn ?? "5m")
      .sign(this.key);
  }

  private async handle(url: string, req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) {
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url === "/.well-known/openid-configuration") {
      return json(200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        jwks_uri: `${this.issuer}/jwks`,
        end_session_endpoint: `${this.issuer}/logout`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (url === "/jwks") return json(200, { keys: [this.jwk] });
    if (url === "/token") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const form = new URLSearchParams(body);
      if (form.get("code") !== "codigo-valido" || !form.get("code_verifier")) return json(400, { error: "invalid_grant" });
      const idToken = await this.sign(
        { sub: "pessoa-1", name: "Maria Silva", preferred_username: "maria", email: "maria@example.com", groups: ["arquitetura", "plataforma"], nonce: this.nonce },
        { audience: "panorama" },
      );
      return json(200, { access_token: "at", token_type: "Bearer", expires_in: 300, id_token: idToken });
    }
    return json(404, {});
  }
}

const idp = new FakeIdp();
const apps: FastifyInstance[] = [];

async function app(auth: AuthConfig) {
  const a = await buildApp({ db, logger: silentLogger, corsOrigins: [CONSOLE], auth });
  apps.push(a);
  return a;
}

function ssoConfig(): AuthConfig {
  return {
    sso: {
      issuer: idp.issuer,
      allowHttp: false,
      clientId: "panorama",
      clientSecret: "segredo",
      scopes: "openid profile email",
      groupsClaim: "groups",
      publicUrl: "http://localhost:3200",
      sessionSecret: "x".repeat(32),
      sessionTtlSeconds: 3600,
      sameSite: "lax",
    },
    jwt: { issuers: [idp.issuer], audience: "panorama-graph", groupsClaim: "groups" },
  };
}

const cookieOf = (setCookie: string | string[] | undefined, name: string) =>
  [setCookie ?? []].flat().find((c) => c.startsWith(`${name}=`))?.split(";")[0];

beforeAll(() => idp.start());
afterAll(async () => {
  await Promise.all(apps.map((a) => a.close()));
  await idp.stop();
  await db.close();
});

describe("modo anônimo", () => {
  test("sem SSO, toda requisição é da identidade anônima, e o login não existe", async () => {
    const a = await app({});
    expect((await a.inject({ method: "GET", url: "/v1/auth/me" })).json()).toEqual({
      mode: "anonymous",
      identity: { kind: "anonymous", subject: "anonymous", name: "Anônimo", groups: [] },
      admin: false,
    });
    expect((await a.inject({ method: "GET", url: "/v1/schema" })).statusCode).toBe(200);
    expect((await a.inject({ method: "POST", url: "/v1/ingest", payload: {} })).statusCode).toBe(400); // passou do guarda
    expect((await a.inject({ method: "GET", url: "/v1/auth/login" })).statusCode).toBe(404);
  });

  test("com INGEST_TOKEN, a leitura segue aberta e a escrita exige o token", async () => {
    const a = await app({ ingestToken: INGEST_TOKEN });
    expect((await a.inject({ method: "GET", url: "/v1/schema" })).statusCode).toBe(200);

    const denied = await a.inject({ method: "POST", url: "/v1/ingest", payload: {} });
    expect(denied.statusCode).toBe(401);
    expect(denied.json()).toMatchObject({ code: "unauthorized", status: 401 });
    expect(denied.headers["www-authenticate"]).toContain("Bearer");
    expect((await a.inject({ method: "POST", url: "/v1/nodes/merge", payload: {} })).statusCode).toBe(401);

    const ok = await a.inject({ method: "POST", url: "/v1/ingest", payload: {}, headers: { authorization: `Bearer ${INGEST_TOKEN}` } });
    expect(ok.statusCode).toBe(400);

    const wrong = await a.inject({ method: "GET", url: "/v1/schema", headers: { authorization: "Bearer outro-token-qualquer" } });
    expect(wrong.statusCode).toBe(401);
    expect((await a.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
  });
});

describe("SSO", () => {
  test("sem sessão, só o público responde; o 401 do console vem com CORS para o navegador ler", async () => {
    const a = await app(ssoConfig());
    expect((await a.inject({ method: "GET", url: "/v1/auth/me" })).json()).toEqual({ mode: "sso", identity: null, admin: false });
    expect((await a.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await a.inject({ method: "GET", url: "/v1/openapi.json" })).statusCode).toBe(200);
    expect((await a.inject({ method: "GET", url: "/v1/schema" })).statusCode).toBe(401);
    expect((await a.inject({ method: "POST", url: "/mcp", payload: {} })).statusCode).toBe(401);

    const query = await a.inject({ method: "POST", url: "/v1/queries/people_list", payload: {}, headers: { origin: CONSOLE } });
    expect(query.statusCode).toBe(401);
    expect(query.headers["access-control-allow-origin"]).toBe(CONSOLE);
    expect(query.headers["access-control-allow-credentials"]).toBe("true");
  });

  test("login: vai ao provedor com PKCE, volta com a sessão e a pessoa com os grupos", async () => {
    const a = await app(ssoConfig());
    const start = await a.inject({ method: "GET", url: `/v1/auth/login?returnTo=${encodeURIComponent(`${CONSOLE}/componentes`)}` });
    expect(start.statusCode).toBe(302);
    const authorize = new URL(start.headers.location as string);
    expect(authorize.origin + authorize.pathname).toBe(`${idp.issuer}/authorize`);
    expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
      client_id: "panorama",
      redirect_uri: "http://localhost:3200/v1/auth/callback",
      response_type: "code",
      code_challenge_method: "S256",
      scope: "openid profile email",
    });
    const login = cookieOf(start.headers["set-cookie"], "pg_login")!;
    expect(start.headers["set-cookie"]).toEqual(expect.arrayContaining([expect.stringContaining("HttpOnly")]));

    idp.nonce = authorize.searchParams.get("nonce")!;
    const state = authorize.searchParams.get("state")!;
    const back = await a.inject({ method: "GET", url: `/v1/auth/callback?code=codigo-valido&state=${state}`, headers: { cookie: login } });
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toBe(`${CONSOLE}/componentes`);
    const session = cookieOf(back.headers["set-cookie"], "pg_session")!;
    expect(session).toBeDefined();

    expect((await a.inject({ method: "GET", url: "/v1/schema", headers: { cookie: session } })).statusCode).toBe(200);
    expect((await a.inject({ method: "GET", url: "/v1/auth/me", headers: { cookie: session } })).json()).toEqual({
      mode: "sso",
      identity: {
        kind: "person",
        subject: "pessoa-1",
        issuer: idp.issuer,
        name: "Maria Silva",
        username: "maria",
        email: "maria@example.com",
        groups: ["arquitetura", "plataforma"],
      },
      admin: false,
    });

    // A sessão adulterada não vale.
    const forged = session.replace(/^pg_session=./, (m) => m.slice(0, -1) + (m.endsWith("A") ? "B" : "A"));
    expect((await a.inject({ method: "GET", url: "/v1/schema", headers: { cookie: forged } })).statusCode).toBe(401);
  });

  test("volta do provedor que não confere: para o console com a mensagem, sem sessão", async () => {
    const a = await app(ssoConfig());
    const start = await a.inject({ method: "GET", url: "/v1/auth/login" });
    const login = cookieOf(start.headers["set-cookie"], "pg_login")!;
    const back = await a.inject({ method: "GET", url: "/v1/auth/callback?code=codigo-valido&state=outro", headers: { cookie: login } });
    expect(back.statusCode).toBe(302);
    const to = new URL(back.headers.location as string);
    expect(to.origin).toBe(CONSOLE);
    expect(to.searchParams.get("loginError")).toBeTruthy();
    expect(cookieOf(back.headers["set-cookie"], "pg_session")).toBeUndefined();

    const expired = await a.inject({ method: "GET", url: "/v1/auth/callback?code=codigo-valido&state=x" });
    expect(new URL(expired.headers.location as string).searchParams.get("loginError")).toContain("Entre de novo");
  });

  test("returnTo de outra origem é ignorado: volta para o console", async () => {
    const a = await app(ssoConfig());
    const start = await a.inject({ method: "GET", url: "/v1/auth/logout?returnTo=https%3A%2F%2Fmalicioso.example%2F" });
    const end = new URL(start.headers.location as string);
    expect(end.origin + end.pathname).toBe(`${idp.issuer}/logout`);
    expect(end.searchParams.get("post_logout_redirect_uri")).toBe(CONSOLE);
    expect(end.searchParams.get("client_id")).toBe("panorama");
    expect(cookieOf(start.headers["set-cookie"], "pg_session")).toBe("pg_session=");
  });

  test("token de serviço: JWT de emissor confiável e com a audiência certa", async () => {
    const a = await app(ssoConfig());
    const bearer = async (token: string) =>
      (await a.inject({ method: "GET", url: "/v1/schema", headers: { authorization: `Bearer ${token}` } })).statusCode;
    expect(await bearer(await idp.sign({ sub: "ci:catalogo" }, { audience: "panorama-graph" }))).toBe(200);
    expect(await bearer(await idp.sign({ sub: "ci:catalogo" }, { audience: "outra-api" }))).toBe(401);
    expect(await bearer(await idp.sign({ sub: "ci:catalogo" }, { audience: "panorama-graph", issuer: "https://desconhecido.example" }))).toBe(401);
    expect(await bearer(await idp.sign({ sub: "ci:catalogo" }, { audience: "panorama-graph", expiresIn: "-1m" }))).toBe(401);
    expect(await bearer("nao-e-jwt")).toBe(401);
  });
});

describe("chaves de API", () => {
  const person = (username: string, email?: string): Identity => ({
    kind: "person",
    subject: `sub-${username}`,
    issuer: "https://sso.example",
    name: username,
    username,
    ...(email ? { email } : {}),
    groups: [],
  });
  /** O cookie da sessão da pessoa, assinado com o segredo da instância de teste. */
  const session = (identity: Identity) => `pg_session=${new Signer("x".repeat(32)).sign({ identity }, 3600)}`;
  const admins = () => app({ ...ssoConfig(), admins: ["Maria", "joao@example.com"] });
  const create = (a: FastifyInstance, cookie: string, body: Record<string, unknown>) =>
    a.inject({ method: "POST", url: "/v1/api-keys", payload: body, headers: { cookie } });
  const snapshot = (source: string) => ({ source, scope: { component: "chave-teste" }, observedAt: new Date().toISOString(), nodes: [], relations: [] });
  const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

  test("quem está em ADMIN_USERS, pelo nome de usuário ou pelo e-mail, administra; os demais não", async () => {
    const a = await admins();
    const me = async (identity: Identity) => (await a.inject({ method: "GET", url: "/v1/auth/me", headers: { cookie: session(identity) } })).json().admin;
    expect(await me(person("maria"))).toBe(true);
    expect(await me(person("joao", "JOAO@example.com"))).toBe(true);
    expect(await me(person("ana", "ana@example.com"))).toBe(false);

    for (const cookie of [session(person("ana")), ""]) {
      const res = await a.inject({ method: "GET", url: "/v1/api-keys", headers: { cookie } });
      expect(res.statusCode).toBe(cookie ? 403 : 401);
    }
    // Um token de serviço, nem com o mesmo nome de usuário, administra.
    const token = await idp.sign({ sub: "maria", preferred_username: "maria" }, { audience: "panorama-graph" });
    expect((await a.inject({ method: "GET", url: "/v1/api-keys", headers: bearer(token) })).statusCode).toBe(403);
    // Sem SSO, ninguém administra.
    const anon = await app({ admins: ["anonymous"] });
    expect((await anon.inject({ method: "GET", url: "/v1/api-keys" })).json().error).toContain("pedem o SSO");
  });

  test("a chave criada aparece uma vez, lê e escreve como serviço com o nome dela, e some ao ser revogada", async () => {
    const a = await admins();
    const cookie = session(person("maria"));
    const res = await create(a, cookie, { name: "receptor de builds", access: "write" });
    expect(res.statusCode).toBe(201);
    const { key, secret } = res.json();
    expect(secret).toMatch(/^pgk_[A-Za-z0-9_-]{43}$/);
    expect(key).toMatchObject({ name: "receptor de builds", access: "write", sources: [], createdBy: "maria", lastUsedAt: null, revoked: null });
    expect(key.hint).toBe(`${secret.slice(0, 10)}…`);
    expect(Date.parse(key.expiresAt) - Date.parse(key.createdAt)).toBe(90 * 86_400_000);

    const listed = (await a.inject({ method: "GET", url: "/v1/api-keys", headers: { cookie } })).json().keys;
    const mine = listed.find((k: { id: string }) => k.id === key.id);
    expect(mine).toEqual(key);
    expect(JSON.stringify(listed)).not.toContain(secret.slice(10));

    expect((await a.inject({ method: "GET", url: "/v1/schema", headers: bearer(secret) })).statusCode).toBe(200);
    const load = await a.inject({ method: "POST", url: "/v1/ingest", payload: snapshot("teste-chave"), headers: bearer(secret) });
    expect(load.statusCode).toBe(200);
    const loads = await a.inject({ method: "POST", url: "/v1/queries/load_get", payload: { load: load.json().loadId }, headers: bearer(secret) });
    expect(loads.json().load.loadedBy).toBe("receptor de builds");
    const me = (await a.inject({ method: "GET", url: "/v1/auth/me", headers: bearer(secret) })).json();
    expect(me).toEqual({ mode: "sso", identity: { kind: "service", subject: `api-key:${key.id}`, name: "receptor de builds", groups: [] }, admin: false });
    // Uma chave não gera outra.
    expect((await a.inject({ method: "POST", url: "/v1/api-keys", payload: { name: "x", access: "read" }, headers: bearer(secret) })).statusCode).toBe(403);

    const revoked = await a.inject({ method: "POST", url: `/v1/api-keys/${key.id}/revoke`, payload: { reason: "vazou no log" }, headers: { cookie } });
    expect(revoked.json().revoked).toMatchObject({ by: "maria", reason: "vazou no log" });
    const after = await a.inject({ method: "GET", url: "/v1/schema", headers: bearer(secret) });
    expect(after.statusCode).toBe(401);
    expect(after.json().error).toBe("Chave de API inválida, vencida ou revogada");
    expect((await a.inject({ method: "POST", url: "/v1/api-keys/nao-existe/revoke", payload: { reason: "x" }, headers: { cookie } })).statusCode).toBe(404);
  });

  test("chave só de leitura não escreve, e a restrita a fontes só carrega as dela", async () => {
    const a = await admins();
    const cookie = session(person("maria"));
    const reader = (await create(a, cookie, { name: "painel", access: "read" })).json().secret;
    expect((await a.inject({ method: "POST", url: "/v1/queries/sources_status", payload: {}, headers: bearer(reader) })).statusCode).toBe(200);
    const denied = await a.inject({ method: "POST", url: "/v1/ingest", payload: snapshot("teste-chave"), headers: bearer(reader) });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('A chave de API "painel" só lê');

    const deployer = (await create(a, cookie, { name: "cluster prd", access: "write", sources: ["teste-chave", "teste-chave"] })).json();
    expect(deployer.key.sources).toEqual(["teste-chave"]);
    const auth = bearer(deployer.secret);
    expect((await a.inject({ method: "POST", url: "/v1/ingest", payload: snapshot("teste-chave"), headers: auth })).statusCode).toBe(200);
    const other = await a.inject({ method: "POST", url: "/v1/ingest", payload: snapshot("service-catalog"), headers: auth });
    expect(other.statusCode).toBe(403);
    expect(other.json().error).toBe('A chave de API "cluster prd" não carrega a fonte service-catalog (só teste-chave)');
    const retire = { scope: { component: "chave-teste" }, observedAt: new Date().toISOString(), reason: "x", evidence: "x" };
    expect((await a.inject({ method: "POST", url: "/v1/scopes/retire", payload: retire, headers: auth })).statusCode).toBe(403);
    expect((await a.inject({ method: "POST", url: "/v1/nodes/component%3Ax/aliases", payload: { alias: "component:y" }, headers: auth })).statusCode).toBe(403);

    expect((await create(a, cookie, { name: "x", access: "read", sources: ["a"] })).statusCode).toBe(400);
    expect((await create(a, cookie, { name: "x", access: "write", expiresInDays: 1000 })).statusCode).toBe(400);
  });

  test("chave vencida não vale, e o último uso fica registrado", async () => {
    const keys = new ApiKeyService(db);
    const old = await keys.create({ name: "vencida", access: "read", sources: [], expiresInDays: 30 }, person("maria"), new Date(Date.now() - 31 * 86_400_000));
    expect(await keys.verify(old.secret)).toBeNull();

    const fresh = await keys.create({ name: "nova", access: "read", sources: [], expiresInDays: 30 }, person("maria"));
    expect((await keys.verify(fresh.secret))?.grant).toEqual({ access: "read", sources: [] });
    await expect
      .poll(async () => (await keys.list()).find((k) => k.id === fresh.key.id)?.lastUsedAt)
      .toBeTruthy();
  });
});

describe("Signer", () => {
  test("recusa valor adulterado, de outro segredo ou vencido", () => {
    const signer = new Signer("a".repeat(32));
    const value = signer.sign({ x: 1 }, 60);
    expect(signer.verify<{ x: number }>(value)?.x).toBe(1);
    expect(signer.verify(value.replace(/\.(.)/, (_, c) => `.${c === "a" ? "b" : "a"}`))).toBeNull();
    expect(new Signer("b".repeat(32)).verify(value)).toBeNull();
    expect(signer.verify(signer.sign({ x: 1 }, -1))).toBeNull();
    expect(signer.verify("lixo")).toBeNull();
  });
});
