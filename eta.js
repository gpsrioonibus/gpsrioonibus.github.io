/*
 * Consulta aos JSON do exportar_eta.py (pasta eta/): tempo esperado entre dois pontos quaisquer do
 * itinerário de uma linha. JavaScript puro, sem dependências; carregue antes do app.js:
 *   <script src="eta.js"></script>
 *
 * Uso:
 *   ETA.linha('371').then(function (doc) {
 *     return ETA.indice().then(function (ind) {
 *       var ctx = ETA.contexto(new Date(), ind.feriados);          // { tipo: 'U', faixa: 1 }
 *       var r = ETA.tempoEntre(doc, 0, 2500, 12000, ctx);          // sentido 0, de 2,5 km a 12 km
 *       console.log(ETA.formatar(r.eta_s), ETA.formatar(r.p10_s), ETA.formatar(r.p90_s));
 *     });
 *   });
 * Distâncias em metros desde o início do trajeto do sentido (a mesma medida do passagens.py).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ETA = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var POUCOS = 30;                     // abaixo disso o tempo de um trecho é pouco confiável
  var CORTES = [6, 10, 16, 20];        // horas em que começam as faixas 1 a 4
  var cfg = { base: 'eta/', carregar: null };
  var cache = { indice: null, linhas: {} };

  function carregarJson(url) {
    if (cfg.carregar) return cfg.carregar(url);   // gancho para testes
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) { var e = new Error('HTTP ' + r.status + ' em ' + url); e.status = r.status; throw e; }
      return r.json();
    });
  }

  function configurar(opcoes) { for (var k in opcoes) cfg[k] = opcoes[k]; cache = { indice: null, linhas: {} }; }

  function indice() {
    if (!cache.indice) cache.indice = carregarJson(cfg.base + 'indice.json');
    return cache.indice;
  }

  /** Carrega eta/<linha>.json. Rejeita com {semEstimativa: true} se a linha não foi exportada. */
  function linha(num) {
    var chave = String(num).trim().replace(/^0+/, '');
    if (cache.linhas[chave]) return cache.linhas[chave];
    cache.linhas[chave] = Promise.resolve(indice()).then(function (ind) {
      if (!ind.linhas[chave]) { var e = new Error('Linha ' + chave + ' sem estimativa'); e.semEstimativa = true; throw e; }
      return carregarJson(cfg.base + chave + '.json');
    });
    cache.linhas[chave].catch(function () { delete cache.linhas[chave]; });
    return cache.linhas[chave];
  }

  /** Tipo de dia (U, S, D) e faixa (0 a 4) de um instante, em horário de Brasília. */
  function contexto(data, feriados) {
    var p = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(data).forEach(function (x) { p[x.type] = x.value; });
    var dia = p.year + '-' + p.month + '-' + p.day;
    var dow = new Date(Date.UTC(+p.year, +p.month - 1, +p.day)).getUTCDay();   // 0 = domingo
    var tipo = (dow === 0 || (feriados || []).indexOf(dia) >= 0) ? 'D' : (dow === 6 ? 'S' : 'U');
    var h = +p.hour, faixa = 0;
    for (var i = 0; i < CORTES.length; i++) if (h >= CORTES[i]) faixa = i + 1;
    return { tipo: tipo, faixa: faixa, dia: dia, hora: h };
  }

  function bisectRight(arr, x) { var lo = 0, hi = arr.length; while (lo < hi) { var m = (lo + hi) >> 1; if (x < arr[m]) hi = m; else lo = m + 1; } return lo; }

  /** Tempo acumulado (s) até a posição s (m), interpolando entre os nós. */
  function tempoNo(nos, acum, s) {
    s = Math.min(Math.max(s, 0), nos[nos.length - 1]);
    var i = bisectRight(nos, s) - 1;
    if (i >= nos.length - 1) return acum[acum.length - 1];
    return acum[i] + (acum[i + 1] - acum[i]) * (s - nos[i]) / (nos[i + 1] - nos[i]);
  }

  /**
   * Intervalo provável de um tempo esperado `eta_s` para um percurso de `distM` metros, pela
   * incerteza medida em dias de teste. Serve também para somar trechos (ex.: volta no circular).
   * Sem `incerteza` no arquivo, devolve tudo null.
   */
  function intervalo(doc, eta_s, distM) {
    var inc = doc.incerteza;
    if (!inc) return { tipico_s: null, p10_s: null, p90_s: null, origem_incerteza: null };
    var b = bisectRight(inc.limites_m, distM);
    var p10 = inc.p10[b], p50 = inc.p50[b], p90 = inc.p90[b];
    return { tipico_s: p50 ? eta_s * p50 : null, p10_s: p10 ? eta_s * p10 : null,
             p90_s: p90 ? eta_s * p90 : null, origem_incerteza: inc.origem[b] };
  }

  /**
   * Tempo esperado entre deM e ateM (metros) no sentido pedido, na condição ctx = { tipo, faixa }.
   * Devolve { eta_s, tipico_s, p10_s, p90_s, distancia_m, trechos, trechos_sem_dado,
   * trechos_poucos_dados, n_min, inclui_trecho_final_estimado, origem_incerteza } ou lança Error.
   */
  function tempoEntre(doc, sentido, deM, ateM, ctx) {
    var s = doc.sentidos[String(sentido)];
    if (!s) throw new Error('A linha ' + doc.linha + ' não tem o sentido ' + sentido);
    if (!(deM >= 0 && deM < ateM && ateM <= s.extensao_m + 1)) throw new Error('Use 0 <= partida < chegada <= ' + s.extensao_m + ' m');
    ateM = Math.min(ateM, s.nos_m[s.nos_m.length - 1]);
    var acum = s.tempo_acum_s[ctx.tipo][String(ctx.faixa)];
    var eta = tempoNo(s.nos_m, acum, ateM) - tempoNo(s.nos_m, acum, deM);
    var seg = doc.seg_m, nobs = s.n_obs[ctx.tipo][String(ctx.faixa)];
    var i0 = Math.floor(deM / seg), i1 = Math.ceil(ateM / seg) - 1;
    var cauda = i1 >= nobs.length;
    var cont = nobs.slice(i0, Math.min(i1, nobs.length - 1) + 1);
    var dist = ateM - deM, inc = intervalo(doc, eta, dist);
    return {
      eta_s: eta,
      tipico_s: inc.tipico_s, p10_s: inc.p10_s, p90_s: inc.p90_s,
      distancia_m: dist, origem_incerteza: inc.origem_incerteza,
      trechos: cont.length + (cauda ? 1 : 0),
      trechos_sem_dado: cont.filter(function (n) { return n === 0; }).length,
      trechos_poucos_dados: cont.filter(function (n) { return n > 0 && n < POUCOS; }).length,
      n_min: cont.length ? Math.min.apply(null, cont) : 0,
      inclui_trecho_final_estimado: cauda
    };
  }

  /** "45 s", "9 min 05 s", "33 min", "2 h 03 min". */
  function formatar(seg) {
    if (seg == null) return '';
    var s = Math.round(seg);
    if (s < 60) return s + ' s';
    var m = Math.floor(s / 60), r = s % 60;
    if (m < 10) return m + ' min ' + (r < 10 ? '0' : '') + r + ' s';
    if (m < 60) return m + ' min';
    var h = Math.floor(m / 60), mm = m % 60;
    return h + ' h ' + (mm < 10 ? '0' : '') + mm + ' min';
  }

  return { configurar: configurar, indice: indice, linha: linha, contexto: contexto, tempoNo: tempoNo,
           tempoEntre: tempoEntre, intervalo: intervalo, formatar: formatar };
});
