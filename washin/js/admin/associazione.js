// A cosa è associato un contratto (impostazioni.associazione_contratti):
//   'tutti'      operatrici fisse + giri + squadre, come finora (predefinito)
//   'giro'       il contratto sta in un giro della squadra (le coperture temporanee restano)
//   'squadra'    il contratto è assegnato direttamente a una squadra (squadre_contratti); la sezione
//                Giri resta visibile e un nuovo giro si riempie con i contratti della squadra,
//                ma agenda e fogli ore partono ancora da squadre_contratti
//   'operatrice' il contratto ha le sue operatrici fisse (contratti_operatori), senza squadre né giri
// I dati degli altri livelli NON vengono cancellati: i campi si nascondono con le classi
// .nascondi-giro / .nascondi-squadra / .nascondi-operatrice (CSS su body[data-assoc]) e la
// generazione di agenda e fogli ore usa solo il livello scelto.
import supabase from '../supabase.js'

export const ASSOCIAZIONI = ['tutti', 'giro', 'squadra', 'operatrice']
const CHIAVE = 'associazione_contratti'
let _promessa = null

const valida = v => ASSOCIAZIONI.includes(v) ? v : 'tutti'

export function applicaAssociazione(v) {
  document.body.dataset.assoc = valida(v)
}

// Valore salvato (letto una volta sola e poi tenuto in memoria)
export function getAssociazione() {
  if (!_promessa) {
    _promessa = supabase.from('impostazioni').select('valore').eq('chiave', CHIAVE).maybeSingle()
      .then(({ data, error }) => {
        if (error) console.warn('associazione_contratti non letta', error.message)
        const v = valida(data?.valore)
        applicaAssociazione(v)
        return v
      })
  }
  return _promessa
}

export async function setAssociazione(v) {
  v = valida(v)
  const { error } = await supabase.from('impostazioni')
    .upsert({ chiave: CHIAVE, valore: v }, { onConflict: 'chiave' })
  if (error) throw error
  _promessa = Promise.resolve(v)
  applicaAssociazione(v)
  // le pagine già aperte (agenda, fogli ore) si ricaricano con il nuovo livello
  document.dispatchEvent(new CustomEvent('washin:associazione', { detail: v }))
}
