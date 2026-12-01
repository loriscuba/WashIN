// Agenda settimanale delle squadre: interventi (tabella interventi) assegnati alle squadre,
// una riga per squadra, una colonna "In settimana" (interventi senza giorno fisso, v53) e una per giorno.
// "Genera settimana" crea gli interventi SOLO dai GIRI (v52): per ogni contratto di un giro che passa
// in settimana, tante volte quante dice la frequenza del contratto (1 o 2 a settimana…), tutti SENZA GIORNO;
// un'assegnazione squadre_contratti con data "al" è una copertura temporanea di un'altra squadra.
// Col + si aggiunge anche un lavoro straordinario, pure su contratti fuori dal giro della squadra.
import supabase from '../supabase.js'
import { showToast } from './clienti.js'
import { serviziUnici, assegnazioniDaRighe } from './fogli_ore_righe.js'
import { getAssociazione } from './associazione.js'
import { caricaGiri, giroGiorni, volteRigaGiro } from './giri_calendario.js'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const GIORNI = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom']
const isoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const addDaysIso = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoDate(d) }
function lunediDi(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12)
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7))
  return isoDate(x)
}
const nomeOp = p => `${p?.nome || ''} ${p?.cognome || ''}`.trim() || '—'
const hash = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)

let _lun = null
let _squadre = []       // squadre attive con componenti ordinati (capo per primo)
let _assegn = []        // squadre_contratti che toccano la settimana, con contratto e servizi
let _interventi = []    // interventi della settimana con squadra
let _giri = []          // giri attivi con contratti (vuoto se manca la v52)
let _drag = null
let _assoc = 'tutti'     // impostazioni.associazione_contratti: con 'squadra' l'agenda nasce da squadre_contratti
let _tutti = null       // contratti attivi (per gli straordinari), caricati al primo uso
let _vista = 'elenco'   // 'elenco' (compatta, per 50+ interventi) o 'griglia' (squadre × giorni)
let _filtro = ''        // ricerca per nome contratto nella vista elenco
const _chiuse = new Set() // squadre compresse nella vista elenco
try { _vista = localStorage.getItem('washin.agendaVista') === 'griglia' ? 'griglia' : 'elenco' } catch { /* niente storage */ }

// ── Pianificazione dai giri ─────────────────────────────────────────────────
const fmtMin = m => m == null ? '' : m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ' ' + String(m % 60).padStart(2, '0') + "'" : ''}` : `${m}'`
const PER = { settimana: 'sett', mese: 'mese', anno: 'anno', giorno: 'giorno' }
function etichettaServizio(s) {
  const d = s.descrizione ? s.descrizione[0].toUpperCase() + s.descrizione.slice(1) : 'Servizio'
  const f = s.interventi_numero != null && s.interventi_periodo ? `${String(s.interventi_numero).replace('.', ',')} v/${PER[s.interventi_periodo] || s.interventi_periodo}` : ''
  return [d, fmtMin(s.minuti_intervento), f].filter(Boolean).join(' · ')
}

// Squadra che fa il contratto nella settimana: una copertura temporanea (assegnazione con
// data "al") di un'altra squadra in uno dei giorni del giro prevale sulla squadra del giro
function squadraDellaSettimana(g, contrattoId) {
  const giorni = giroGiorni(g, _lun).map(d => addDaysIso(_lun, d))
  const cop = _assegn.find(a => a.contratto_id === contrattoId && a.al && a.squadra_id !== g.squadra_id &&
    giorni.some(iso => iso >= a.dal && iso <= a.al))
  return _squadre.find(s => s.id === (cop ? cop.squadra_id : g.squadra_id))
}

// Interventi da creare dai giri: per ogni contratto di un giro che passa in settimana, tanti
// interventi quante le volte a settimana del contratto (1, 2…), tutti "senza giorno" (v53).
// Quelli già in agenda per lo stesso contratto/servizio (con o senza giorno) contano: rigenerare non duplica.
function pianoGiri() {
  const nuovi = []
  const conta = new Map() // "contratto|servizio" e "contratto|*" → interventi ordinari già in settimana
  const piu = k => conta.set(k, (conta.get(k) || 0) + 1)
  for (const iv of _interventi) {
    if (iv.tipo_pulizia === 'straordinaria' || iv.stato === 'annullato') continue
    piu(`${iv.contratto_id}|${iv.servizio_id || ''}`)
    piu(`${iv.contratto_id}|*`)
  }
  for (const g of _giri) {
    if (!g.attivo || !g.squadra_id || !giroGiorni(g, _lun).length) continue
    for (const r of g.giri_contratti || []) {
      const k0 = r.contratti
      if (!k0 || (k0.stato && k0.stato !== 'attivo')) continue
      const servizi = serviziUnici(k0.contratti_servizi)
      const servizio = r.servizio_id || (servizi.length === 1 ? servizi[0].id : null)
      const volte = volteRigaGiro(r.servizio_id ? k0.contratti_servizi : servizi, servizio, g, _lun)
      const chiave = servizio ? `${k0.id}|${servizio}` : `${k0.id}|*`
      const sq = squadraDellaSettimana(g, k0.id)
      if (!sq) continue
      for (let i = conta.get(chiave) || 0; i < volte; i++) {
        piu(`${k0.id}|${servizio || ''}`)
        piu(`${k0.id}|*`)
        nuovi.push({
          contratto_id: k0.id, servizio_id: servizio, squadra_id: sq.id, giro_id: g.id,
          data_pianificata: _lun, senza_giorno: true, stato: 'pianificato', tipo_pulizia: 'ordinaria',
          operatore_id: sq.componenti[0]?.id || null, operatore2_id: sq.componenti[1]?.id || null,
        })
      }
    }
  }
  return nuovi
}

