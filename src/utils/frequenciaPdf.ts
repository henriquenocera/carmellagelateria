import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

// Geração do PDF de frequência. O visual fica isolado aqui para poder ser trocado
// pelo template de escalas sem mexer na página.

export interface FrequenciaPdfEmployee {
  id: string;
  name: string;
  shortId?: string | null;
  // status por data (yyyy-mm-dd) já resolvido (salvo ou padrão); null = antes da admissão
  statusByDate: { [date: string]: string | null };
  // os 4 horários do dia na ordem de HORARIOS_HEAD ("HH:MM" ou ""); só dias com algum horário anotado
  horariosByDate?: { [date: string]: string[] };
  workedDays: number;
}

export interface FrequenciaPdfOptions {
  monthLabel: string;
  year: number;
  dates: Date[]; // apenas os dias do mês exportado
  holidays: { [date: string]: string };
  employees: FrequenciaPdfEmployee[];
}

// Sigla, fundo e cor do texto de cada status (mesmas cores da tabela da página)
const STATUS_STYLE: { [status: string]: { code: string; label: string; bg: string; fg: string } } = {
  "Trabalhado": { code: "", label: "Trabalhado", bg: "#ffffff", fg: "#9ca3af" },
  "Falta Não Justificada": { code: "FNJ", label: "Falta Não Justificada", bg: "#fce4d6", fg: "#c00000" },
  "Atestado": { code: "AT", label: "Atestado", bg: "#e1d5e7", fg: "#7030a0" },
  "Declaração de Horas": { code: "DH", label: "Declaração de Horas", bg: "#dcd3e8", fg: "#4c2c77" },
  "Saída Antecipada": { code: "SA", label: "Saída Antecipada", bg: "#fff2cc", fg: "#7f6000" },
  "Atraso": { code: "ATR", label: "Atraso", bg: "#fff2cc", fg: "#7f6000" },
  "Folga Fixa Semanal": { code: "F", label: "Folga", bg: "#e2f0d9", fg: "#385723" },
  "Domingo de Folga": { code: "DF", label: "Domingo de Folga", bg: "#c6e0b4", fg: "#385723" },
  "Folga Compensatória": { code: "FC", label: "Folga Compensatória", bg: "#a8d08d", fg: "#385723" },
  "Férias": { code: "FÉR", label: "Férias", bg: "#fce5cd", fg: "#b45f06" },
  "Período de Teste": { code: "PT", label: "Período de Teste", bg: "#efefef", fg: "#595959" },
  "Registro Formal": { code: "RF", label: "Registro Formal", bg: "#c9daf8", fg: "#1c4587" },
  "Rescisão de Contrato": { code: "RC", label: "Rescisão de Contrato", bg: "#434343", fg: "#ffffff" },
  "Outro": { code: "OUT", label: "Outro", bg: "#ead1dc", fg: "#741b47" },
};

const BRAND = "#7c4a1e";
const BRAND_LIGHT = "#f7f1eb";
const WEEKEND_BG = "#faf6f1";
const HOLIDAY_BG = "#fee2e2";
const WEEKDAYS = ["D", "S", "T", "Q", "Q", "S", "S"];

const WEEKDAYS_SHORT = ["dom.", "seg.", "ter.", "qua.", "qui.", "sex.", "sáb."];
const HORARIOS_HEAD = ["Entrada", "Saída pro intervalo", "Retorno do intervalo", "Saída"];

const hexToRgb = (hex: string): [number, number, number] => {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};

