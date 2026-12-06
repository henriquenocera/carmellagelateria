// Lê um campo do checklist de fechamento (waffles/massas, brownies, panos).
// Formato atual (todas as lojas): coluna jsonb `inventory` = { waffles, brownies, panos },
// com textos como "Waffles: 8 total [5 un (venc. 10/12/2026), 3 un (venc. 12/12/2026)]".
// Formato antigo: colunas `massas` / `brownies` / `panos` com valores como "5 [...]".
// O inventory tem prioridade; as colunas antigas ficam como fallback para registros antigos.
export const resolverCampoChecklist = (data, oldKey, ...inventoryKeys) => {
  if (!data) return null;
  let inv = data.inventory;
  if (typeof inv === "string") {
    try {
      inv = JSON.parse(inv);
    } catch {
      inv = null;
    }
  }
  if (inv && typeof inv === "object") {
    for (const k of inventoryKeys) {
      const foundKey = Object.keys(inv).find((key) => key.toLowerCase() === k.toLowerCase());
      if (foundKey && inv[foundKey] !== null && inv[foundKey] !== undefined && String(inv[foundKey]).trim() !== "") {
        return String(inv[foundKey]);
      }
    }
  }
  const oldVal = data[oldKey];
  if (oldVal !== null && oldVal !== undefined && String(oldVal).trim() !== "") {
    return String(oldVal);
  }
  return null;
};

// Extrai o total numérico de um campo do checklist ("5 [...]" ou "Waffles: 8 total [...]").
export const extrairTotalChecklist = (valorString) => {
  if (!valorString) return 0;
  const semLotes = String(valorString).split("[")[0];
  const match = semLotes.match(/\d+/);
  return match ? parseInt(match[0], 10) : 0;
};