// Associazione "squadra" (niente giri): un intervento per contratto assegnato alla squadra nella
// settimana, tante volte quante dice la frequenza del contratto, tutti "senza giorno" come per i giri.
// I servizi giornalieri contano i giorni lun-ven in cui la squadra ha il contratto.
function pianoSquadre() {
  const nuovi = []
  const conta = new Map()
  const piu = k => conta.set(k, (conta.get(k) || 0) + 1)
  for (const iv of _interventi) {
    if (iv.tipo_pulizia === 'straordinaria' || iv.stato === 'annullato') continue
    piu(`${iv.contratto_id}|${iv.servizio_id || ''}`)
    piu(`${iv.contratto_id}|*`)
  }
  for (const a of assegnazioniDaRighe(_assegn, _lun)) {
    const sq = _squadre.find(s => s.id === a.squadra_id)
    if (!sq) continue
    const k0 = a.contratto
    const feriali = a.giorni.filter(d => d < 5)
    const giro = { attivo: true, cadenza: 'settimana', ogni_settimane: 1, giorni: (feriali.length ? feriali : a.giorni).map(d => d + 1) }
    const servizi = serviziUnici(k0.contratti_servizi)
    const servizio = servizi.length === 1 ? servizi[0].id : null
    const volte = volteRigaGiro(servizi, servizio, giro, _lun)
    const chiave = servizio ? `${k0.id}|${servizio}` : `${k0.id}|*`
    for (let i = conta.get(chiave) || 0; i < volte; i++) {
      piu(`${k0.id}|${servizio || ''}`)
      piu(`${k0.id}|*`)
      nuovi.push({
        contratto_id: k0.id, servizio_id: servizio, squadra_id: sq.id,
        data_pianificata: addDaysIso(_lun, a.giorni[0]), senza_giorno: true, stato: 'pianificato', tipo_pulizia: 'ordinaria',
        operatore_id: sq.componenti[0]?.id || null, operatore2_id: sq.componenti[1]?.id || null,
      })
    }
  }
  return nuovi
}

// Agenda della settimana: dai giri (o, con l'associazione "squadra", dai contratti assegnati alle
// squadre). Gli altri contratti si aggiungono a mano col +.
const piano = () => _assoc === 'squadra' ? pianoSquadre() : pianoGiri()

// ── Dati ────────────────────────────────────────────────────────────────────
async function carica() {
  const box = document.getElementById('ag-griglia')
  if (!box) return
  document.getElementById('ag-settimana').value = _lun
  const dom = addDaysIso(_lun, 6)
  const f = d => new Date(d + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })
  document.getElementById('ag-label').textContent = `dal ${f(_lun)} al ${f(dom)}`
  box.innerHTML = '<p style="color:var(--gray-500);font-size:13px;">Caricamento…</p>'
  _assoc = await getAssociazione()
  const giri = await caricaGiri()
  // con l'associazione "squadra" i giri non contano (restano salvati ma nascosti)
  _giri = _assoc === 'squadra' ? [] : (giri || [])
  const [sq, as, iv] = await Promise.all([
    supabase.from('squadre').select('id, nome, colore, attiva, capo_squadra_id, squadre_operatori(operatore_id, profili(nome, cognome))').eq('attiva', true).order('nome'),
    supabase.from('squadre_contratti')
      .select('id, squadra_id, contratto_id, dal, al, contratti(id, numero_contratto, stato, clienti(nome_breve, ragione_sociale), contratti_servizi(id, ordine, descrizione, minuti_intervento, interventi_numero, interventi_periodo))')
      .lte('dal', dom).or(`al.is.null,al.gte.${_lun}`),
    supabase.from('interventi')
      .select(`id, data_pianificata, senza_giorno, tipo_pulizia, stato, contratto_id, servizio_id, squadra_id, ${giri ? 'giro_id, ' : ''}contratti!contratto_id(numero_contratto, clienti(nome_breve, ragione_sociale)), contratti_servizi(descrizione, minuti_intervento, interventi_numero, interventi_periodo)`)
      .gte('data_pianificata', _lun).lte('data_pianificata', dom).not('squadra_id', 'is', null),
  ])
  const err = sq.error || as.error || iv.error
  if (err) {
    console.error(err)
    box.innerHTML = `<p style="color:#b91c1c;font-size:13px;">Errore: ${esc(err.message)}. Hai applicato le migrazioni v48-v50, v52 e v53?</p>`
    return
  }
  _squadre = (sq.data || []).map(s => ({
    ...s,
    componenti: (s.squadre_operatori || []).map(o => ({ id: o.operatore_id, nome: nomeOp(o.profili) }))
      .sort((a, b) => (b.id === s.capo_squadra_id) - (a.id === s.capo_squadra_id) || a.nome.localeCompare(b.nome, 'it')),
  }))
  _assegn = as.data || []
  _interventi = iv.data || []
  render()
}

