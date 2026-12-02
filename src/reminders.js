// Calcula os avisos de vencimento (função pura, testável fora do iPhone).
// bills: [{ nome, valor, due: 'AAAA-MM-DD' | null, pago }]
// opts: { dias: quantos dias antes, hora: 'HH:MM', ocultar: esconder valor, fmt: formata dinheiro }
export const MAX_AVISOS = 60; // o iPhone guarda no máximo 64 avisos agendados por app

export function buildReminders(bills, { dias, hora, ocultar, fmt }, now = new Date()) {
  const [hh, mm] = hora.split(':').map(Number);
  const quando = dias === 0 ? 'vence hoje' : dias === 1 ? 'vence amanhã' : `vence em ${dias} dias`;
  const out = [];
  for (const b of bills) {
    if (b.pago || !b.due) continue;
    const [y, mo, d] = b.due.split('-').map(Number);
    const at = new Date(y, mo - 1, d - dias, hh, mm);
    if (at.getTime() < now.getTime() + 30000) continue; // já passou (ou é agora): não agenda
    const valor = ocultar ? '' : ` · ${fmt(b.valor)}`;
    out.push({ at, title: `${b.nome} ${quando}`, body: `${b.nome}${valor} · vencimento ${b.due.slice(8, 10)}/${b.due.slice(5, 7)}. Toque para abrir suas contas.` });
  }
  out.sort((a, b) => a.at - b.at);
  return out.slice(0, MAX_AVISOS);
}
