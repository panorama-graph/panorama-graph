# panorama-graph — Guia para agentes

Este arquivo diz **como trabalhar** no repositório. **Por que o grafo existe, e o que ele não deve virar,** está no [PROPOSITO.md](api/PROPOSITO.md); o modelo, no [MODELO.md](api/MODELO.md); as regras de proveniência, no [PROVENIENCIA.md](api/PROVENIENCIA.md); como alimentar o grafo sem o SDK, no [ADAPTADOR.md](api/ADAPTADOR.md); o que vem pela frente, no [ROADMAP.md](ROADMAP.md). Cada projeto tem o próprio `AGENTS.md`, com as regras dele.

## Regras

- **Este repositório é o produto.** A API, o console e o SDK. O que alimenta o grafo (adaptadores, plugin Gradle, skills) fica em repositórios próprios, na tabela abaixo, e depende só do que este publica: o SDK e o contrato da API. Nada aqui importa código de lá.
- **Um repositório, um workspace.** `api`, `web` e `sdks/typescript` são projetos do workspace do pnpm (`pnpm-workspace.yaml`, um `pnpm-lock.yaml` só). Runtime: Node.js 22.18+ e pnpm 11; o TypeScript roda com tsx e os testes com Vitest. `pnpm install` roda na raiz. Dependência nova entra no `package.json` do projeto que a usa, inclusive a que já chega por outro pacote: o pnpm não iça dependências.
- **Uma mudança, um commit.** Mudança no modelo ou no contrato da API chega ao SDK (`pnpm run sdk:generate` em `api/`), ao console, ao [MODELO.md](api/MODELO.md) e ao [ADAPTADOR.md](api/ADAPTADOR.md) na mesma entrega. Receita de chave nova ou mudada entra também nos casos compartilhados, [sdks/key-recipes.json](sdks/key-recipes.json). `pnpm run lint` e `pnpm run test` na raiz (ou em cada projeto que a mudança toca) precisam passar antes de entregar.
- **O SDK é o artefato público.** Aqui, `api` e `web` usam o SDK pelo workspace (`workspace:*`), lendo o código-fonte. O SDK muda de versão (`sdks/typescript/package.json`) quando muda, e o job `publish-sdk` o publica no branch padrão. Os adaptadores usam a versão publicada: mudou o SDK ou o modelo, publique a versão nova e ajuste o [panorama-graph-adapters](https://github.com/panorama-graph/panorama-graph-adapters) em seguida. Um SDK em outra linguagem entra como `sdks/<linguagem>`, gerado do mesmo contrato (o OpenAPI de `/v1` e o modelo de `GET /v1/schema`) e com as mesmas receitas de chave, conferidas contra [sdks/key-recipes.json](sdks/key-recipes.json).
- **Imagens da raiz.** Todo `Dockerfile` é construído com o contexto na raiz (`docker build -f <projeto>/Dockerfile .`), com o `.dockerignore` da raiz: o workspace resolve as dependências e o SDK vem do código. Mudou o que a instância sobe? Atualize o [docker-compose.yml](docker-compose.yml) e os [primeiros passos](PRIMEIROS-PASSOS.md) na mesma entrega.
- **Roadmap em dia.** Ao concluir um item do [ROADMAP.md](ROADMAP.md) ou mudar o rumo dele, atualize-o na mesma entrega. O roadmap é um só, para o produto e os repositórios que o alimentam.

## Projetos

| Projeto | Guia |
|---|---|
| `api` | [api/AGENTS.md](api/AGENTS.md) |
| `web` | [web/AGENTS.md](web/AGENTS.md) |
| `sdks/typescript` | [sdks/typescript/README.md](sdks/typescript/README.md) |

## Repositórios que alimentam o grafo

| Repositório | O que tem |
|---|---|
| [panorama-graph-adapters](https://github.com/panorama-graph/panorama-graph-adapters) | `graph-publish`, `graph-deployments`, `graph-seed`, `graph-receiver`, os formatos dos artefatos de build (`schemas/`), a organização de exemplo e o `example-seed` |
| [panorama-graph-gradle-plugin](https://github.com/panorama-graph/panorama-graph-gradle-plugin) | Plugin Gradle `panorama-graph` e a biblioteca de teste para Spring |
| [panorama-graph-skills](https://github.com/panorama-graph/panorama-graph-skills) | Skills para agentes de IA: `panorama-graph-ingestao` (a carga pela ingestão nativa, que ensina o modelo com o [MODELO.md](api/MODELO.md), o [ADAPTADOR.md](api/ADAPTADOR.md), o [PROVENIENCIA.md](api/PROVENIENCIA.md) e as [receitas de chave](sdks/key-recipes.json) deste repositório, baixados na instalação), `panorama-graph-carga-manual` (os artefatos de build, pelo receptor), `panorama-graph-modelo` (como representar a organização no grafo), `panorama-graph-adaptador` (como escrever um adaptador, com o SDK ou pelo REST) e `panorama-graph-agente` (como usar e estender o panorama-graph-agent). As de ingestão, de modelo e de adaptador leem os mesmos documentos deste repositório |
| [panorama-graph-agent](https://github.com/panorama-graph/panorama-graph-agent) | CLI com um loop agêntico: o recorte (um componente, um sistema, um domínio ou todos) é resolvido no grafo, e cada componente vai a um analista, que lê o código (com o contexto e as fontes declarados pela organização) e propõe os retratos da fonte `agent-code-analysis`, `inferred`, com evidência conferida no commit e dry-run; qualquer provedor de LLM; o envio é um passo à parte, com confirmação |