// ── Vista ───────────────────────────────────────────────────────────────────
const nomeContratto = k => k?.clienti?.nome_breve || k?.clienti?.ragione_sociale || 'Contratto'

function cardHtml(iv, colore) {
  const fatto = ['completato', 'approvato'].includes(iv.stato)
  const serv = iv.contratti_servizi?.descrizione
  const giro = iv.giro_id ? _giri.find(g => g.id === iv.giro_id)?.nome || 'giro' : ''
  const titolo = [nomeContratto(iv.contratti), serv, giro && '↻ ' + giro, fatto ? 'fatto' : iv.stato === 'in_corso' ? 'in corso' : ''].filter(Boolean).join(' · ')
  return `
    <div class="ag-card" draggable="${fatto ? 'false' : 'true'}" data-iv="${iv.id}" title="${esc(titolo)}" style="border-left:3px solid ${esc(colore)};${fatto ? 'opacity:.6;' : ''}${iv.stato === 'annullato' ? 'text-decoration:line-through;opacity:.5;' : ''}">
      <span class="ag-nome">${fatto ? '✓ ' : ''}${iv.tipo_pulizia === 'straordinaria' ? '<b style="color:#c2410c;">S</b> ' : ''}${esc(nomeContratto(iv.contratti))}</span>
      ${fatto || iv.stato === 'in_corso' ? '' : `<button type="button" class="ag-x" data-azione="togli" title="Togli dall'agenda">×</button>`}
    </div>`
}

const interventiDi = sq => _interventi.filter(iv => iv.squadra_id === sq.id)
const giornoDi = iv => iv.senza_giorno ? 'S' : Math.round((new Date(iv.data_pianificata + 'T12:00:00') - new Date(_lun + 'T12:00:00')) / 86400000)

function render() {
  const box = document.getElementById('ag-griglia')
  document.querySelectorAll('#agenda-squadre [data-vista]').forEach(b => b.classList.toggle('btn-primary', b.dataset.vista === _vista))
  document.querySelectorAll('#agenda-squadre [data-vista]').forEach(b => b.classList.toggle('btn-secondary', b.dataset.vista !== _vista))
  const cerca = document.getElementById('ag-cerca')
  if (cerca) cerca.style.display = _vista === 'elenco' ? '' : 'none'
  if (!_squadre.length) {
    box.innerHTML = '<p style="color:var(--gray-500);font-size:13px;">Nessuna squadra attiva. Creale dalla sezione Squadre.</p>'
    return
  }
  if (_vista === 'elenco') renderElenco(box)
  else renderGriglia(box)
}