const toDateStr = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function generateFrequenciaPdf({ monthLabel, year, dates, holidays, employees }: FrequenciaPdfOptions) {
  if (!employees.length) return;

  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 10;

  const dateStrs = dates.map(toDateStr);

  // Cabeçalho
  const drawHeader = () => {
    doc.setFillColor(...hexToRgb(BRAND));
    doc.rect(0, 0, pageWidth, 18, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    doc.text("Carmella Gelateria", margin, 8);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.text(`Controle de Frequência · ${monthLabel} de ${year}`, margin, 14);
    doc.setFontSize(8);
    doc.text(`Gerado em ${new Date().toLocaleString("pt-BR")}`, pageWidth - margin, 14, { align: "right" });
  };

  // Usados no desenho das células
  const usedStatuses = new Set<string>();

  const head = [
    [
      { content: "Funcionário", styles: { halign: "left" as const } },
      ...dates.map((d) => `${d.getDate()}\n${WEEKDAYS[d.getDay()]}`),
      "Dias trab.",
    ],
  ];

  const body = employees.map((emp) => [
    `${emp.shortId ? emp.shortId + " - " : ""}${emp.name}`,
    ...dateStrs.map((ds) => {
      const st = emp.statusByDate[ds];
      if (st === null || st === undefined) return "-";
      usedStatuses.add(st);
      return STATUS_STYLE[st]?.code ?? st.slice(0, 3).toUpperCase();
    }),
    String(emp.workedDays),
  ]);

  const nameColWidth = 46;
  const totalColWidth = 14;
  const dayColWidth = (pageWidth - margin * 2 - nameColWidth - totalColWidth) / dates.length;

  const columnStyles: { [k: number]: any } = {
    0: { cellWidth: nameColWidth, halign: "left", fontStyle: "bold", textColor: hexToRgb("#3f2a17") },
    [dates.length + 1]: { cellWidth: totalColWidth, fontStyle: "bold", fillColor: hexToRgb(BRAND_LIGHT) },
  };
  dates.forEach((_, i) => {
    columnStyles[i + 1] = { cellWidth: dayColWidth };
  });

  autoTable(doc, {
    head,
    body,
    startY: 24,
    margin: { left: margin, right: margin, top: 24 },
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 6.5,
      halign: "center",
      valign: "middle",
      cellPadding: 1,
      lineColor: hexToRgb("#e5ddd3"),
      lineWidth: 0.2,
      minCellHeight: 7,
      overflow: "linebreak",
    },
    headStyles: {
      fillColor: hexToRgb(BRAND_LIGHT),
      textColor: hexToRgb("#3f2a17"),
      fontStyle: "bold",
      fontSize: 6.5,
    },
    columnStyles,
    didParseCell: (data) => {
      const col = data.column.index;
      if (col < 1 || col > dates.length) return;
      const ds = dateStrs[col - 1];
      const d = dates[col - 1];
      const isWeekend = d.getDay() === 0 || d.getDay() === 6;

      if (data.section === "head") {
        if (holidays[ds]) {
          data.cell.styles.fillColor = hexToRgb(HOLIDAY_BG);
          data.cell.styles.textColor = hexToRgb("#b91c1c");
        } else if (d.getDay() === 0) {
          data.cell.styles.textColor = hexToRgb("#b91c1c");
        }
        return;
      }

      const emp = employees[data.row.index];
      const st = emp?.statusByDate[ds];
      if (st === null || st === undefined) {
        data.cell.styles.fillColor = hexToRgb("#f3f4f6");
        data.cell.styles.textColor = hexToRgb("#9ca3af");
        return;
      }
      const style = STATUS_STYLE[st];
      if (st === "Trabalhado") {
        data.cell.styles.fillColor = hexToRgb(holidays[ds] ? HOLIDAY_BG : isWeekend ? WEEKEND_BG : "#ffffff");
        return;
      }
      if (style) {
        data.cell.styles.fillColor = hexToRgb(style.bg);
        data.cell.styles.textColor = hexToRgb(style.fg);
        data.cell.styles.fontStyle = "bold";
      }
    },
    didDrawPage: () => {
      drawHeader();
    },
  });

  // Legenda
  let y = ((doc as any).lastAutoTable?.finalY ?? 30) + 8;
  const legendItems = Object.entries(STATUS_STYLE).filter(([key]) => key !== "Trabalhado" && usedStatuses.has(key));
  const holidayList = dateStrs.filter((ds) => holidays[ds]);

  const legendHeight = 6 + Math.ceil((legendItems.length + 1) / 4) * 6 + (holidayList.length ? 6 + holidayList.length * 4.5 : 0);
  if (y + legendHeight > pageHeight - 12) {
    doc.addPage();
    drawHeader();
    y = 26;
  }

  doc.setTextColor(...hexToRgb("#3f2a17"));
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.text("Legenda", margin, y);
  y += 5;

  const legendColWidth = (pageWidth - margin * 2) / 4;
  const allLegend: [string, { code: string; label: string; bg: string; fg: string }][] = [
    ["Trabalhado", { ...STATUS_STYLE["Trabalhado"], code: "" }],
    ...legendItems,
  ];
  allLegend.forEach(([, style], i) => {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const x = margin + col * legendColWidth;
    const yy = y + row * 6;
    doc.setFillColor(...hexToRgb(style.bg));
    doc.setDrawColor(...hexToRgb("#e5ddd3"));
    doc.rect(x, yy - 3.5, 9, 5, "FD");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.5);
    doc.setTextColor(...hexToRgb(style.fg));
    if (style.code) doc.text(style.code, x + 4.5, yy, { align: "center" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...hexToRgb("#3f2a17"));
    doc.text(style.code ? style.label : "Trabalhado (em branco)", x + 11, yy);
  });
  y += Math.ceil(allLegend.length / 4) * 6 + 2;

  if (holidayList.length) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("Feriados", margin, y);
    y += 4.5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    holidayList.forEach((ds) => {
      const [yy, mm, dd] = ds.split("-");
      doc.text(`${dd}/${mm}/${yy} · ${holidays[ds]}`, margin, y);
      y += 4.5;
    });
  }

  // Horários: uma página por funcionário que tem algum horário anotado no mês
  employees.forEach((emp) => {
    const horarios = emp.horariosByDate || {};
    if (!Object.keys(horarios).length) return;

    doc.addPage();
    drawHeader();
    doc.setTextColor(...hexToRgb("#3f2a17"));
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text(`Horários · ${emp.shortId ? emp.shortId + " - " : ""}${emp.name}`, margin, 24);

    autoTable(doc, {
      head: [["Data", "Dia", "Situação", ...HORARIOS_HEAD]],
      body: dates.map((d, i) => {
        const ds = dateStrs[i];
        const st = emp.statusByDate[ds];
        const [yy, mm, dd] = ds.split("-");
        return [
          `${dd}/${mm}/${yy}`,
          WEEKDAYS_SHORT[d.getDay()],
          st ? STATUS_STYLE[st]?.label ?? st : "-",
          ...(horarios[ds] || ["", "", "", ""]),
        ];
      }),
      startY: 27,
      margin: { left: margin, right: margin, bottom: 9 },
      theme: "grid",
      styles: {
        font: "helvetica",
        fontSize: 8,
        halign: "center",
        valign: "middle",
        cellPadding: 0.9,
        lineColor: hexToRgb("#e5ddd3"),
        lineWidth: 0.2,
        textColor: hexToRgb("#3f2a17"),
      },
      headStyles: { fillColor: hexToRgb(BRAND_LIGHT), textColor: hexToRgb("#3f2a17"), fontStyle: "bold" },
      didParseCell: (data) => {
        if (data.section !== "body") return;
        const d = dates[data.row.index];
        if (holidays[dateStrs[data.row.index]]) data.cell.styles.fillColor = hexToRgb(HOLIDAY_BG);
        else if (d.getDay() === 0 || d.getDay() === 6) data.cell.styles.fillColor = hexToRgb(WEEKEND_BG);
      },
    });
  });

  // Rodapé com numeração
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(...hexToRgb("#9ca3af"));
    doc.text(`Página ${i} de ${pages}`, pageWidth - margin, pageHeight - 5, { align: "right" });
  }

  const fileSuffix = employees.length === 1 ? `_${employees[0].name.split(" ")[0]}` : "";
  doc.save(`Frequencia_${monthLabel}_${year}${fileSuffix}.pdf`);
}