export const avaliarRegrasDeNegocio = (dados) => {
  const notificacoes = [];

  if (!dados) return notificacoes;

  const { estoque, checklists } = dados;

  const extrairNumero = (valorString) => {
    if (!valorString) return 0;
    const match = String(valorString).trim().match(/^\d+/);
    return match ? parseInt(match[0], 10) : 0;
  };

  // Definição dos limites para cada loja
  const regras = {
    ahu: {
      nome: 'Ahú',
      maxVitrine: 16,
      minTotal: 22
    },
    altoxv: {
      nome: 'Alto da XV',
      maxVitrine: 12,
      minTotal: 18
    }
  };

  const checarCubasVelhas = (itensEstoqueDetalhado, idPrefix, lojaNome) => {
    if (!itensEstoqueDetalhado) return;
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);

    itensEstoqueDetalhado.forEach(item => {
      if (item.production_date) {
        let prodDateObj;
        const parts = item.production_date.split('-');
        if (parts.length === 3) {
          prodDateObj = new Date(parts[0], parts[1] - 1, parts[2]);
        } else {
          prodDateObj = new Date(item.production_date);
        }

        const diffTime = hoje - prodDateObj;
        const daysOld = Math.floor(diffTime / (1000 * 60 * 60 * 24));

        if (daysOld > 45) {
          const nomeSabor = item.title ? item.title.trim() : 'Desconhecido';
          const formatData = (d) => `${d.getDate().toString().padStart(2, '0')}/${(d.getMonth() + 1).toString().padStart(2, '0')}/${d.getFullYear()}`;
          notificacoes.push({
            id: `${idPrefix}-cuba-velha-${item.id || Math.random()}`,
            tipo: 'erro',
            titulo: `Cuba Antiga no Freezer - ${lojaNome}`,
            mensagem: `O sabor ${nomeSabor} está no freezer há ${daysOld} dias (Produção: ${formatData(prodDateObj)}).`
          });
        }
      }
    });
  };

  // ---- Loja Ahú ----
  if (estoque.ahu) {
    checarCubasVelhas(estoque.ahu.itensEstoqueDetalhado, 'ahu', regras.ahu.nome);
    const totalAhu = estoque.ahu.vitrine + estoque.ahu.estoque;

    // Regra 1: Vitrine acima do máximo
    if (estoque.ahu.vitrine > regras.ahu.maxVitrine) {
      notificacoes.push({
        id: 'ahu-vitrine-alta',
        tipo: 'aviso',
        titulo: 'Excesso na Vitrine - Ahú',
        mensagem: `A vitrine está com ${estoque.ahu.vitrine} cubas expostas. O limite máximo da loja Ahú é de ${regras.ahu.maxVitrine} cubas.`
      });
    } else if (estoque.ahu.vitrine < regras.ahu.maxVitrine) {
      // Regra 2: Vitrine abaixo do máximo
      notificacoes.push({
        id: 'ahu-vitrine-baixa',
        tipo: 'aviso',
        titulo: 'Vitrine Baixa - Ahú',
        mensagem: `A vitrine está com ${estoque.ahu.vitrine} cubas expostas. Há espaço para mais ${regras.ahu.maxVitrine - estoque.ahu.vitrine} cubas (O limite é ${regras.ahu.maxVitrine}).`
      });
    }

    // Regra 2: Quantidade total de cubas menor que o estipulado
    if (totalAhu < regras.ahu.minTotal) {
      notificacoes.push({
        id: 'ahu-estoque-baixo',
        tipo: 'erro',
        titulo: 'Estoque Baixo de Cubas - Ahú',
        mensagem: `Atenção: A loja Ahú está com apenas ${totalAhu} cubas no total (Vitrine + Freezer). O mínimo de segurança é ${regras.ahu.minTotal} cubas.`
      });
    }

    if (estoque.ahu.itensVitrine) {
      // Regra 3: Sabor obrigatório (Chocolate)
      const temChocolate = estoque.ahu.itensVitrine.includes('chocolate');
      if (!temChocolate) {
        notificacoes.push({
          id: 'ahu-falta-chocolate',
          tipo: 'aviso',
          titulo: 'Falta de Chocolate na Vitrine - Ahú',
          mensagem: 'O sabor Chocolate é obrigatório e não está presente na vitrine da loja Ahú.'
        });
      }

      // Regra 4: Sabor obrigatório (Baunilha)
      const temBaunilha = estoque.ahu.itensVitrine.includes('baunilha');
      if (!temBaunilha) {
        notificacoes.push({
          id: 'ahu-falta-baunilha',
          tipo: 'aviso',
          titulo: 'Falta de Baunilha na Vitrine - Ahú',
          mensagem: 'O sabor Baunilha é obrigatório e não está presente na vitrine da loja Ahú.'
        });
      }
    }

    if (estoque.ahu.itensEstoque) {
      // Regra 5: Reserva obrigatória no Freezer (Chocolate)
      const temChocolateFreezer = estoque.ahu.itensEstoque.includes('chocolate');
      if (!temChocolateFreezer) {
        notificacoes.push({
          id: 'ahu-falta-chocolate-freezer',
          tipo: 'aviso',
          titulo: 'Falta de Chocolate no Freezer - Ahú',
          mensagem: 'O sabor Chocolate precisa ter pelo menos 1 cuba de reserva no freezer da loja Ahú.'
        });
      }

      // Regra 6: Reserva obrigatória no Freezer (Baunilha)
      const temBaunilhaFreezer = estoque.ahu.itensEstoque.includes('baunilha');
      if (!temBaunilhaFreezer) {
        notificacoes.push({
          id: 'ahu-falta-baunilha-freezer',
          tipo: 'aviso',
          titulo: 'Falta de Baunilha no Freezer - Ahú',
          mensagem: 'O sabor Baunilha precisa ter pelo menos 1 cuba de reserva no freezer da loja Ahú.'
        });
      }
    }
  }

  // Regras de Checklist - Loja Ahú
  if (checklists && checklists.ahu) {
    const numMassas = extrairTotalChecklist(resolverCampoChecklist(checklists.ahu, "massas", "waffles", "massas"));
    const numBrownies = extrairTotalChecklist(resolverCampoChecklist(checklists.ahu, "brownies", "brownies"));

    if (numMassas < 5) {
      notificacoes.push({
        id: 'ahu-massas-baixo',
        tipo: 'erro',
        titulo: `Falta de Waffles - Ahú (${numMassas} un.)`
      });
    }

    if (numBrownies < 6) {
      notificacoes.push({
        id: 'ahu-brownies-baixo',
        tipo: 'erro',
        titulo: `Falta de Brownies - Ahú (${numBrownies} un.)`
      });
    }
  }

  // ---- Loja Alto da XV ----
  if (estoque.altoxv) {
    checarCubasVelhas(estoque.altoxv.itensEstoqueDetalhado, 'altoxv', regras.altoxv.nome);
    const totalXv = estoque.altoxv.vitrine + estoque.altoxv.estoque;

    // Regra 1: Vitrine acima do máximo
    if (estoque.altoxv.vitrine > regras.altoxv.maxVitrine) {
      notificacoes.push({
        id: 'altoxv-vitrine-alta',
        tipo: 'aviso',
        titulo: 'Excesso na Vitrine - Alto da XV',
        mensagem: `A vitrine está com ${estoque.altoxv.vitrine} cubas expostas. O limite máximo do Alto da XV é de ${regras.altoxv.maxVitrine} cubas.`
      });
    } else if (estoque.altoxv.vitrine < regras.altoxv.maxVitrine) {
      // Regra 2: Vitrine abaixo do máximo
      notificacoes.push({
        id: 'altoxv-vitrine-baixa',
        tipo: 'aviso',
        titulo: 'Vitrine Baixa - Alto da XV',
        mensagem: `A vitrine está com ${estoque.altoxv.vitrine} cubas expostas. Há espaço para mais ${regras.altoxv.maxVitrine - estoque.altoxv.vitrine} cubas (O limite é ${regras.altoxv.maxVitrine}).`
      });
    }

    // Regra 2: Quantidade total de cubas menor que o estipulado
    if (totalXv < regras.altoxv.minTotal) {
      notificacoes.push({
        id: 'altoxv-estoque-baixo',
        tipo: 'erro',
        titulo: 'Estoque Baixo de Cubas - Alto da XV',
        mensagem: `Atenção: A loja Alto da XV está com apenas ${totalXv} cubas no total (Vitrine + Freezer). O mínimo de segurança é ${regras.altoxv.minTotal} cubas.`
      });
    }

    if (estoque.altoxv.itensVitrine) {
      // Regra 3: Sabor obrigatório (Chocolate)
      const temChocolate = estoque.altoxv.itensVitrine.includes('chocolate');
      if (!temChocolate) {
        notificacoes.push({
          id: 'altoxv-falta-chocolate',
          tipo: 'aviso',
          titulo: 'Falta de Chocolate na Vitrine - Alto da XV',
          mensagem: 'O sabor Chocolate é obrigatório e não está presente na vitrine da loja Alto da XV.'
        });
      }

      // Regra 4: Sabor obrigatório (Baunilha)
      const temBaunilha = estoque.altoxv.itensVitrine.includes('baunilha');
      if (!temBaunilha) {
        notificacoes.push({
          id: 'altoxv-falta-baunilha',
          tipo: 'aviso',
          titulo: 'Falta de Baunilha na Vitrine - Alto da XV',
          mensagem: 'O sabor Baunilha é obrigatório e não está presente na vitrine da loja Alto da XV.'
        });
      }
    }

    if (estoque.altoxv.itensEstoque) {
      // Regra 5: Reserva obrigatória no Freezer (Chocolate)
      const temChocolateFreezer = estoque.altoxv.itensEstoque.includes('chocolate');
      if (!temChocolateFreezer) {
        notificacoes.push({
          id: 'altoxv-falta-chocolate-freezer',
          tipo: 'aviso',
          titulo: 'Falta de Chocolate no Freezer - Alto da XV',
          mensagem: 'O sabor Chocolate precisa ter pelo menos 1 cuba de reserva no freezer da loja Alto da XV.'
        });
      }

      // Regra 6: Reserva obrigatória no Freezer (Baunilha)
      const temBaunilhaFreezer = estoque.altoxv.itensEstoque.includes('baunilha');
      if (!temBaunilhaFreezer) {
        notificacoes.push({
          id: 'altoxv-falta-baunilha-freezer',
          tipo: 'aviso',
          titulo: 'Falta de Baunilha no Freezer - Alto da XV',
          mensagem: 'O sabor Baunilha precisa ter pelo menos 1 cuba de reserva no freezer da loja Alto da XV.'
        });
      }
    }
  }

  // Regras de Checklist - Loja Alto da XV
  if (checklists && checklists.altoxv) {
    const numMassas = extrairTotalChecklist(resolverCampoChecklist(checklists.altoxv, "massas", "waffles", "massas"));
    const numBrownies = extrairTotalChecklist(resolverCampoChecklist(checklists.altoxv, "brownies", "brownies"));

    if (numMassas < 5) {
      notificacoes.push({
        id: 'altoxv-massas-baixo',
        tipo: 'erro',
        titulo: `Falta de Waffles - Alto da XV (${numMassas} un.)`
      });
    }

    if (numBrownies < 6) {
      notificacoes.push({
        id: 'altoxv-brownies-baixo',
        tipo: 'erro',
        titulo: `Falta de Brownies - Alto da XV (${numBrownies} un.)`
      });
    }
  }

  return notificacoes;
};