// Vista elenco: un blocco comprimibile per squadra con contatori, una riga sottile per intervento
// e il giorno scelto da un menu (di base "senza giorno"). Regge bene 50+ interventi a settimana.
function renderElenco(box) {
  const f = _filtro.trim().toLowerCase()
  const blocchi = _squadre.map(sq => {
    const tutti = interventiDi(sq)
    const items = tutti.filter(iv => !f || nomeContratto(iv.contratti).toLowerCase().includes(f))
      .sort((a, b) => nomeContratto(a.contratti).localeCompare(nomeContratto(b.contratti), 'it', { numeric: true }) ||
        String(a.servizio_id || '').localeCompare(String(b.servizio_id || '')) || String(giornoDi(a)).localeCompare(String(giornoDi(b))))
    if (f && !items.length) return ''
    const perGiorno = new Map()
    for (const iv of tutti) perGiorno.set(giornoDi(iv), (perGiorno.get(giornoDi(iv)) || 0) + 1)
    const fatti = tutti.filter(iv => ['completato', 'approvato'].includes(iv.stato)).length
    const riepilogo = [
      perGiorno.get('S') ? `<span class="ag-pill ag-pill-s">${perGiorno.get('S')} senza giorno</span>` : '',
      ...GIORNI.map((g, d) => perGiorno.get(d) ? `<span class="ag-pill">${g} ${perGiorno.get(d)}</span>` : ''),
      fatti ? `<span class="ag-pill" style="color:#16a34a;">✓ ${fatti} fatti</span>` : '',
    ].join('')
    // stesso contratto più volte in settimana: "1/2", "2/2"
    const tot = new Map(), pos = new Map()
    for (const iv of items) { const k = `${iv.contratto_id}|${iv.servizio_id || ''}`; tot.set(k, (tot.get(k) || 0) + 1) }
    const righe = items.map(iv => {
      const k = `${iv.contratto_id}|${iv.servizio_id || ''}`
      pos.set(k, (pos.get(k) || 0) + 1)
      const fatto = ['completato', 'approvato'].includes(iv.stato)
      const bloccato = fatto || iv.stato === 'in_corso'
      const cs = iv.contratti_servizi
      const serv = cs?.descrizione ? cs.descrizione[0].toUpperCase() + cs.descrizione.slice(1) : ''
      const freq = cs?.interventi_numero != null && cs?.interventi_periodo ? `${String(cs.interventi_numero).replace('.', ',')} v/${PER[cs.interventi_periodo] || cs.interventi_periodo}` : ''
      const gd = giornoDi(iv)
      const giorno = bloccato
        ? `<span style="color:${fatto ? '#16a34a' : '#2563eb'};">${fatto ? '✓ fatto' : 'in corso'}${gd === 'S' ? '' : ' · ' + GIORNI[gd]}</span>`
        : `<select class="ag-giorno" data-azione="giorno" title="Giorno">
            <option value="S"${gd === 'S' ? ' selected' : ''}>senza giorno</option>
            ${GIORNI.slice(0, 6).map((g, d) => `<option value="${d}"${gd === d ? ' selected' : ''}>${g} ${new Date(addDaysIso(_lun, d) + 'T12:00:00').getDate()}</option>`).join('')}
          </select>`
      return `<tr class="ag-riga" data-iv="${iv.id}"${iv.stato === 'annullato' ? ' style="text-decoration:line-through;opacity:.5;"' : fatto ? ' style="opacity:.65;"' : ''}>
        <td class="ag-c-nome">${esc(nomeContratto(iv.contratti))}${iv.tipo_pulizia === 'straordinaria' ? ' <span class="ag-tag">straord.</span>' : ''}</td>
        <td class="ag-c-serv">${esc([serv, fmtMin(cs?.minuti_intervento), freq].filter(Boolean).join(' · '))}</td>
        <td class="ag-c-n">${tot.get(k) > 1 ? `${pos.get(k)}/${tot.get(k)}` : ''}</td>
        <td class="ag-c-g">${giorno}</td>
        <td class="ag-c-x">${bloccato ? '' : `<button type="button" class="ag-x" data-azione="togli" title="Togli dall'agenda">×</button>`}</td>
      </tr>`
    }).join('')
    const aperta = !!f || !_chiuse.has(sq.id)
    return `<details class="ag-blocco" data-squadra="${sq.id}"${aperta ? ' open' : ''}>
      <summary>
        <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${esc(sq.colore)};"></span>
        <strong>${esc(sq.nome)}</strong>
        <span class="ag-conta">${tutti.length} interventi</span>
        <span class="ag-comp">${esc(sq.componenti.map(c => c.nome).join(', ') || 'nessun componente')}</span>
        <span style="margin-left:auto;display:flex;gap:4px;flex-wrap:wrap;">${riepilogo}</span>
      </summary>
      ${items.length ? `<table class="ag-elenco"><tbody>${righe}</tbody></table>` : '<p style="font-size:12px;color:var(--gray-500);margin:6px 10px;">Nessun intervento in settimana.</p>'}
      <button type="button" class="ag-add ag-add-el" data-azione="aggiungi" data-squadra="${sq.id}" data-giorno="S">+ Aggiungi intervento</button>
    </details>`
  }).join('')
  box.innerHTML = (blocchi.trim() || '<p style="color:var(--gray-500);font-size:13px;">Nessun intervento trovato.</p>') +
    '<p style="font-size:12px;color:var(--gray-500);margin-top:8px;">Gli interventi nascono senza giorno: la squadra li fa in un giorno qualsiasi della settimana. Se serve, scegli il giorno dal menu della riga. Clicca il nome per aprire la scheda completa.</p>'
}

function renderGriglia(box) {
  const oggi = isoDate(new Date())
  const head = '<th style="text-align:center;">In settimana<br><small>senza giorno</small></th>' + GIORNI.map((g, d) => {
    const iso = addDaysIso(_lun, d)
    return `<th style="text-align:center;${iso === oggi ? 'color:#0d9488;' : ''}">${g}<br><small>${new Date(iso + 'T12:00:00').getDate()}</small></th>`
  }).join('')
  const righe = _squadre.map(sq => {
    const giriSq = _giri.filter(g => g.attivo && g.squadra_id === sq.id && giroGiorni(g, _lun).length)
    const contr = [...new Set(giriSq.flatMap(g => (g.giri_contratti || []).map(r => r.contratto_id)))]
    const celle = ['S', ...GIORNI.keys()].map(d => {
      const items = _interventi.filter(iv => iv.squadra_id === sq.id &&
        (d === 'S' ? iv.senza_giorno : !iv.senza_giorno && iv.data_pianificata === addDaysIso(_lun, d)))
      return `<td class="ag-cella${d === 6 ? ' ag-dom' : d === 'S' ? ' ag-sett' : ''}" data-squadra="${sq.id}" data-giorno="${d}">
        ${items.map(iv => cardHtml(iv, sq.colore)).join('')}
        <button type="button" class="ag-add" data-azione="aggiungi" title="Aggiungi intervento">+</button>
      </td>`
    }).join('')
    return `<tr>
      <td class="ag-sq">
        <div><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${esc(sq.colore)};margin-right:4px;"></span><strong>${esc(sq.nome)}</strong></div>
        <div style="font-size:11px;color:var(--gray-500);">${esc(sq.componenti.map(c => c.nome).join(', ') || 'nessun componente')}</div>
        <div style="font-size:11px;color:var(--gray-500);">${interventiDi(sq).length} interventi · ${contr.length} contratt${contr.length === 1 ? 'o' : 'i'} nei giri</div>
        ${giriSq.length ? `<div style="font-size:11px;color:var(--gray-500);">↻ ${esc(giriSq.map(g => g.nome).join(', '))}</div>` : ''}
      </td>${celle}</tr>`
  }).join('')
  box.innerHTML = `
    <div class="table-container"><table class="washin-table ag-table">
      <thead><tr><th style="min-width:150px;">Squadra</th>${head}</tr></thead>
      <tbody>${righe}</tbody>
    </table></div>
    <p style="font-size:12px;color:var(--gray-500);margin-top:8px;">Gli interventi "In settimana" si fanno in un giorno qualsiasi della settimana. Trascina un intervento su un giorno, su "In settimana" o su un'altra squadra. Clicca per aprire la scheda completa.</p>`
}

