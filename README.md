# Onde está o meu ônibus? (Rio de Janeiro)

Mapa em tempo real dos ônibus e BRT do Rio de Janeiro, com o tempo que cada viagem costuma levar em cada horário. O site é estático (`index.html`, `app.js`, `gtfs.js`): roda direto no navegador e é publicado no GitHub Pages.

---

## O que o site faz

- Busca a linha pelo **número** ou pelo **nome do destino** (por exemplo, `371` ou `Praça Seca`; a busca por nome ignora acentos).
- Mostra no mapa cada veículo da linha, atualizado a cada 30 segundos enquanto a linha está aberta.
- Indica o estado de cada veículo: **em movimento** (a seta aponta a direção), **parado** ou **sem sinal há mais de 5 minutos**.
- Mostra o trajeto de cada sentido e a extensão.
- Mostra, por hora de partida, o intervalo em que costumam ficar as viagens daquela linha (a partir de `viagens.json`).
- Funciona com ônibus e BRT, com tema claro e escuro.

## Como funciona

```
Prefeitura do Rio (feed GTFS-Realtime, protobuf)
        │
        ▼
Cloudflare Worker (proxy CORS) ──► navegador ──► mapa
                                      ▲
            itinerarios.json, viagens.json (arquivos estáticos)
```

| Arquivo | Função |
|---|---|
| `index.html`, `style.css` | Página e estilos |
| `app.js` | Interface: busca, mapa, painel da linha, gráfico de tempos de viagem |
| `gtfs.js` | Leitura do feed GTFS-Realtime (depende do `protobuf.min.js`) |
| `itinerarios.json` | Trajeto, extensão e destino de cada sentido das linhas |
| `viagens.json` | Tempos de viagem por linha, sentido e hora de partida |
| `preprocessar.py` | Gera `itinerarios.json` e `viagens.json` a partir dos dados de origem (veja o cabeçalho do script) |

### Fontes de dados

- **Posições em tempo real:** feeds GTFS-Realtime da SMTR, Prefeitura da Cidade do Rio de Janeiro, publicados em `dados.mobilidade.rio`:
  - Ônibus: `https://dados.mobilidade.rio/gtfs/realtime/onibus/vehicle-positions`
  - BRT: `https://dados.mobilidade.rio/gtfs/realtime/brt/vehicle-positions`
- **Itinerários:** geojson de serviços (`itinerarios.geojson`), com `servico`, `direcao`, `destino` e `extensao` por trecho.

## Executar localmente

O navegador bloqueia a leitura dos `.json` quando o `index.html` é aberto direto do disco. Use um servidor local:

```bash
python -m http.server 8000
# abra http://localhost:8000
```

Em `localhost`, o app usa o endereço de feed configurado para desenvolvimento (veja a constante no início do `app.js`).

## Publicar (GitHub Pages)

1. Envie os arquivos do site para o repositório.
2. Em **Settings → Pages**, escolha a branch e a pasta de publicação.
3. Publique junto `itinerarios.json`, `viagens.json` e `protobuf.min.js`; sem eles o site mostra uma mensagem de erro.

## CORS

O feed da Prefeitura não permite leitura direta por sites de outros domínios. Por isso, o site consulta um **Worker da Cloudflare** que repassa a requisição e acrescenta o cabeçalho de CORS.

- O endereço do Worker é configurado no início do `app.js`. Para usar o seu, troque esse endereço.
- No Worker, a constante de origem permitida deve ser o endereço do seu site **sem barra no final** (`https://usuario.github.io`, e não `https://usuario.github.io/`). Uma barra a mais faz o navegador rejeitar a resposta.
- Se o mapa mostrar "não conseguiu falar com o serviço da Prefeitura" com a internet funcionando, verifique primeiro esse ponto.

## O `route_id` do feed

O `route_id` do feed nem sempre é igual ao número da linha. Exemplos:

| Feed | `route_id` | Linha |
|---|---|---|
| Ônibus | `O0371AAA0A` | 371 (letra `O` + 4 dígitos + sufixo) |
| BRT | `20000101130` | serviço 10 (`2000` + serviço + `1110` ou `1130`) |

O `gtfs.js` procura o número da linha dentro do `route_id`, ignorando zeros à esquerda. Se a Prefeitura mudar o padrão, o ajuste é a função de correspondência no `gtfs.js` (o painel de diagnóstico do app mostra exemplos de `route_id` recebidos). Algumas linhas aparecem no feed e não têm itinerário no geojson; elas não podem ser mostradas até que o trajeto exista.

---

## Contribuir

Issues e sugestões são bem-vindas, em especial sobre linhas que não aparecem no mapa (informe o `route_id` mostrado no painel de diagnóstico).

## Créditos e licença

- Posições e itinerários: SMTR, Prefeitura da Cidade do Rio de Janeiro.
- Mapa: © OpenStreetMap contributors.
- Licença do código: *(escolha uma, por exemplo MIT, e inclua o arquivo `LICENSE`)*.
