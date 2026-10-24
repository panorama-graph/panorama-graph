# Roadmap — Panorama Graph

O que o grafo já faz e o que vem pela frente. Por que ele existe, e o que não deve virar, está no [PROPOSITO.md](api/PROPOSITO.md); o modelo, no [MODELO.md](api/MODELO.md); as regras de proveniência, no [PROVENIENCIA.md](api/PROVENIENCIA.md).

## O que já existe

- **Modelo fechado e versionado** (versão 12): arquitetura (domínios, sistemas, componentes, APIs, endpoints, tópicos, contratos, bancos e coleções, infraestrutura e ambientes, bibliotecas e tecnologias) e estrutura organizacional (níveis, grupos e pessoas), com a proveniência de cada fato.
- **API** com ingestão por retrato (com dry-run), apelidos e união de nós, aposentadoria de escopo, retrato por versão implantada e retenção; consultas pelo MCP e pelo REST (`/v1`), com contrato versionado e OpenAPI. A lógica de cada consulta lê o grafo por uma interface, e o Cypher fica numa camada à parte, o que deixa uma troca de banco possível.
- **Autenticação:** login pelo SSO da organização (OIDC), tokens de serviço (token de ingestão e JWTs de emissores confiáveis, como o OIDC do CI) e o modo anônimo, para quem não liga o SSO.
- **Console** de leitura: visão geral e vizinhança, componentes, quem usa, organograma, fontes e cargas, divergências e nós referenciados.
- **SDK em TypeScript** (`@panorama-graph/sdk`): tipos e modelo gerados do contrato, receitas de chave e cliente.
- **Adaptadores:** `graph-publish` (a arquitetura do build), `graph-receiver` (recebe os pacotes do plugin Gradle), `graph-deployments` (o que roda em cada ambiente, lido do cluster) e `graph-seed` (carga à mão em YAML).
- **Plugin Gradle** e biblioteca de teste para Spring, que geram a descrição da arquitetura no build.
- **Exemplo de adaptador próprio** (`example-seed`) e a organização de exemplo ACME Bank.
- **Skills de agente:** a ingestão nativa, que conhece o modelo e carrega o que o agente descobre no código e nos acessos que tiver, e a carga manual dos artefatos de build pelo receptor.

## Próximos passos

| Item | O que é |
|---|---|
| SDKs em Java e Python | Em `sdks/java` e `sdks/python`, gerados do mesmo contrato e com as mesmas receitas de chave do SDK em TypeScript |
| Adaptadores de leitura central | `gitlab`, `directory`, `service-catalog`, `k8s-infra`, `k8s-routes` e `service-config`, e um importador do Backstage, cujo vocabulário o modelo já segue |
| Curadoria | Gravar fatos inferidos; confirmar e rejeitar inferidos, unir nós e aposentar escopo pelo console ([detalhe](#curadoria)) |
| Releases | CHANGELOG, imagens publicadas e CI do produto (lint, testes contra o Neo4j de teste) |
| Operação | Backup e restauração dentro dos limites do Neo4j Community, métricas de cargas e consultas, e limites de uso |
| Autorização | Papéis pelos grupos do provedor (quem lê, quem escreve, quem cura) e token por adaptador, que só escreve com a própria `source` e nos próprios escopos. A autenticação já existe: SSO por OIDC, tokens de serviço e o modo anônimo |
| Token nos adaptadores | O `graph-receiver` e os CLIs dos adaptadores mandando o token (`INGEST_TOKEN` ou o OIDC do CI) em `Authorization: Bearer` |
| MCP com login da pessoa | O fluxo de autorização do MCP (OAuth), para um cliente como o Claude Code entrar pelo SSO em vez de usar um token de serviço |

### Curadoria

Uma pessoa corrige o grafo sem recarregar nada: confirma ou rejeita o que um agente deduziu, junta nós duplicados e encerra escopos que deixaram de existir. Hoje a API já une nós (`POST /v1/nodes/merge`), registra apelidos e aposenta escopos (`POST /v1/scopes/retire`), mas o console só lê. Também não existe fato `inferred`: o `/ingest` grava tudo como `observed`, inclusive a carga da skill de ingestão nativa, ao contrário do que dizem o [README](README.md) e o [PROVENIENCIA.md](api/PROVENIENCIA.md).

1. **Retrato inferido.** O payload da ingestão ganha `state: "inferred"`, que vale para a carga inteira; sem ele, é `observed`. A skill de ingestão nativa sempre manda `inferred`. Até existir a autorização por adaptador, vale a palavra de quem carrega.
2. **Confirmar.** Confirmar um fato inferido (uma relação ou a existência de um nó) cria uma afirmação `confirmed` da fonte `curadoria`, com quem confirmou (a identidade da sessão), quando, o motivo e a evidência da afirmação inferida. A confirmação vale para a relação lógica, não para a afirmação do agente: se ele deixar de afirmar o fato, ela continua. Desfazer é revogar a confirmação, que fica stale com quem revogou e por quê.
3. **Rejeitar.** A pessoa diz que um fato inferido está errado. A rejeição é da relação lógica (ou do nó), registrada pela `curadoria` com quem, quando e por quê. As consultas deixam de mostrar as afirmações `inferred` dela, inclusive as que uma recarga trouxer de novo; quem quiser vê-las pede (como o `includeStale`). Fato observado não se rejeita: corrige-se na fonte. É mudança do modelo (versão 13). A rejeição também se revoga.
4. **Unir nós e apelidos pelo console**, a partir dos nós referenciados e da página do nó. O `actor` da união passa a vir da identidade da sessão, e não do corpo da requisição.
5. **Aposentar escopo pelo console**, na página de fontes, com o motivo; o `retiredBy` vem da identidade da sessão.
6. **O que cada carga mudou.** Cada carga passa a registrar quais fatos entraram, mudaram (propriedades ou evidência) e viraram stale nela; hoje guarda só as contagens. O console ganha uma visão da carga, aberta a partir da página de fontes:
   - o grafo, como na visão geral, com os nós e as relações tocados pela carga e a vizinhança deles, destacando o que entrou, o que mudou e o que saiu;
   - a lista de tudo que mudou, comparado ao retrato anterior da mesma fonte e escopo, com a evidência de cada fato;
   - confirmar ou rejeitar os fatos inferidos que entraram ou mudaram, um a um ou todos de uma vez, com um motivo. O que é observado e o que saiu só aparecem: não há o que aprovar.
   
   A carga continua valendo assim que entra: o inferido é contexto até alguém o avaliar, sem quarentena.

   A mesma lista serve aos agentes. A resposta da ingestão, inclusive do dry-run, traz o que entrou, o que mudou e o que viraria stale, e não só as contagens; e uma consulta (REST e MCP) devolve o que uma carga já feita mudou. A skill de ingestão nativa confere o dry-run antes de gravar: o que viraria stale é o que o agente afirmou na carga anterior e não repetiu agora, e ele confirma se a coisa deixou mesmo de existir ou se faltou na leitura.
7. **Ver a curadoria.** As decisões (confirmações, rejeições, uniões e aposentadorias) ficam consultáveis, com quem, quando e por quê, no console e nas consultas.

Quem pode curar: até a autorização, qualquer pessoa com sessão (que já escreve hoje); depois, o papel de quem cura.

## Perguntas em aberto

1. **Autorização:** que papéis existem e de quais grupos do provedor cada um vem; e se a regra "cada adaptador só escreve a própria `source`" vale também para o OIDC do CI (o projeto do token como a fonte).
