"use client";

import { useState } from "react";

export function AdvancedRiskLab() {
  const [inputs, setInputs] = useState({ budget: "50", distance: "4", ounces: "100", costs: "10", step: "0.01", minimum: "0.01" });
  const fields = [{ key: "budget", label: "Risk budget · USD" }, { key: "distance", label: "Entry to stop fill · USD/oz" }, { key: "ounces", label: "Contract size · oz/lot" }, { key: "costs", label: "Additional costs · USD/lot" }, { key: "step", label: "Lot increment" }, { key: "minimum", label: "Minimum lot size" }] as const;
  const value = Object.fromEntries(Object.entries(inputs).map(([key, item]) => [key, Number(item)]));
  const valid = Object.entries(value).every(([key, item]) => Number.isFinite(item) && (key === "costs" ? item >= 0 : item > 0));
  const lossPerLot = value.distance * value.ounces + value.costs;
  const lots = valid ? Math.floor((value.budget / lossPerLot) / value.step + 1e-10) * value.step : 0;
  const fits = valid && lots >= value.minimum && lots > 0 && lots * lossPerLot <= value.budget + 1e-7;
  return <section className="advanced-lab" aria-labelledby="risk-lab-title"><p className="academy-eyebrow">Interactive workbook</p><h3 id="risk-lab-title">Make the risk fit.</h3><p>Change the hypothetical contract details and see how size changes. Verify your broker’s specifications before using a calculation.</p>
    <div className="advanced-lab-fields">{fields.map(field => <label key={field.key}>{field.label}<input type="number" inputMode="decimal" min="0" step="any" value={inputs[field.key]} onChange={event => setInputs(before => ({ ...before, [field.key]: event.target.value }))} /></label>)}</div>
    <div className="advanced-lab-result" role="status"><div><small>Rounded down size</small><strong>{fits ? `${Number(lots.toFixed(8))} lots` : "No valid size"}</strong></div><div><small>Estimated loss at assumed fill</small><strong>{fits ? `$${(lots * lossPerLot).toFixed(2)}` : "Skip this trade"}</strong></div></div>
    <p className="advanced-fine-print">This linear USD example includes additional costs once. If entry and stop fill already use executable bid/ask prices, do not add the same spread twice. Margin is separate, and adverse fills can increase the loss.</p>
  </section>;
}
