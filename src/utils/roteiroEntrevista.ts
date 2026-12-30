/*
 * Roteiro das entrevistas (RH > Entrevistas): conteúdo do modal que abre ao clicar numa entrevista.
 * Os itens aparecem na ordem em que estão aqui.
 */

// Textos prontos, só para leitura. Quebras de linha e recuos no texto são mantidos.
export const TEXTOS: { titulo: string; texto: string }[] = [
  {
    titulo: "Atendente: R$ 1.702 (após experiência sobe para R$ 1.910)",
    texto: `• Vales: VR ( R$ 17 por dia trabalhado ) ~ R$ 400/mês + R$ 300 de vale loja
• Bonus e metas podendo chegar a R$ 500/mês
• Meta mensal + Bonus por dia trabalhado caso atinja x faturamento na loja.
• Desconto funcionário: 40% de desconto em todos os produtos
• Horários: 11:20 até 19:40 com 1hr de intervalo
• Horário de Saída Flexível
• Vale Transporte
• Uniformes
• Uso de celular
• Estrutura da loja (Geladeira e microondas)
• Funções: Atendente de Lanchonete
      • Atendimento ao cliente
      • Montagem dos produtos
      • Cobrança dos clientes
      • Limpeza do local
      • Treinamentos`,
  },
  {
    titulo: "O que eu preciso",
    texto: `• Pessoal de confiança
• Chega, atende, fecha e vai embora
• Chave de acesso
• Eu não estou todo o dia na loja, então preciso confiar em vc`,
  },
];

export interface Pergunta {
  id: string;
  pergunta: string;
  // Sem opcoes nem numero, o campo é de texto livre.
  opcoes?: string[]; // lista de escolha
  numero?: { min: number; max: number }; // número inteiro
}

const SIM_NAO = ["Sim", "Não"];

// Perguntas com espaço para anotar a resposta.
// O id liga a resposta salva à pergunta: não repita e não mude depois de usar (o texto da pergunta pode mudar).
export const PERGUNTAS: Pergunta[] = [
  { id: "idade", pergunta: "Idade", numero: { min: 0, max: 120 } },
  { id: "trabalhando", pergunta: "Está trabalhando atualmente ?" },
  { id: "experiencia", pergunta: "Aonde já trabalhou ?" },
  { id: "moradia", pergunta: "Mora aonde ?" },
  { id: "mora_com", pergunta: "Mora com quem ?" },
  { id: "ensino_medio", pergunta: "Ensino médio completo ?", opcoes: SIM_NAO },
  { id: "faculdade", pergunta: "Pretende fazer faculdade ?" },
  { id: "fuma", pergunta: "Fuma ?", opcoes: SIM_NAO },
  { id: "estado_civil", pergunta: "Estado civil ?", opcoes: ["Solteiro", "Casado", "Divorciado"] },
  { id: "filhos", pergunta: "Tem filhos ?", numero: { min: 0, max: 10 } },
  { id: "condicao_medica", pergunta: "Tem alguma condição médica que te impossibilite de exercer a função de atendente ?" },
];