// Menu per aggiungere un intervento a mano: contratti della squadra nella settimana (e poi tutti)
async function aggiungi(td) {
  const sq = _squadre.find(s => s.id === td.dataset.squadra)
  const d = td.dataset.giorno === 'S' ? 'S' : Number(td.dataset.giorno)
  const ordina = l => l.sort((a, b) => nomeContratto(a).localeCompare(nomeContratto(b), 'it', { numeric: true }))
  const suoi = ordina([...new Map([
    ..._assegn.filter(a => a.squadra_id === sq.id && a.contratti).map(a => [a.contratto_id, a.contratti]),
    ..._giri.filter(g => g.attivo && g.squadra_id === sq.id).flatMap(g => (g.giri_contratti || []).filter(r => r.contratti).map(r => [r.contratto_id, r.contratti])),
  ]).values()])
  const opzioniDi = lista => lista.flatMap(k => {
    const servizi = serviziUnici(k.contratti_servizi)
    return servizi.length ? servizi.map(s => ({ k, s })) : [{ k, s: null }]
  })
  const optHtml = l => l.length
    ? l.map((o, i) => `<option value="${i}">${esc(nomeContratto(o.k))}${o.s ? ' · ' + esc(etichettaServizio(o.s)) : ''}</option>`).join('')
    : '<option value="">Nessun contratto assegnato alla squadra o ai suoi giri</option>'
  let opzioni = opzioniDi(suoi)
  document.querySelector('.ag-menu')?.remove()
  const menu = document.createElement('div')
  menu.className = 'ag-menu'
  menu.innerHTML = `
    <div style="font-size:12px;font-weight:600;margin-bottom:6px;">${esc(sq.nome)} · ${d === 'S' ? 'in settimana, senza giorno' : GIORNI[d] + ' ' + new Date(addDaysIso(_lun, d) + 'T12:00:00').getDate()}</div>
    <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-bottom:6px;cursor:pointer;">
      <input type="checkbox" data-m="straord" style="width:auto;"> Lavoro straordinario (anche contratti fuori giro)
    </label>
    <select class="form-input" style="font-size:12px;width:100%;">${optHtml(opzioni)}</select>
    <div style="display:flex;gap:6px;justify-content:flex-end;margin-top:8px;">
      <button type="button" class="btn btn-secondary btn-sm" data-m="chiudi">Annulla</button>
      <button type="button" class="btn btn-primary btn-sm" data-m="ok" ${opzioni.length ? '' : 'disabled'}>Aggiungi</button>
    </div>`
  // Il menu sta sopra la pagina (position:fixed): la tabella scorre in orizzontale e lo taglierebbe
  document.body.appendChild(menu)
  const r = td.getBoundingClientRect()
  const w = 280
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px'
  const h = menu.offsetHeight
  menu.style.top = (r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px'
  const chiudi = ev => {
    if (ev && ev.type === 'mousedown' && menu.contains(ev.target)) return
    menu.remove()
    document.removeEventListener('mousedown', chiudi, true)
    window.removeEventListener('scroll', chiudi, true)
  }
  setTimeout(() => {
    document.addEventListener('mousedown', chiudi, true)
    window.addEventListener('scroll', chiudi, true)
  })
  const sel = menu.querySelector('select')
  const okBtn = menu.querySelector('[data-m="ok"]')
  menu.querySelector('[data-m="straord"]').addEventListener('change', async e => {
    if (e.target.checked && !_tutti) {
      sel.innerHTML = '<option value="">Caricamento…</option>'
      const { data, error } = await supabase.from('contratti')
        .select('id, numero_contratto, stato, clienti(nome_breve, ragione_sociale), contratti_servizi(id, ordine, descrizione, minuti_intervento, interventi_numero, interventi_periodo)')
        .eq('stato', 'attivo')
      if (error) { showToast('Errore: ' + error.message, 'error'); e.target.checked = false }
      else _tutti = ordina(data || [])
    }
    // straordinario: prima i contratti della squadra, poi tutti gli altri attivi
    opzioni = opzioniDi(e.target.checked && _tutti ? [...suoi, ..._tutti.filter(k => !suoi.some(x => x.id === k.id))] : suoi)
    sel.innerHTML = optHtml(opzioni)
    okBtn.disabled = !opzioni.length
  })
  menu.addEventListener('click', async e => {
    e.stopPropagation()
    const m = e.target.closest('[data-m]')?.dataset.m
    if (m === 'chiudi') chiudi()
    if (m !== 'ok') return
    const o = opzioni[Number(sel.value)]
    if (!o) return
    const straord = menu.querySelector('[data-m="straord"]').checked
    chiudi()
    const { error } = await supabase.from('interventi').insert({
      contratto_id: o.k.id, servizio_id: o.s?.id || null, squadra_id: sq.id,
      data_pianificata: addDaysIso(_lun, d === 'S' ? 0 : d), senza_giorno: d === 'S', stato: 'pianificato',
      tipo_pulizia: straord ? 'straordinaria' : 'ordinaria',
      operatore_id: sq.componenti[0]?.id || null, operatore2_id: sq.componenti[1]?.id || null,
    })
    if (error) { console.error(error); showToast('Errore: ' + error.message, 'error'); return }
    await carica()
  })
}

async function sposta(ivId, squadraId, giorno) {
  const iv = _interventi.find(x => x.id === ivId)
  const sq = _squadre.find(s => s.id === squadraId)
  if (!iv || !sq) return
  const sg = giorno === 'S'
  const data = sg ? (iv.senza_giorno ? iv.data_pianificata : _lun) : addDaysIso(_lun, giorno)
  if (iv.squadra_id === squadraId && iv.data_pianificata === data && !!iv.senza_giorno === sg) return
  const campi = { data_pianificata: data, senza_giorno: sg, squadra_id: squadraId }
  if (iv.squadra_id !== squadraId) Object.assign(campi, { operatore_id: sq.componenti[0]?.id || null, operatore2_id: sq.componenti[1]?.id || null })
  Object.assign(iv, campi) // subito a video, poi salvataggio
  render()
  const { error } = await supabase.from('interventi').update(campi).eq('id', ivId)
  if (error) { console.error(error); showToast('Errore spostamento: ' + error.message, 'error') }
  await carica()
}

async function generaSettimana(btn) {
  const nuovi = piano()
  if (_assoc === 'squadra') {
    if (!nuovi.length) { showToast(_assegn.length ? 'Niente da aggiungere: i contratti delle squadre sono già in agenda' : 'Nessun contratto assegnato alle squadre in questa settimana', 'success'); return }
    if (!confirm(`Creo ${nuovi.length} interventi per la settimana dai contratti assegnati alle squadre? Quelli già in agenda restano.`)) return
  } else {
    if (!nuovi.length) { showToast(_giri.some(g => g.attivo && giroGiorni(g, _lun).length) ? 'Niente da aggiungere: i giri della settimana sono già in agenda' : 'Nessun giro passa in questa settimana', 'success'); return }
    if (!confirm(`Creo ${nuovi.length} interventi per la settimana dai giri? Quelli già in agenda restano.`)) return
  }
  btn.disabled = true
  const { error } = await supabase.from('interventi').insert(nuovi)
  btn.disabled = false
  if (error) { console.error(error); showToast('Errore: ' + error.message, 'error'); return }
  showToast(`${nuovi.length} interventi creati`, 'success')
  await carica()
}

async function svuota(btn) {
  const daTogliere = _interventi.filter(iv => iv.stato === 'pianificato')
  if (!daTogliere.length) { showToast('Nessun intervento pianificato da togliere', 'success'); return }
  if (!confirm(`Tolgo ${daTogliere.length} interventi ancora "pianificati" delle squadre in questa settimana? Quelli in corso o fatti restano.`)) return
  btn.disabled = true
  const { error } = await supabase.from('interventi').delete().in('id', daTogliere.map(iv => iv.id))
  btn.disabled = false
  if (error) { console.error(error); showToast('Errore: ' + error.message, 'error'); return }
  await carica()
}

// ── Init ────────────────────────────────────────────────────────────────────
export function initAgendaSquadre({ apriIntervento } = {}) {
  const sec = document.getElementById('agenda-squadre')
  if (!sec) return
  sec.innerHTML = `
    <style>
      #agenda-squadre .ag-table td, #agenda-squadre .ag-table th { vertical-align:top; padding:6px; }
      #agenda-squadre .ag-cella { min-width:110px; position:relative; }
      #agenda-squadre .ag-dom { background:var(--gray-50, #f9fafb); }
      #agenda-squadre .ag-sett { background:#f0fdfa; }
      #agenda-squadre .ag-cella.over { background:#ccfbf1; }
      #agenda-squadre .ag-card { background:#fff; border:1px solid var(--gray-200); border-radius:4px; padding:2px 4px 2px 6px; margin-bottom:2px; font-size:11px; cursor:pointer; line-height:1.25; display:flex; justify-content:space-between; align-items:center; gap:2px; }
      #agenda-squadre .ag-card .ag-nome { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      #agenda-squadre .ag-blocco { border:1px solid var(--gray-200); border-radius:8px; margin-bottom:8px; background:#fff; }
      #agenda-squadre .ag-blocco > summary { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 10px; cursor:pointer; font-size:13px; background:var(--gray-50, #f9fafb); border-radius:8px; }
      #agenda-squadre .ag-blocco[open] > summary { border-bottom:1px solid var(--gray-200); border-radius:8px 8px 0 0; }
      #agenda-squadre .ag-conta { background:#0d9488; color:#fff; border-radius:10px; padding:0 8px; font-size:11.5px; font-weight:600; }
      #agenda-squadre .ag-comp { font-size:11.5px; color:var(--gray-500); }
      #agenda-squadre .ag-pill { font-size:11px; border:1px solid var(--gray-200); border-radius:10px; padding:0 6px; color:var(--gray-600, #4b5563); background:#fff; }
      #agenda-squadre .ag-pill-s { background:#f0fdfa; border-color:#99f6e4; color:#0f766e; }
      #agenda-squadre .ag-elenco { width:100%; border-collapse:collapse; font-size:12px; }
      #agenda-squadre .ag-elenco td { padding:3px 8px; border-bottom:1px solid var(--gray-100, #f3f4f6); vertical-align:middle; }
      #agenda-squadre .ag-riga { cursor:pointer; }
      #agenda-squadre .ag-riga:hover { background:#f0fdfa; }
      #agenda-squadre .ag-c-nome { font-weight:600; white-space:nowrap; }
      #agenda-squadre .ag-c-serv { color:var(--gray-500); width:100%; }
      #agenda-squadre .ag-c-n { color:var(--gray-500); white-space:nowrap; font-size:11px; }
      #agenda-squadre .ag-c-g, #agenda-squadre .ag-c-x { white-space:nowrap; text-align:right; }
      #agenda-squadre .ag-giorno { font-size:11.5px; padding:1px 4px; border:1px solid var(--gray-200); border-radius:4px; background:#fff; width:auto; }
      #agenda-squadre .ag-tag { font-size:10.5px; color:#c2410c; font-weight:600; }
      #agenda-squadre .ag-add-el { width:auto !important; display:inline-block; margin:6px 10px 8px; padding:2px 10px; font-size:12px; }
      @media (max-width: 640px) { #agenda-squadre .ag-c-serv { display:none; } }
      #agenda-squadre .ag-card[draggable=true] { cursor:grab; }
      #agenda-squadre .ag-x { border:none; background:none; color:var(--gray-400); cursor:pointer; font-size:14px; line-height:1; padding:0 2px; width:auto; }
      #agenda-squadre .ag-x:hover { color:#b91c1c; }
      #agenda-squadre .ag-add { border:1px dashed var(--gray-300); background:none; border-radius:6px; width:100%; color:var(--gray-400); cursor:pointer; font-size:14px; padding:0; }
      #agenda-squadre .ag-add:hover { color:#0d9488; border-color:#0d9488; }
      .ag-menu { position:fixed; z-index:1000; width:280px; background:#fff; border:1px solid var(--gray-300); border-radius:8px; padding:10px; box-shadow:0 8px 24px rgba(0,0,0,.15); font-family:inherit; }
      #agenda-squadre .table-container { overflow-y:visible; }
    </style>
    <div class="page-header" style="display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;">
      <div>
        <h1>Agenda squadre</h1>
        <p style="color:var(--gray-500);margin-top:8px;">Interventi della settimana assegnati alle squadre. Compaiono anche nell'app delle operatrici.</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <button class="btn btn-secondary btn-sm" id="ag-prev">◀</button>
        <input type="date" id="ag-settimana" class="form-input" style="max-width:160px;">
        <button class="btn btn-secondary btn-sm" id="ag-next">▶</button>
        <span id="ag-label" style="font-size:13px;color:var(--gray-500);"></span>
      </div>
    </div>
    <div class="card">
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        <button class="btn btn-primary btn-sm" id="ag-genera"><span class="nascondi-squadra">Genera settimana dai giri</span><span class="solo-squadra">Genera settimana</span></button>
        <button class="btn btn-secondary btn-sm" id="ag-svuota">Togli i pianificati della settimana</button>
        <span style="flex:1;"></span>
        <input type="search" id="ag-cerca" class="form-input" placeholder="Cerca contratto…" style="max-width:200px;font-size:12px;padding:4px 8px;">
        <button class="btn btn-sm" data-vista="elenco" title="Elenco compatto per squadra">Elenco</button>
        <button class="btn btn-sm" data-vista="griglia" title="Squadre × giorni">Griglia</button>
      </div>
      <p class="solo-squadra" style="font-size:12px;color:var(--gray-500);margin:0 0 10px;">"Genera settimana" crea l'agenda della settimana dai <strong>contratti assegnati alle squadre</strong> (sezione Squadre): un intervento per contratto (o due, se il contratto prevede 2 volte a settimana), tutti <strong>senza giorno</strong>, con la squadra che ha il contratto in quella settimana (una copertura temporanea prevale). Rigenerare non duplica quelli già in agenda. Servizi a richiesta e lavori straordinari si aggiungono a mano con il +.</p>
      <p class="nascondi-squadra" style="font-size:12px;color:var(--gray-500);margin:0 0 10px;">"Genera settimana" crea l'agenda della settimana <strong>solo dai giri</strong> (sezione Giri): per ogni giro che passa nella settimana, un intervento per contratto (o due, se il contratto prevede 2 volte a settimana), tutti <strong>senza giorno</strong>, con la squadra del giro (o quella che la copre temporaneamente). Rigenerare non duplica quelli già in agenda. Contratti fuori giro, servizi a richiesta e lavori straordinari si aggiungono a mano con il +.</p>
      <div id="ag-griglia"></div>
    </div>`
  _lun = lunediDi(new Date())
  const vai = n => { _lun = addDaysIso(_lun, n); carica() }
  document.getElementById('ag-prev').addEventListener('click', () => vai(-7))
  document.getElementById('ag-next').addEventListener('click', () => vai(7))
  document.getElementById('ag-settimana').addEventListener('change', e => {
    if (!e.target.value) return
    _lun = lunediDi(new Date(e.target.value + 'T12:00:00')); carica()
  })
  document.getElementById('ag-genera').addEventListener('click', e => generaSettimana(e.currentTarget))
  document.getElementById('ag-svuota').addEventListener('click', e => svuota(e.currentTarget))
  sec.querySelectorAll('[data-vista]').forEach(b => b.addEventListener('click', () => {
    _vista = b.dataset.vista
    try { localStorage.setItem('washin.agendaVista', _vista) } catch { /* niente storage */ }
    render()
  }))
  document.getElementById('ag-cerca').addEventListener('input', e => { _filtro = e.target.value; render() })

  const griglia = document.getElementById('ag-griglia')
  griglia.addEventListener('click', async e => {
    const az = e.target.closest('[data-azione]')?.dataset.azione
    if (az === 'aggiungi') { aggiungi(e.target.closest('[data-squadra]')); return }
    if (e.target.closest('select, summary')) return
    const card = e.target.closest('[data-iv]')
    if (!card) return
    if (az === 'togli') {
      const { error } = await supabase.from('interventi').delete().eq('id', card.dataset.iv)
      if (error) { showToast('Errore: ' + error.message, 'error'); return }
      await carica()
      return
    }
    if (apriIntervento) apriIntervento(card.dataset.iv)
  })
  // vista elenco: giorno scelto dal menu della riga; blocchi compressi ricordati tra un caricamento e l'altro
  griglia.addEventListener('change', e => {
    const sel = e.target.closest('select[data-azione="giorno"]')
    if (!sel) return
    const iv = _interventi.find(x => x.id === sel.closest('[data-iv]').dataset.iv)
    if (iv) sposta(iv.id, iv.squadra_id, sel.value === 'S' ? 'S' : Number(sel.value))
  })
  griglia.addEventListener('toggle', e => {
    const d = e.target.closest?.('details.ag-blocco')
    if (!d || _filtro) return
    if (d.open) _chiuse.delete(d.dataset.squadra); else _chiuse.add(d.dataset.squadra)
  }, true)
  griglia.addEventListener('dragstart', e => {
    const card = e.target.closest('.ag-card')
    if (!card) return
    _drag = card.dataset.iv
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', _drag)
  })
  griglia.addEventListener('dragover', e => {
    const td = e.target.closest('.ag-cella')
    if (!td || !_drag) return
    e.preventDefault()
    griglia.querySelectorAll('.ag-cella.over').forEach(x => x !== td && x.classList.remove('over'))
    td.classList.add('over')
  })
  griglia.addEventListener('dragleave', e => { e.target.closest?.('.ag-cella')?.classList.remove('over') })
  griglia.addEventListener('drop', e => {
    const td = e.target.closest('.ag-cella')
    if (!td || !_drag) return
    e.preventDefault()
    const id = _drag
    _drag = null
    sposta(id, td.dataset.squadra, td.dataset.giorno === 'S' ? 'S' : Number(td.dataset.giorno))
  })
  griglia.addEventListener('dragend', () => { _drag = null; griglia.querySelectorAll('.ag-cella.over').forEach(x => x.classList.remove('over')) })

  document.querySelectorAll('a[data-target="agenda-squadre"], [data-sheet-target="agenda-squadre"]').forEach(a =>
    a.addEventListener('click', () => carica()))
  document.addEventListener('washin:associazione', () => carica())
  carica()
}

// Per i fogli ore: interventi pianificati in una settimana → Set "contratto|servizio|giorno" e "contratto||giorno"
export async function pianificatiSettimana(lun, { squadraId = null, operatoreId = null } = {}) {
  const dom = addDaysIso(lun, 6)
  let q = supabase.from('interventi').select('contratto_id, servizio_id, data_pianificata, senza_giorno, squadra_id, operatore_id, operatore2_id')
    .gte('data_pianificata', lun).lte('data_pianificata', dom).neq('stato', 'annullato')
  const ors = []
  if (squadraId) ors.push(`squadra_id.eq.${squadraId}`)
  if (operatoreId) ors.push(`operatore_id.eq.${operatoreId}`, `operatore2_id.eq.${operatoreId}`)
  if (ors.length) q = q.or(ors.join(','))
  const { data, error } = await q
  if (error) { console.warn(error.message); return new Set() }
  const out = new Set()
  for (const iv of data || []) {
    // senza giorno: previsto in tutta la settimana (lun-sab)
    const giorni = iv.senza_giorno ? [0, 1, 2, 3, 4, 5]
      : [Math.round((new Date(iv.data_pianificata + 'T12:00:00') - new Date(lun + 'T12:00:00')) / 86400000)]
    for (const d of giorni) {
      out.add(`${iv.contratto_id}|${iv.servizio_id || ''}|${d}`)
      out.add(`${iv.contratto_id}||${d}`)
    }
  }
  return out
}
