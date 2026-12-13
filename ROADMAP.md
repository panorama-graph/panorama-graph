# Roadmap — Panorama Graph

O que o grafo já faz e o que vem pela frente. Por que ele existe, e o que não deve virar, está no [PROPOSITO.md](api/PROPOSITO.md); o modelo, no [MODELO.md](api/MODELO.md); as regras de proveniência, no [PROVENIENCIA.md](api/PROVENIENCIA.md).

## O que já existe

- **Modelo fechado e versionado** (versão 14): arquitetura (domínios, sistemas, componentes, APIs, endpoints, tópicos, contratos, bancos e coleções, a infraestrutura que o código usa, sem ambiente, e a de cada ambiente, bibliotecas e tecnologias, canais), estrutura organizacional (níveis, grupos e pessoas) e o vocabulário da organização (níveis de domínio, tipos de componente com o alcance, tipos de canal), com a proveniência de cada fato.
- **API** com ingestão por retrato (com dry-run, e `inferred` para a carga feita por agente), o registro do que cada carga mudou (na resposta da ingestão, inclusive no dry-run, e na consulta `load_get`), curadoria dos fatos inferidos (confirmar, rejeitar e revogar), apelidos e mescla de nós, aposentadoria de escopo, retrato por versão implantada e retenção; consultas pelo MCP e pelo REST (`/v1`), com contrato versionado e OpenAPI. A lógica de cada consulta lê o grafo por uma interface, e o Cypher fica numa camada à parte, o que deixa uma troca de banco possível.
- **Autenticação:** login pelo SSO da organização (OIDC), tokens de serviço (token de ingestão, chaves de API geradas no console e JWTs de emissores confiáveis, como o OIDC do CI) e o modo anônimo, para quem não liga o SSO. Quem administra a instância (`ADMIN_USERS`, por nome de usuário ou e-mail) gera e revoga as chaves de API, que só consultam ou também carregam, opcionalmente só as fontes escolhidas.
- **Console:** visão geral (aberta no mapa de domínios, com um filtro por nível de domínio, com os níveis vindos da carga, e a direção das dependências) e vizinhança, componentes (com os filtros por tipo da organização e por canal), canais, quem usa, organograma, fontes e cargas (com a aposentadoria de escopo), divergências e nós referenciados; e a página de cada carga, com o que ela mudou em grafo e em lista, onde se confirmam ou rejeitam os fatos inferidos, um a um ou em lote; e a curadoria dos nós (mesclar com outro nó, registrar apelido e aposentar o que deixou de existir), na página do nó e em nós referenciados, em nome de quem está na sessão.
- **SDK em TypeScript** (`@panorama-graph/sdk`): tipos e modelo gerados do contrato, receitas de chave e cliente.
- **Adaptadores:** `graph-publish` (a arquitetura do build), `graph-receiver` (recebe os pacotes do plugin Gradle), `graph-deployments` (o que roda em cada ambiente, lido do cluster) e `graph-seed` (carga à mão em YAML); todos mandam o token da API (`GRAPH_TOKEN`, client credentials renovadas ou o OIDC do GitHub Actions), e o receptor grava com a credencial dele.
- **Plugin Gradle** e biblioteca de teste para Spring, que geram a descrição da arquitetura no build.
- **Exemplo de adaptador próprio** (`example-seed`) e a organização de exemplo ACME Bank.
- **Skills de agente:** a ingestão nativa, que conhece o modelo e carrega o que o agente descobre no repositório de um componente, sem ambiente; a carga manual dos artefatos de build pelo receptor; a de modelo, que ajuda a decidir como representar a organização no grafo; a de adaptador, que ajuda a escrever o adaptador de uma fonte da organização; e a do agente, que ajuda a usar e estender o `panorama-graph-agent`.
- **Agente de análise** (`panorama-graph-agent`): CLI que delega a análise de cada componente a um subagente, com as skills, o MCP do grafo, o GitLab, o contexto da organização (framework corporativo, convenções), fontes próprias e MCPs configuráveis, em qualquer provedor de LLM; propõe retratos da fonte `agent-code-analysis`, `inferred`, conferidos por dry-run, e só envia com confirmação.

