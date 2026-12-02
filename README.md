# Onde está o meu ônibus? (Rio de Janeiro)

Mapa em tempo real dos ônibus e BRT do Rio de Janeiro, com o tempo que cada viagem costuma levar em cada horário. O site é estático (`index.html`, `app.js`, `gtfs.js`): roda direto no navegador e é publicado no GitHub Pages.

O serviço é acessado [pelo endereço](https://gpsrioonibus.github.io/).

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

---

## Contribuir

Relatos de problemas e sugestões são bem-vindas. No caso de linhas que não aparecem no mapa, informe o `route_id` mostrado no painel de diagnóstico.

## Créditos

- Posições e itinerários: SMTR, Prefeitura da Cidade do Rio de Janeiro.
- Mapa: © OpenStreetMap contributors.
