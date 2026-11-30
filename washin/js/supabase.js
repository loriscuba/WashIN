import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm'

const SUPABASE_URL = window.SUPABASE_URL
const SUPABASE_ANON_KEY = window.SUPABASE_ANON_KEY

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  const errorDiv = document.getElementById('error-msg')
  if (errorDiv) {
    errorDiv.textContent = 'Errore: configurazione Supabase mancante. Verifica che washin/js/config.js sia presente e accessibile.'
    errorDiv.style.display = 'block'
  }
  throw new Error('Supabase config missing. Ensure washin/js/config.js defines window.SUPABASE_URL and window.SUPABASE_ANON_KEY.')
}

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY)

// ── Scadenza sessione per inattività ─────────────────────────────────────────
// Supabase di suo non chiude mai la sessione: il token si rinnova da solo e il
// refresh token non scade. Qui chiudiamo la sessione dopo INATTIVITA_MAX_MS
// senza attività (anche a browser chiuso: l'ultimo momento attivo è salvato).
export const INATTIVITA_MAX_MS = 8 * 60 * 60 * 1000 // 8 ore
const KEY_ULTIMA_ATTIVITA = 'washin_ultima_attivita'

function leggiUltimaAttivita() {
  try { return Number(localStorage.getItem(KEY_ULTIMA_ATTIVITA)) || 0 } catch { return 0 }
}
export function segnaAttivita() {
  try { localStorage.setItem(KEY_ULTIMA_ATTIVITA, String(Date.now())) } catch { /* storage non disponibile */ }
}
function paginaLogin() {
  const p = window.location.pathname
  return (p.includes('/admin/') || p.includes('/operatore/')) ? '../index.html' : 'index.html'
}

async function chiudiSeInattiva() {
  const { data } = await supabase.auth.getSession()
  if (!data?.session) return false
  const ultima = leggiUltimaAttivita()
  if (!ultima) { segnaAttivita(); return false } // prima volta dopo l'aggiornamento
  if (Date.now() - ultima < INATTIVITA_MAX_MS) return false
  await supabase.auth.signOut({ scope: 'local' })
  try { localStorage.removeItem(KEY_ULTIMA_ATTIVITA) } catch { /* ignora */ }
  return true
}

// All'apertura della pagina: se la sessione salvata è troppo vecchia la chiudo
// prima che le pagine la usino (gli import aspettano questo await).
if (await chiudiSeInattiva() && paginaLogin() === '../index.html') {
  window.location.replace('../index.html?scaduta=1')
}

let ultimaScrittura = 0
function suAttivita() {
  const ora = Date.now()
  if (ora - ultimaScrittura < 60 * 1000) return // al massimo una scrittura al minuto
  ultimaScrittura = ora
  segnaAttivita()
}
;['click', 'keydown', 'touchstart', 'scroll'].forEach(ev =>
  window.addEventListener(ev, suAttivita, { passive: true, capture: true }))


async function controllaEReindirizza() {
  if (await chiudiSeInattiva()) window.location.href = paginaLogin() + '?scaduta=1'
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') controllaEReindirizza()
})
setInterval(controllaEReindirizza, 60 * 1000)

export default supabase

export async function getUser(){
  const { data, error } = await supabase.auth.getUser()
  if (error) throw error
  return data.user
}

export async function getUserProfile(userId){
  if (!userId) return null
  const { data, error } = await supabase
    .from('profili')
    .select('*')
    .eq('user_id', userId)
    .single()

  if (error) throw error
  return data
}
