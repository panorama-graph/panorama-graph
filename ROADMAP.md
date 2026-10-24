# Roadmap — Panorama Graph

O que o grafo já faz e o que vem pela frente. Por que ele existe, e o que não deve virar, está no [PROPOSITO.md](api/PROPOSITO.md); o modelo, no [MODELO.md](api/MODELO.md); as regras de proveniência, no [PROVENIENCIA.md](api/PROVENIENCIA.md).

## O que já existe

- **Modelo fechado e versionado** (versão 12): arquitetura (domínios, sistemas, componentes, APIs, endpoints, tópicos, contratos, bancos e coleções, infraestrutura e ambientes, bibliotecas e tecnologias) e estrutura organizacional (níveis, grupos e pessoas), com a proveniência de cada fato.
- **API** com ingestão por retrato (com dry-run, e `inferred` para a carga feita por agente), curadoria dos fatos inferidos (confirmar, rejeitar e revogar), apelidos e união de nós, aposentadoria de escopo, retrato por versão implantada e retenção; consultas pelo MCP e pelo REST (`/v1`), com contrato versionado e OpenAPI. A lógica de cada consulta lê o grafo por uma interface, e o Cypher fica numa camada à parte, o que deixa uma troca de banco possível.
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
| Curadoria | Ver o que cada carga mudou, e confirmar, rejeitar, unir nós e aposentar escopo pelo console ([detalhe](#curadoria)) |
| Releases | CHANGELOG, imagens publicadas e CI do produto (lint, testes contra o Neo4j de teste) |
| Operação | Backup e restauração dentro dos limites do Neo4j Community, métricas de cargas e consultas, e limites de uso |
| Autorização | Papéis pelos grupos do provedor (quem lê, quem escreve, quem cura) e token por adaptador, que só escreve com a própria `source` e nos próprios escopos. A autenticação já existe: SSO por OIDC, tokens de serviço e o modo anônimo |
| Token nos adaptadores | O `graph-receiver` e os CLIs dos adaptadores mandando o token (`INGEST_TOKEN` ou o OIDC do CI) em `Authorization: Bearer` |
| MCP com login da pessoa | O fluxo de autorização do MCP (OAuth), para um cliente como o Claude Code entrar pelo SSO em vez de usar um token de serviço |

### Curadoria

Uma pessoa corrige o grafo sem recarregar nada: confirma ou rejeita o que um agente deduziu, junta nós duplicados e encerra escopos que deixaram de existir. A API já faz tudo isso: a carga declara o retrato como `inferred` quando um agente decidiu os fatos (até existir a autorização por adaptador, vale a palavra de quem carrega); a curadoria confirma, rejeita e revoga (`/v1/curation`), e só uma pessoa decide; e a API une nós, registra apelidos e aposenta escopos. O console só lê.

1. **Unir nós e apelidos pelo console**, a partir dos nós referenciados e da página do nó. O `actor` da união passa a vir da identidade da sessão, e não do corpo da requisição.
2. **Aposentar escopo pelo console**, na página de fontes, com o motivo; o `retiredBy` vem da identidade da sessão.
3. **O que cada carga mudou.** Cada carga passa a registrar quais fatos entraram, mudaram (propriedades ou evidência) e viraram stale nela; hoje guarda só as contagens. O console ganha uma visão da carga, aberta a partir da página de fontes:
   - o grafo, como na visão geral, com os nós e as relações tocados pela carga e a vizinhança deles, destacando o que entrou, o que mudou e o que saiu;
   - a lista de tudo que mudou, comparado ao retrato anterior da mesma fonte e escopo, com a evidência de cada fato;
   - confirmar ou rejeitar os fatos inferidos que entraram ou mudaram, um a um ou todos de uma vez, com um motivo. O que é observado e o que saiu só aparecem: não há o que aprovar.
   
   A carga continua valendo assim que entra: o inferido é contexto até alguém o avaliar, sem quarentena.

   A mesma lista serve aos agentes. A resposta da ingestão, inclusive do dry-run, traz o que entrou, o que mudou e o que viraria stale, e não só as contagens; e uma consulta (REST e MCP) devolve o que uma carga já feita mudou. A skill de ingestão nativa confere o dry-run antes de gravar: o que viraria stale é o que o agente afirmou na carga anterior e não repetiu agora, e ele confirma se a coisa deixou mesmo de existir ou se faltou na leitura.
4. **Ver a curadoria.** As decisões (confirmações, rejeições, uniões e aposentadorias) ficam consultáveis, com quem, quando e por quê, no console e nas consultas.

Quem pode curar: até a autorização, qualquer pessoa com sessão (que já escreve hoje) ou, na instância anônima, quem acessa; depois, o papel de quem cura. Um token de serviço não decide, por isso uma instância anônima com `INGEST_TOKEN` só cura depois de ligar o SSO.

## Perguntas em aberto

1. **Autorização:** que papéis existem e de quais grupos do provedor cada um vem; e se a regra "cada adaptador só escreve a própria `source`" vale também para o OIDC do CI (o projeto do token como a fonte).
