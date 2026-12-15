import React from "react";
import TemplateOrdemProducaoModal from "../components/TemplateOrdemProducaoModal.tsx";

// Estoque de cubas das lojas (Ahú e XV) e da fábrica, no mesmo formato do template
// usado em "Criar pelo template" / "Transferir pelo template", só para visualização.
function EstoqueLojas() {
  return (
    <div className="container" style={{ paddingLeft: "115px", paddingTop: "32px", paddingBottom: "32px", maxWidth: "1600px", minHeight: "100vh", boxSizing: "border-box" }}>
      <TemplateOrdemProducaoModal open inline mode="visualizacao" onClose={() => {}} />
    </div>
  );
}

export default EstoqueLojas;
