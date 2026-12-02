// Decide o que fazer com cada lançamento do extrato (funções puras, testáveis fora do iPhone):
//  - entrada  -> vira receita (ou "já lançada", se você já digitou igual)
//  - saída    -> paga uma conta do mês (Sabesp, NET, aluguel…), ou vira despesa com categoria sugerida,
//                ou "já lançada", ou vem desmarcada (fatura do cartão, investimento, transferência entre contas)

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const PARADAS = new Set(['conta', 'contas', 'pagto', 'pgto', 'pagamento', 'boleto', 'debito', 'compra', 'transf', 'transferencia',
  'para', 'pix', 'servicos', 'servico', 'enviado', 'enviada', 'recebido', 'recebida', 'cartao', 'mensal', 'mensalidade', 'fatura', 'parcela']);
const tokens = s => norm(s).replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(t => t.length >= 4 && !PARADAS.has(t));

// gasto que não deve contar como despesa nova (vem desmarcado, com o motivo)
const NAO_GASTO = [
  [/fatura|cartao de credito|cart cred|pagto cartao|pag cartao|pagamento de cartao/, 'pagamento da fatura do cartão: marque só se você não lança as compras do cartão uma por uma'],
  [/aplicac|aplic\b|investimento|\bcdb\b|\brdb\b|\blci\b|\blca\b|poupanc|caixinha|cofrinho|porquinho|tesouro|corretora|\bresgate\b/, 'dinheiro guardado ou investido, não é gasto'],
  [/mesma titularidade|entre contas|conta propria|para conta de mesmo titular/, 'transferência entre suas contas'],
];

// categoria sugerida para o gasto (só usa categorias que existem no seu app)
const CATS_GASTO = [
  ['Assinaturas', /netflix|spotify|disney|\bhbo\b|\bmax\b|prime video|amazon prime|youtube|apple\.?com|icloud|google one|deezer|globoplay|paramount|crunchyroll|chatgpt|openai/],
  ['Alimentação', /ifood|99 ?food|rappi|restaurante|lanchonete|padaria|panificadora|supermerc|mercado(?! ?livre| ?pago)|atacad|assai|carrefour|pao de acucar|hortifruti|acougue|burger|mc ?donald|\bbk\b|pizza|cafeteria|starbucks|lanche|sushi|food|doce|confeit|sorvet|\bacai\b|chocolate|cacau show|kopenhagen|emporio|quitanda|hortifruti|adega|bebidas|pastel|esfiha|churrasc|subway|outback/],
  ['Transporte', /\buber\b|99 ?(pop|app|taxi)|cabify|posto|combust|shell|ipiranga|petrobras|estacionamento|sem parar|conectcar|veloe|pedagio|metro|onibus|bilhete unico|\bcptm\b|recarga top/],
  ['Contas', /sabesp|copasa|sanepar|cedae|embasa|enel|eletropaulo|cemig|copel|\blight\b|celpe|coelba|cpfl|energisa|equatorial|neoenergia|comgas|naturgy|\bnet\b|claro|vivo|\btim\b|\boi\b|internet|telefon|\bagua\b|\bluz\b|energia/],
  ['Moradia', /aluguel|condominio|iptu|imobiliar/],
  ['Saúde', /farmacia|drogaria|droga ?raia|drogasil|pague menos|panvel|hospital|clinica|laboratorio|unimed|\bamil\b|hapvida|sulamerica|odonto|dentista|academia|smart ?fit|bluefit|gympass|wellhub/],
  ['Educação', /escola|faculdade|universidade|curso|udemy|alura|livraria/],
  ['Lazer', /cinema|ingresso|sympla|steam|playstation|xbox|nintendo|\bbar\b|balada|hotel|airbnb|booking|decolar/],
  ['Compras', /amazon|mercado ?livre|shopee|shein|magalu|magazine|americanas|casas bahia|aliexpress|renner|riachuelo|\bc&a\b|zara|netshoes|centauro/],
];
export function sugerirCategoriaGasto(desc, nomes, padrao = 'Outros') {
  const d = norm(desc);
  for (const [cat, re] of CATS_GASTO) if (re.test(d) && nomes.includes(cat)) return cat;
  return nomes.includes(padrao) ? padrao : nomes[0];
}

