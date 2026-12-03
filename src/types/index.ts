export type ItemStatus = 'quebras' | 'freezer-estoque' | 'vitrine-atual' | 'cubas-saidas-vitrine' | 'excluidos';

export interface HistoryItem {
  timestamp: string;
  user: string;
  action: string;
}

export interface CardItem {
  id: string;
  title: string;
  status: ItemStatus;
  productionDate: string;
  entryDate: string;
  exitDate?: string;
  createdBy: string;
  createdAt: string;
  lastEditedBy: string;
  updatedAt: string;
  position: number;
  history: HistoryItem[];
  count?: number;
  groupedIds?: string[];
  // Preenchido quando a cuba foi criada pelo sistema ao concluir uma transferência da fábrica
  transferenciaCubasId?: number | null;
}

export interface ColumnData {
  id: ItemStatus;
  title: string;
  maxCapacity?: number;
}
