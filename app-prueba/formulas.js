/**
 * Soluciones JC: TODAS las fórmulas del negocio en un solo lugar.
 * Este mismo archivo lo usan la pantalla (index.html), el servidor (Apps Script) y las pruebas (test/).
 * Si cambia una fórmula, se cambia aquí y se corre `cd test && npm test`.
 *
 * Reglas confirmadas por el dueño el 03/12/2026 (ver docs/REGLAS_NEGOCIO.md):
 *  - Toda tasa va en bolívares por 1 peso o por 1 sol.
 *  - Mercado = precio del USDT en bolívares ÷ precio del USDT en pesos (o soles).
 *  - Hacia Venezuela: tasa = mercado × (1 − %). Desde Venezuela: tasa = mercado × (1 + %).
 *  - La cuenta se hace completa y solo se CORTA la tasa final: 4 decimales con Colombia, 2 con Perú.
 *  - bolívares = pesos|soles × tasa · pesos|soles = bolívares ÷ tasa (en los cuatro sentidos).
 *  - La ganancia SOLO la ve el dueño. Nunca va en la tarjeta ni en el texto del mensaje.
 */
(function (raiz) {
  'use strict';

  const EPS = 1e-9;

  /** Redondea a `dec` decimales: 'arriba', 'abajo' o 'normal'. Tolera errores de coma flotante (3,53 no se vuelve 3,54). */
  function redondear(x, sentido, dec) {
    dec = dec == null ? 2 : dec;
    const f = Math.pow(10, dec), v = Number(x) * f;
    if (!isFinite(v)) return NaN;
    if (sentido === 'arriba') return Math.ceil(v - EPS) / f;
    if (sentido === 'abajo') return Math.floor(v + EPS) / f;
    return Math.round(v + (v >= 0 ? EPS : -EPS)) / f;
  }
  const r2 = x => redondear(x, 'normal', 2);
  const r0 = x => redondear(x, 'normal', 0);

  /**
   * Lee un número escrito a la venezolana o a la gringa (el dueño usa las dos en su Excel).
   * Regla, en este orden:
   *  1. Si tiene punto y coma, el separador que va de ÚLTIMO es el decimal:
   *     "16.393,44" → 16393,44 · "1,070.00" → 1070 · "1.070,00" → 1070
   *  2. Si tiene un solo tipo de separador y aparece varias veces, son miles: "1.234.567" · "1,234,567"
   *  3. Si aparece una sola vez y le siguen EXACTAMENTE 3 dígitos, son miles:
   *     "1,070" → 1070 · "3,390" → 3390 · "858,000" → 858000 · "3.390" → 3390 · "3.660" → 3660
   *  4. Si no, es el decimal: "3,59" → 3,59 · "3.59" → 3,59 · "0,3" → 0,3
   * Como "3.660" puede ser un error al escribir 3,66, la pantalla muestra "Entendí: …" en vivo
   * y los rangos de sentido común (revisarRangos) piden confirmación.
   */
  function leerNumero(txt) {
    if (typeof txt === 'number') return txt;
    let s = String(txt == null ? '' : txt).trim().replace(/[\s$€]|Bs\.?|COP|VES/gi, '');
    if (!s) return NaN;
    const neg = s[0] === '-'; if (neg) s = s.slice(1);
    if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return NaN;
    const iP = s.lastIndexOf('.'), iC = s.lastIndexOf(',');
    let entero, dec = '';
    if (iP >= 0 && iC >= 0) {
      const sepDec = iP > iC ? '.' : ',', sepMil = sepDec === '.' ? ',' : '.';
      const partes = s.split(sepDec);
      if (partes.length !== 2) return NaN;
      if (!/^\d{1,3}(\x01\d{3})*$/.test(partes[0].split(sepMil).join('\x01'))) return NaN;
      entero = partes[0].split(sepMil).join(''); dec = partes[1];
    } else if (iP >= 0 || iC >= 0) {
      const sep = iP >= 0 ? '.' : ',', partes = s.split(sep);
      if (partes.length > 2) {
        if (!/^\d{1,3}$/.test(partes[0]) || partes.slice(1).some(x => !/^\d{3}$/.test(x))) return NaN;
        entero = partes.join('');
      } else if (/^\d{3}$/.test(partes[1]) && /^\d{1,3}$/.test(partes[0]) && partes[0] !== '0') {
        entero = partes.join('');
      } else { entero = partes[0] || '0'; dec = partes[1]; }
    } else entero = s;
    if (!/^\d+$/.test(entero) || !/^\d*$/.test(dec)) return NaN;
    const n = Number(entero + (dec ? '.' + dec : ''));
    return neg ? -n : n;
  }

  /** Formato venezolano: 16393.44 → "16.393,44". */
  function formato(n, dec) {
    dec = dec == null ? 2 : dec;
    if (n == null || !isFinite(n)) return '—';
    const neg = n < 0, v = redondear(Math.abs(n), 'normal', dec);
    const [ent, frac] = v.toFixed(dec).split('.');
    const miles = ent.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (neg ? '-' : '') + miles + (dec > 0 ? ',' + frac : '');
  }
  const pesos = n => formato(n, 0);
  const bolivares = n => formato(n, 2);
  /** Tasa con 2 decimales, o con 4 si la tasa no es "redonda" (la tasa Binance se muestra con 4). */
  const tasa = (n, dec) => formato(n, dec == null ? 2 : dec);
  const porcentaje = n => formato(n * 100, 2) + ' %';

  const AJUSTES_BASE = {
    pctCoVe: 0.10,    // Colombia → Venezuela: se resta
    pctVeCo: 0.05,    // Venezuela → Colombia: se suma
    pctPeVe: 0.072,   // Perú → Venezuela: se resta
    pctVePe: 0.10,    // Venezuela → Perú: se suma
    pagoMovil: 0.003  // 0,3 % de los bolívares transferidos; va incluido en el porcentaje (solo afecta la ganancia real)
  };
  function ajustes(a) { return Object.assign({}, AJUSTES_BASE, a || {}); }

  /**
   * Los cuatro sentidos. precio / precioBs: qué precio del USDT se usa en cada uno.
   * (usdtPesos = pesos "Comprar" y usdtBolivares = bolívares "Venta" conservan su nombre de la primera versión.)
   */
  const DIRECCIONES = {
    'CO-VE': { origen: 'Colombia', destino: 'Venezuela', moneda: 'pesos', haciaVe: true, precio: 'usdtPesos', precioBs: 'usdtBolivares', pct: 'pctCoVe', dec: 4 },
    'VE-CO': { origen: 'Venezuela', destino: 'Colombia', moneda: 'pesos', haciaVe: false, precio: 'usdtPesosVenta', precioBs: 'usdtBsCompra', pct: 'pctVeCo', dec: 4 },
    'PE-VE': { origen: 'Perú', destino: 'Venezuela', moneda: 'soles', haciaVe: true, precio: 'usdtSolesCompra', precioBs: 'usdtBolivares', pct: 'pctPeVe', dec: 2 },
    'VE-PE': { origen: 'Venezuela', destino: 'Perú', moneda: 'soles', haciaVe: false, precio: 'usdtSolesVenta', precioBs: 'usdtBsCompra', pct: 'pctVePe', dec: 2 }
  };
  /** Los seis precios del USDT: cómo se llaman en pantalla. */
  const PRECIOS = {
    usdtPesos: 'el USDT en pesos (Comprar)', usdtPesosVenta: 'el USDT en pesos (Venta)',
    usdtSolesCompra: 'el USDT en soles (Comprar)', usdtSolesVenta: 'el USDT en soles (Venta)',
    usdtBolivares: 'el USDT en bolívares (Venta)', usdtBsCompra: 'el USDT en bolívares (Compra)'
  };
  const direccion = d => (DIRECCIONES[d] ? d : 'CO-VE');
  const flecha = d => DIRECCIONES[direccion(d)].origen + ' → ' + DIRECCIONES[direccion(d)].destino;
  /** Pesos sin decimales, soles con 2. */
  const local = (n, moneda) => formato(n, moneda === 'soles' ? 2 : 0);

  /** Tasa del día de un sentido. { ok, mercado, exacta, tasa, pct, dec } o { ok:false, falta }. */
  function tasaDe(dir, precios, a) {
    a = ajustes(a); precios = precios || {};
    const d = DIRECCIONES[direccion(dir)], p = Number(precios[d.precio]), b = Number(precios[d.precioBs]);
    const falta = [[d.precio, p], [d.precioBs, b]].filter(x => !(x[1] > 0)).map(x => PRECIOS[x[0]]);
    if (falta.length) return { ok: false, falta };
    const pct = Number(a[d.pct]), mercado = b / p;
    const exacta = mercado * (d.haciaVe ? 1 - pct : 1 + pct);
    const t = redondear(exacta, 'abajo', d.dec);
    if (!(t > 0)) return { ok: false, falta: [] };
    return { ok: true, mercado, exacta, tasa: t, pct, dec: d.dec };
  }

  /**
   * El cálculo completo de una operación.
   * p = { direccion, montoEn: 'local' | 'bolivares' | 'dolares' (dólares al BCV), monto, tasas: { precios..., dolarBcv }, ajustes }
   */
  function calcular(p) {
    const a = ajustes(p.ajustes), t = p.tasas || {};
    const monto = Number(p.monto);
    if (!(monto > 0)) return { ok: false, error: 'Escribe el monto' };
    const dir = direccion(p.direccion), d = DIRECCIONES[dir];
    const x = tasaDe(dir, t, a);
    if (!x.ok) return { ok: false, error: x.falta.length ? 'En Tasas falta ' + x.falta.join(' y ') : 'La tasa no es válida: revisa los precios y los porcentajes' };
    const rLocal = v => redondear(v, 'normal', d.moneda === 'soles' ? 2 : 0);

    let bs, loc, dolares = null;
    const montoEn = p.montoEn === 'bolivares' || p.montoEn === 'dolares' ? p.montoEn : 'local';
    if (montoEn === 'local') {
      loc = rLocal(monto);
      bs = r2(loc * x.tasa);
    } else {
      if (montoEn === 'dolares') {
        if (!(t.dolarBcv > 0)) return { ok: false, error: 'Falta el dólar BCV de hoy' };
        dolares = r2(monto);
        bs = r2(dolares * t.dolarBcv);
      } else bs = r2(monto);
      loc = rLocal(bs / x.tasa);
    }

    let ganancia, gananciaPct, pagoMovilBs = 0, pagoMovilLocal = 0;
    const alMercado = bs / x.mercado; // lo que valen esos bolívares en pesos o soles, a precio de Binance
    if (d.haciaVe) {
      ganancia = loc - alMercado;
      gananciaPct = ganancia / loc;
      pagoMovilBs = bs * a.pagoMovil;
      pagoMovilLocal = pagoMovilBs / x.mercado;
    } else {
      ganancia = alMercado - loc;
      gananciaPct = ganancia / alMercado;
    }
    const gananciaReal = ganancia - pagoMovilLocal;

    return {
      ok: true, direccion: dir, moneda: d.moneda, montoEn, local: loc, bolivares: bs, dolares,
      tasa: x.tasa, dec: x.dec, mercado: x.mercado, pct: x.pct,
      ganancia: rLocal(ganancia), gananciaPct,
      gananciaReal: rLocal(gananciaReal), gananciaRealPct: gananciaReal / (d.haciaVe ? loc : alMercado),
      pagoMovilBs: r2(pagoMovilBs), pagoMovilLocal: rLocal(pagoMovilLocal)
    };
  }

  const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  /** "Miércoles, 11/11/26" a partir de "2026-11-11". */
  function fechaLarga(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return '';
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return DIAS[d.getUTCDay()] + ', ' + m[3] + '/' + m[2] + '/' + m[1].slice(2);
  }

  /**
   * Lo que va en la tarjeta del cliente. SOLO datos para el cliente: nunca la ganancia ni los precios de Binance.
   * Por decisión del dueño tampoco lleva equivalencia al BCV.
   */
  function tarjeta(r, negocio, fechaIso) {
    negocio = negocio || {};
    const d = DIRECCIONES[direccion(r.direccion)];
    const L = { valor: local(r.local, d.moneda), unidad: d.moneda }, B = { valor: bolivares(r.bolivares), unidad: 'Bs' };
    let arriba, grande;
    if (!d.haciaVe) {
      if (r.montoEn === 'local') { arriba = { etiqueta: 'Para que lleguen', ...L }; grande = { etiqueta: 'Envías desde Venezuela', ...B }; }
      else { arriba = { etiqueta: 'Envías desde Venezuela', ...B }; grande = { etiqueta: 'Llegan a ' + d.destino, ...L }; }
    } else {
      if (r.montoEn === 'local') { arriba = { etiqueta: 'Envías', ...L }; grande = { etiqueta: 'Se transfieren', ...B }; }
      else { arriba = { etiqueta: 'Para que lleguen', ...B }; grande = { etiqueta: 'Envías', ...L }; }
    }
    return {
      nombre: negocio.nombre || 'Soluciones JC',
      frase: negocio.frase || 'Casa de Cambios',
      arriba,
      grande,
      filas: [
        { etiqueta: 'Envío', valor: flecha(r.direccion) },
        { etiqueta: 'Tasa del día', valor: '1 ' + (d.moneda === 'soles' ? 'sol' : 'peso') + ' = ' + formato(r.tasa, d.dec) + ' Bs', fuerte: true }
      ],
      fecha: fechaLarga(fechaIso),
      etiquetaValida: 'Tasa válida para hoy'
    };
  }

  /** Texto para "Copiar texto": las mismas líneas de la tarjeta, una por renglón (formato de WhatsApp). */
  function mensajeTexto(r, negocio, fechaIso) {
    const t = tarjeta(r, negocio, fechaIso);
    const lineas = [
      '*' + t.nombre + '* · ' + t.frase,
      t.arriba.etiqueta + ': ' + t.arriba.valor + ' ' + t.arriba.unidad + (t.arriba.nota ? ' ' + t.arriba.nota : ''),
      t.grande.etiqueta + ': *' + t.grande.valor + ' ' + t.grande.unidad + '*'
    ];
    t.filas.forEach(f => lineas.push(f.etiqueta + ': ' + f.valor));
    lineas.push(t.fecha + ' · ' + t.etiquetaValida);
    return lineas.join('\n');
  }

  /**
   * Rangos de sentido común antes de guardar (los usan la pantalla y el servidor).
   * nuevos / anteriores: { los seis precios, dolarBcv, euroBcv }. Devuelve la lista de avisos.
   */
  const RANGOS = { usdt: 0.30, bcv: 0.20 };
  const NOMBRES = Object.assign({ dolarBcv: 'el dólar BCV', euroBcv: 'el euro BCV' }, PRECIOS);
  function revisarRangos(nuevos, anteriores) {
    nuevos = nuevos || {}; anteriores = anteriores || {};
    const avisos = [];
    Object.keys(NOMBRES).forEach(k => {
      const n = Number(nuevos[k]), a = Number(anteriores[k]);
      if (!(n > 0) || !(a > 0)) return;
      if (Math.abs(n - a) / a > (PRECIOS[k] ? RANGOS.usdt : RANGOS.bcv)) avisos.push({ campo: k, valor: n, anterior: a,
        texto: '¿Seguro? ' + NOMBRES[k][0].toUpperCase() + NOMBRES[k].slice(1) + ' ' + formato(n, 2) + ' es muy distinto al último guardado (' + formato(a, 2) + ').' });
    });
    return avisos;
  }

  /** Aviso en la calculadora cuando la ganancia no tiene sentido (casi siempre, una tasa mal escrita). */
  const GANANCIA_MAX = 0.25;
  function avisoGanancia(r) {
    if (!r || !r.ok) return null;
    if (r.gananciaPct > GANANCIA_MAX) return 'La ganancia sale de ' + porcentaje(r.gananciaPct) + ', más del ' + formato(GANANCIA_MAX * 100, 0) + ' %. Revisa las tasas.';
    if (r.gananciaPct < 0) return 'La ganancia sale negativa (' + porcentaje(r.gananciaPct) + '): estarías perdiendo plata. Revisa las tasas.';
    return null;
  }

  // ───────── Registro de operaciones (sin datos delicados) ─────────
  // Del cliente solo se guarda un nombre o apodo. Ni cédulas, ni cuentas, ni teléfonos:
  // por eso el nombre y la nota no aceptan números largos.
  const ESTADOS = ['Cotizada', 'Procesada', 'Cancelada'];
  // Por dónde le entró la plata al dueño (sirve para cuadrar la caja). Es solo el medio, nunca el número de cuenta.
  const FORMAS_PAGO = ['Nequi', 'Bancolombia', 'Daviplata', 'Yape', 'Plin', 'Efectivo', 'Pago móvil', 'Transferencia', 'Binance', 'Otro'];
  function tieneNumeroLargo(txt) { return /\d{5,}/.test(String(txt || '').replace(/[\s.\-_/]/g, '')); }
  /** Devuelve { ok, valor } o { ok:false, error }. */
  function revisarCliente(txt) {
    const v = String(txt == null ? '' : txt).replace(/\s+/g, ' ').trim();
    if (v.length > 40) return { ok: false, error: 'El nombre del cliente debe tener máximo 40 letras' };
    if (tieneNumeroLargo(v)) return { ok: false, error: 'El nombre no puede llevar cédulas, cuentas ni teléfonos' };
    return { ok: true, valor: v };
  }
  function revisarNota(txt) {
    const v = String(txt == null ? '' : txt).replace(/\s+/g, ' ').trim();
    if (v.length > 80) return { ok: false, error: 'La nota debe tener máximo 80 letras' };
    if (tieneNumeroLargo(v)) return { ok: false, error: 'La nota no puede llevar números de cuenta, cédula ni teléfono' };
    return { ok: true, valor: v };
  }
  /**
   * Resumen de un grupo de operaciones: cuántas hay por estado y los totales de las PROCESADAS.
   * Pesos y soles se suman por separado (también la ganancia).
   */
  function resumenOperaciones(ops) {
    const r = { cotizadas: 0, procesadas: 0, canceladas: 0, pesos: 0, soles: 0, bolivares: 0,
      ganancia: 0, gananciaReal: 0, gananciaSoles: 0, gananciaRealSoles: 0, clientes: [], porDireccion: {}, porPago: {} };
    Object.keys(DIRECCIONES).forEach(k => { r.porDireccion[k] = { operaciones: 0, pesos: 0, soles: 0, bolivares: 0 }; });
    const porCliente = {};
    (ops || []).forEach(o => {
      if (o.estado === 'Procesada') {
        const dir = direccion(o.direccion), soles = DIRECCIONES[dir].moneda === 'soles';
        const pes = Number(o.pesos) || 0, sol = Number(o.soles) || 0, bs = Number(o.bolivares) || 0;
        r.procesadas++; r.pesos += pes; r.soles += sol; r.bolivares += bs;
        r[soles ? 'gananciaSoles' : 'ganancia'] += Number(o.ganancia) || 0;
        r[soles ? 'gananciaRealSoles' : 'gananciaReal'] += Number(o.gananciaReal) || 0;
        const c = o.cliente || 'Sin nombre';
        const x = porCliente[c] || (porCliente[c] = { cliente: c, operaciones: 0, pesos: 0, soles: 0, bolivares: 0 });
        x.operaciones++; x.pesos += pes; x.soles += sol; x.bolivares += bs;
        const d = r.porDireccion[dir]; d.operaciones++; d.pesos += pes; d.soles += sol; d.bolivares += bs;
        const fp = o.pago || 'Sin indicar';
        r.porPago[fp] = (r.porPago[fp] || 0) + 1;
      } else if (o.estado === 'Cancelada') r.canceladas++;
      else r.cotizadas++;
    });
    ['bolivares', 'soles', 'gananciaSoles', 'gananciaRealSoles'].forEach(k => { r[k] = r2(r[k]); });
    r.clientes = Object.keys(porCliente).map(k => porCliente[k]).sort((a, b) => b.bolivares - a.bolivares || b.operaciones - a.operaciones);
    return r;
  }

  /**
   * Corregir el monto de una operación (el cliente depositó otra cantidad). Se respeta la tasa que se le cotizó
   * y se recalculan el otro monto y la ganancia con el precio de mercado guardado ese día.
   */
  function corregirMonto(op, montoEn, monto, a) {
    a = ajustes(a);
    const d = DIRECCIONES[op.direccion], v = Number(monto), tasa = Number(op.tasa), mercado = Number(op.mercado);
    if (!(v > 0)) return { ok: false, error: 'Escribe el monto que depositó' };
    if (!d || !(tasa > 0) || !(mercado > 0)) return { ok: false, error: 'Esta operación es antigua y no se puede corregir' };
    const rLocal = x => redondear(x, 'normal', d.moneda === 'soles' ? 2 : 0);
    const loc = montoEn === 'bolivares' ? rLocal(r2(v) / tasa) : rLocal(v);
    const bs = montoEn === 'bolivares' ? r2(v) : r2(loc * tasa);
    if (!(loc > 0) || !(bs > 0)) return { ok: false, error: 'El monto es muy pequeño' };
    const alMercado = bs / mercado;
    const ganancia = d.haciaVe ? loc - alMercado : alMercado - loc;
    const pm = d.haciaVe ? bs * a.pagoMovil / mercado : 0;
    return { ok: true, local: loc, bolivares: bs, moneda: d.moneda, ganancia: rLocal(ganancia), gananciaReal: rLocal(ganancia - pm) };
  }

  /** "2026-12-03" → lunes de esa semana. */
  function lunes(iso) {
    const m = String(iso).split('-').map(Number), d = new Date(Date.UTC(m[0], m[1] - 1, m[2]));
    d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
    return d.toISOString().slice(0, 10);
  }
  /** Resumen de hoy, de la semana (lunes a hoy) y del mes (del 1 a hoy). */
  function resumenPeriodos(ops, hoy) {
    const desde = { hoy: hoy, semana: lunes(hoy), mes: hoy.slice(0, 8) + '01' }, o = {};
    Object.keys(desde).forEach(k => { o[k] = resumenOperaciones((ops || []).filter(x => x.fecha >= desde[k] && x.fecha <= hoy)); o[k].desde = desde[k]; });
    return o;
  }
  /** Un resumen por cada día que tenga operaciones procesadas, del más reciente al más antiguo. */
  function resumenPorDia(ops) {
    const dias = {};
    (ops || []).filter(o => o.estado === 'Procesada').forEach(o => { (dias[o.fecha] || (dias[o.fecha] = [])).push(o); });
    return Object.keys(dias).sort().reverse().map(f => Object.assign({ fecha: f }, resumenOperaciones(dias[f])));
  }

  // ───────── Cuentas del negocio (V4) ─────────
  // Son las cuentas DEL NEGOCIO donde los clientes le pagan al dueño (no datos de clientes).
  // Se mandan en imagen o como texto, porque los clientes siempre las piden de nuevo.
  const PAISES = ['Colombia', 'Venezuela', 'Perú'];
  const TIPOS_CUENTA = ['Ahorros', 'Corriente', 'Nequi', 'Daviplata', 'Pago móvil', 'Yape', 'Plin', 'Otro'];
  function revisarCuenta(c) {
    c = c || {};
    const t = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    const o = { pais: PAISES.indexOf(c.pais) >= 0 ? c.pais : 'Colombia', banco: t(c.banco), tipo: TIPOS_CUENTA.indexOf(c.tipo) >= 0 ? c.tipo : '',
      numero: t(c.numero), titular: t(c.titular), documento: t(c.documento) };
    if (!o.banco || o.banco.length > 30) return { ok: false, error: 'Escribe el banco o medio (máximo 30 letras)' };
    if (!/^[\d\s.\-]{4,30}$/.test(o.numero)) return { ok: false, error: 'El número debe tener solo números (puede llevar espacios o guiones)' };
    if (o.titular.length > 50) return { ok: false, error: 'El titular debe tener máximo 50 letras' };
    if (o.documento.length > 20) return { ok: false, error: 'El documento debe tener máximo 20 caracteres' };
    return { ok: true, valor: o };
  }
  /** Texto para copiar y pegar en WhatsApp con una o varias cuentas. */
  function textoCuentas(cuentas, negocio) {
    negocio = negocio || {};
    const lista = (cuentas || []).filter(Boolean);
    if (!lista.length) return '';
    const paises = Array.from(new Set(lista.map(c => c.pais)));
    const lineas = ['*' + (negocio.nombre || 'Soluciones JC') + '* · Cuentas para tu pago' + (paises.length === 1 ? ' en ' + paises[0] : '')];
    lista.forEach(c => {
      lineas.push('');
      lineas.push('*' + c.banco + (c.tipo && c.tipo !== c.banco ? ' · ' + c.tipo : '') + '*');
      lineas.push(c.numero);
      if (c.titular) lineas.push('Titular: ' + c.titular);
      if (c.documento) lineas.push('Documento: ' + c.documento);
    });
    lineas.push('');
    lineas.push('Envía el comprobante por este chat.');
    return lineas.join('\n');
  }

  const API = {
    redondear, leerNumero, formato, pesos, bolivares, tasa, porcentaje,
    AJUSTES_BASE, ajustes, DIRECCIONES, PRECIOS, flecha, local, tasaDe, calcular, fechaLarga, tarjeta, mensajeTexto,
    RANGOS, revisarRangos, GANANCIA_MAX, avisoGanancia,
    ESTADOS, FORMAS_PAGO, revisarCliente, revisarNota, resumenOperaciones, corregirMonto, lunes, resumenPeriodos, resumenPorDia,
    PAISES, TIPOS_CUENTA, revisarCuenta, textoCuentas
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  raiz.F = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