## Próximos passos

| Item | O que é |
|---|---|
| SDKs em Java e Python | Em `sdks/java` e `sdks/python`, gerados do mesmo contrato e com as mesmas receitas de chave do SDK em TypeScript |
| Adaptadores de leitura central | `gitlab`, `directory`, `service-catalog`, `k8s-infra`, `k8s-routes` e `service-config`, e um importador do Backstage, cujo vocabulário o modelo já segue |
| Curadoria | Ver as decisões da curadoria ([detalhe](#curadoria)) |
| Releases | CHANGELOG, imagens publicadas e CI do produto (lint, testes contra o Neo4j de teste) |
| Operação | Backup e restauração dentro dos limites do Neo4j Community, métricas de cargas e consultas, e limites de uso |
| Autorização | Papéis pelos grupos do provedor (quem lê, quem escreve, quem cura, e quem administra, ao lado do `ADMIN_USERS`) e a restrição de fonte e escopo para os demais tokens de serviço, como já existe na chave de API com fontes. A autenticação já existe: SSO por OIDC, tokens de serviço, chaves de API e o modo anônimo |
| MCP com login da pessoa | O fluxo de autorização do MCP (OAuth), para um cliente como o Claude Code entrar pelo SSO em vez de usar um token de serviço |

### Curadoria

Uma pessoa corrige o grafo sem recarregar nada: confirma ou rejeita o que um agente deduziu, junta nós duplicados e tira do retrato o que deixou de existir. A API já faz tudo isso: a carga declara o retrato como `inferred` quando um agente decidiu os fatos (até existir a autorização por adaptador, vale a palavra de quem carrega); a curadoria confirma, rejeita e revoga (`/v1/curation`), e só uma pessoa decide; e a API mescla nós, registra apelidos e aposenta nós e escopos.

Cada carga registra o que mudou: os fatos que entraram, mudaram (evidência, propriedades ou estado, com o valor de antes) e viraram stale, comparados ao retrato anterior da mesma fonte e escopo. A lista vem na resposta da ingestão, inclusive no dry-run, e na consulta `load_get` (REST e MCP), cada fato com a decisão vigente da curadoria; a skill de ingestão nativa a confere antes de gravar. No console, a página da carga (aberta de Fontes, que por padrão só lista as cargas que mudaram algo) mostra as mudanças em grafo e em lista e confirma, rejeita ou revoga os fatos inferidos, um a um ou em lote, com o motivo. A carga vale assim que entra: o inferido é contexto até alguém o avaliar, sem quarentena. Cargas anteriores a esse registro só têm as contagens. Nós duplicados se mesclam pelo console (o menu Curadoria da página do nó, e o Mesclar em nós referenciados), com o motivo: a pessoa escolhe qual nó fica, e o outro vira apelido dele. O apelido e a mescla ficam em nome de quem os pediu (a identidade da requisição; o `actor` do corpo é ignorado), e só uma pessoa mescla. O que deixou de existir se aposenta pelo console, pelo nó ("Deixou de existir…" no menu Curadoria): o nó e as partes dele (`node_parts`: o repositório, as APIs e os endpoints, os tópicos em que só ele publica), já marcadas, viram stale em todas as fontes, com o motivo e a evidência, em nome de quem pediu (só uma pessoa aposenta um nó). Não é definitivo: a próxima carga de uma fonte que ainda o afirme o traz de volta, e a janela mostra quem são (`node_scopes`). O escopo inteiro, quando o lugar acabou (namespace, catálogo), se aposenta em Fontes; quem aposenta também é a identidade da requisição (o `retiredBy` do corpo é ignorado), e um sistema com token continua podendo aposentar escopo. Ainda falta:

1. **Ver a curadoria.** As decisões (confirmações, rejeições, mesclas e aposentadorias de nó e de escopo) ficam consultáveis, com quem, quando e por quê, no console e nas consultas.

Quem pode curar: até a autorização, qualquer pessoa com sessão (que já escreve hoje) ou, na instância anônima, quem acessa; depois, o papel de quem cura. Um token de serviço não decide, por isso uma instância anônima com `INGEST_TOKEN` só cura depois de ligar o SSO.

## Perguntas em aberto

1. **Autorização:** que papéis existem e de quais grupos do provedor cada um vem; e se a regra "cada adaptador só escreve a própria `source`" vale também para o OIDC do CI (o projeto do token como a fonte).
2. **Repositórios que não são componentes implantáveis** (testes e2e, mocks, exemplos, documentação): se e como o modelo os representa. É uma possível evolução, ainda sem decisão nem implementação ([análise](#repositórios-que-não-são-componentes-implantáveis)).

### Repositórios que não são componentes implantáveis

Uma organização de exemplo tem quatro tipos de repositório que o modelo (versão 14) não representa: testes e2e (`test`), mocks implantados que simulam outras APIs (`mock`), exemplos que não são implantados (`sample`) e repositórios só de documentação (`doc`). Hoje, o [MODELO.md](api/MODELO.md#quando-algo-não-cabe-no-modelo) deixa projetos de teste e repositórios de documentação fora do modelo, porque `Component` é o que se implanta.

| Tipo | Proposta | Muda o modelo? |
|---|---|---|
| `doc` | Fica fora. Documentação não é fato do grafo; o conteúdo fica na wiki ou na base de conhecimento, e nenhuma pergunta de arquitetura precisa dele | Não |
| `sample` | Fica fora. Não é implantado nem consumido, e como componente poluiria o `library_usage` ("quem usa o framework F" contaria os exemplos) e o `api_consumers`. "Como usar o framework F" é golden path, não nó | Não |
| `mock` | Já cabe: `Component` com `kind: service` (a natureza), `DEPLOYED_IN` só nos ambientes não produtivos e `OF_TYPE` para um `ComponentType` da organização (Mock). Falta dizer que API ele simula: uma relação `SIMULATES` (Component → Api, para a versão da API real) responde "se o contrato da API X mudar, que mocks precisam mudar?". O mock não deve afirmar `PROVIDES` da API real, ou "quem oferece X" e o `api_consumers` ficam ambíguos | Sim, uma relação nova (só amplia) |
| `test` | A evolução de mais valor: "que testes e2e exercitam a API ou o endpoint que vou mudar?". A fonte é o código do teste (os clientes e as URLs que ele chama). Proposta: um nó novo `TestSuite` (`test-suite:<nome>`), com `OWNED_BY` (Group), `HOSTED_IN` (Repository), `EXERCISES` (Api, Endpoint, Topic) e, quando uma fonte afirmar, `RUNS_AGAINST` (Environment), e uma consulta de cobertura (ex.: `test_coverage` de uma API ou endpoint) | Sim, um nó e relações novos |

Para `test`, a alternativa seria `Component` com `kind: test`, reaproveitando `OWNED_BY`, `HOSTED_IN`, `CONSUMES` e `CALLS`. Ela foi preterida porque quebra a definição de componente (o que se implanta) e obrigaria toda consulta de arquitetura (`api_consumers`, `architecture_overview`, `component_dependencies`, `library_usage`) a filtrar os testes para eles não aparecerem como consumidores reais. Com um nó próprio, essas consultas continuam certas sem filtro.

Antes de decidir: confirmar que as perguntas de cobertura e de mocks são de fato feitas pelas organizações, e qual fonte afirmaria `EXERCISES` e `SIMULATES` (adaptador, plugin de build ou agente, como `inferred`).
