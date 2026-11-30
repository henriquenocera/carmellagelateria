// Checklist de Tarefas Principais da Loja Ahú (Abertura e Fechamento)
// Edite este arquivo para adicionar, remover ou alterar as principais tarefas do checklist.
// A lista completa de rotinas continua em checklists.js (página "Tarefas").
//
// IDs especiais (mantenha se quiser os campos extras na página de Checklist):
//   p_money     -> contador de notas e moedas do malote (Abertura)
//   pf_waffles  -> inventário de waffles com lotes e vencimento (Fechamento)
//   pf_brownies -> inventário de brownies com lotes e vencimento (Fechamento)
//   pf_panos    -> contagem de panos (Fechamento)

export const checklistPrincipaisAbertura = [
  {
    title: "1ª - Equipamentos",
    items: [
      { id: "p_money", title: "Contagem de Notas e Moedas do Malote", subtitle1: "Preencha os valores abaixo" },
      { id: "p1", title: "Vitrine Ligada", subtitle1: "" },
      { id: "p2", title: "Máquina de café e moedor Ligados", subtitle1: "" },
      { id: "p4", title: "Caixa aberto no PDV com o valor real do malote", subtitle1: "" },
    ]
  },
  {
    title: "2ª - Organização",
    items: [
      { id: "p6", title: "Relatório dos Salgados Atualizado", subtitle1: "" },
      { id: "p7", title: "Todos os Sacos de lixos colocados", subtitle1: "" },
    ]
  },
  {
    title: "3ª - Limpeza",
    items: [
      { id: "p3", title: "Banheiro dos Clientes Limpo", subtitle1: "Papel higiênico e papel toalha repostos" },
    ]
  },
  {
    title: "4ª - Abertura",
    items: [
      { id: "p8", title: "Loja do Ifood aberta", subtitle1: "" },
      { id: "p10", title: "Conferir toppings do Ifood", subtitle1: "" },
      { id: "p11", title: "Porta de entrada dos funcionários Trancada", subtitle1: "Porta de metal do corredor" },
      { id: "p12", title: "Mesas externas e saco pet colocados", subtitle1: "" },
      { id: "p13", title: "Quebras conferidas", subtitle1: "" },
    ]
  }
];

export const checklistPrincipaisFechamento = [
  {
    title: "1ª - Fechamento (19:00)",
    items: [
      { id: "pf1", title: "Foto das Frutas", subtitle1: "Enviada no grupo do whatsapp da loja" },
      { id: "pf2", title: "Estoque de cubas conferido no sistema", subtitle1: "" },
      { id: "pf3", title: "Mesas externas e saco pet recolhidos", subtitle1: "" },
      { id: "pf4", title: "Janela do salão dos clientes Fechada", subtitle1: "" },
      { id: "pf5", title: "Portas de enrolar Fechadas", subtitle1: "" },
      { id: "pf6", title: "Cubas da vitrine guardadas no freezer", subtitle1: "" },
      { id: "pf7", title: "Vitrine Desligada", subtitle1: "" },
      { id: "pf8", title: "Máquina de Café Desligada", subtitle1: "" },
      { id: "pf9", title: "Tablet e Máquininha de Cartão Carregando", subtitle1: "" },
      { id: "pf10", title: "Caixa fechado no PDV", subtitle1: "" },
      { id: "pf11", title: "Pote de Casquinha fechado", subtitle1: "" },
      { id: "pf12", title: "Todos os lixos retirados", subtitle1: "" },
      { id: "pf13", title: "Conferir Geladeira", subtitle1: "Se não sobrou nenhuma cuba ou quebra" },
      { id: "pf14", title: "Freezer, geladeira e friobar bem fechados", subtitle1: "" },
      { id: "pf15", title: "Luzes e computador desligados", subtitle1: "" },
    ]
  },
  {
    title: "2ª - Inventário",
    items: [
      { id: "pf_waffles", title: "Inventário de Waffles", subtitle1: "Informe as quantidades e datas de vencimento" },
      { id: "pf_brownies", title: "Inventário de Brownies", subtitle1: "Informe as quantidades e datas de vencimento" },
      { id: "pf_panos", title: "Contagem de Panos", subtitle1: "Informe a quantidade total de panos" }
    ]
  }
];