const diasEntre = (a, b) => Math.abs((Date.UTC(...a.split('-').map((v, i) => (i === 1 ? v - 1 : +v))) - Date.UTC(...b.split('-').map((v, i) => (i === 1 ? v - 1 : +v)))) / 864e5);
const mesmoValor = (a, b) => Math.abs(a - b) < 0.011;

/**
 * entradas/saidas: itens do extrato do mês ({ data, valor (positivo), descricao, ref, marcado, motivo })
 * contas: contas do mês ainda não pagas ({ kind, id, nome, valor })
 * lancamentos: lançamentos do mês que você digitou ({ id, tipo, descricao, valor, data })
 * categorias: nomes das suas categorias de despesa
 */
export function conciliar({ entradas, saidas, contas, lancamentos, categorias }) {
  const usadosL = new Set(), usadasC = new Set();
  // já digitado por você: mesmo tipo, até 3 dias de diferença e
  //  - mesmo valor, ou
  //  - valor quase igual (centavos, até 2%) com nome parecido (ex.: "Salário" R$ 1.327,00 x "PAGTO SALÁRIOS" R$ 1.327,11)
  const jaLancado = (x, tipo) => {
    const dx = norm(x.descricao), tx = tokens(x.descricao);
    let melhor = null, nota = 0;
    for (const t of lancamentos) {
      if (usadosL.has(t.id) || t.tipo !== tipo || diasEntre(t.data, x.data) > 3) continue;
      const nomeBate = tokens(t.descricao).some(k => tx.includes(k) || dx.includes(k));
      const igual = mesmoValor(t.valor, x.valor);
      const perto = Math.abs(t.valor - x.valor) <= Math.max(1, x.valor * 0.02);
      const n = igual && nomeBate ? 4 : igual ? 3 : perto && nomeBate ? 2 : 0;
      if (n > nota) { nota = n; melhor = t; }
    }
    if (melhor) usadosL.add(melhor.id);
    return melhor;
  };
  const outE = entradas.map(x => {
    const dup = jaLancado(x, 'receita');
    return dup ? { ...x, acao: 'receita', marcado: false, motivo: `você já lançou “${dup.descricao}”` } : { ...x, acao: 'receita' };
  });
  const outS = saidas.map(x => {
    const d = norm(x.descricao);
    // 1) paga uma conta do mês: nome parecido (e valor próximo) ou valor exatamente igual
    const tk = tokens(x.descricao);
    const cands = contas.filter(c => !usadasC.has(c.kind + c.id)).map(c => {
      const nomeBate = tokens(c.nome).some(t => tk.includes(t) || d.includes(t));
      const valorIgual = mesmoValor(c.valor, x.valor);
      const valorPerto = Math.abs(c.valor - x.valor) <= Math.max(1, c.valor * 0.35);
      const nota = (nomeBate && valorIgual ? 3 : 0) + (nomeBate && valorPerto ? 2 : 0) + (valorIgual ? 1 : 0);
      return { c, nota };
    }).filter(o => o.nota > 0).sort((a, b) => b.nota - a.nota);
    if (cands.length) {
      const c = cands[0].c; usadasC.add(c.kind + c.id);
      return { ...x, acao: 'pagar', conta: { kind: c.kind, id: c.id, nome: c.nome }, marcado: true, motivo: '' };
    }
    // 2) você já digitou esse gasto
    const dup = jaLancado(x, 'despesa');
    if (dup) return { ...x, acao: 'despesa', categoria: sugerirCategoriaGasto(x.descricao, categorias), marcado: false, motivo: `você já lançou “${dup.descricao}”` };
    // 3) não é gasto novo (fatura do cartão, investimento, transferência entre contas)
    const nao = NAO_GASTO.find(([re]) => re.test(d));
    if (nao) return { ...x, acao: 'despesa', categoria: sugerirCategoriaGasto(x.descricao, categorias), marcado: false, motivo: nao[1] };
    // 4) gasto novo
    return { ...x, acao: 'despesa', categoria: sugerirCategoriaGasto(x.descricao, categorias), marcado: true, motivo: '' };
  });
  return { entradas: outE, saidas: outS };
}
