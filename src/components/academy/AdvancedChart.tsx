"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { AdvancedCandle } from "@/lib/training/advanced-types";

export function AdvancedChart({ candles, levels, title, decisionCount }: {
  candles: AdvancedCandle[]; levels: { label: string; price: number }[]; title: string; decisionCount?: number;
}) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState(840);
  const [hovered, setHovered] = useState<number | null>(null);
  useEffect(() => {
    if (!container.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width;
      if (width > 0) setChartWidth(Math.max(320, Math.round(width)));
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  if (!candles.length) return null;
  const plotRight = chartWidth - 73, plotWidth = plotRight - 24;
  const values = [...candles.flatMap(candle => [candle.high, candle.low]), ...levels.map(level => level.price)];
  const low = Math.min(...values), high = Math.max(...values), span = Math.max(high - low, 1);
  const bottom = low - span * .13, top = high + span * .16;
  const y = (price: number) => 330 - (price - bottom) / (top - bottom) * 290;
  const x = (index: number) => 24 + (index + .5) * plotWidth / Math.max(candles.length, 12);
  const width = Math.min(25, plotWidth / Math.max(candles.length, 12) * .56);
  const selected = candles[hovered ?? candles.length - 1] ?? candles[candles.length - 1];
  const labelLimit = Math.max(18, Math.floor((plotWidth - 25) / 6.4));
  return <div className="advanced-chart" ref={container}>
    <div className="advanced-chart-top"><span>XAUUSD · Hypothetical study</span><span>O {selected.open.toFixed(2)} <b>H {selected.high.toFixed(2)}</b> L {selected.low.toFixed(2)} <b>C {selected.close.toFixed(2)}</b></span></div>
    <svg viewBox={`0 0 ${chartWidth} 370`} role="img" tabIndex={0} aria-labelledby={`${id}-title ${id}-description`} onBlur={() => setHovered(null)} onKeyDown={event => { if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return; event.preventDefault(); setHovered(before => Math.max(0, Math.min(candles.length - 1, (before ?? candles.length - 1) + (event.key === "ArrowLeft" ? -1 : 1)))); }}>
      <title id={`${id}-title`}>{title}</title><desc id={`${id}-description`}>{`${candles.length} example gold candles. Only the candles currently revealed are shown. Horizontal levels: ${levels.map(level => `${level.label} at ${level.price}`).join(", ")}. Use left and right arrow keys, or tap a candle, to inspect its prices.`}</desc>
      {[0, 1, 2, 3, 4].map(index => { const price = bottom + (top - bottom) * index / 4; return <g key={index}><line x1="20" y1={y(price)} x2={plotRight} y2={y(price)} stroke="#263749" strokeWidth="1" /><text x={plotRight + 10} y={y(price) + 5} fill="#91a5bb" fontSize="12">{price.toFixed(2)}</text></g>; })}
      {levels.map((level, index) => { const label = level.label.length > labelLimit ? `${level.label.slice(0, labelLimit - 1)}…` : level.label; return <g key={`${level.label}-${index}`}><line x1="20" y1={y(level.price)} x2={plotRight} y2={y(level.price)} stroke="#8ab9e6" strokeOpacity=".6" strokeDasharray="5 6" /><rect x="24" y={y(level.price) - 25} width={Math.min(plotWidth, label.length * 6.4 + 17)} height="22" rx="4" fill="#172e44" /><text x="32" y={y(level.price) - 10} fill="#c5e3ff" fontSize="11">{label}</text></g>; })}
      {decisionCount && candles.length > decisionCount ? <g><line x1={x(decisionCount) - plotWidth / Math.max(candles.length, 12) / 2} x2={x(decisionCount) - plotWidth / Math.max(candles.length, 12) / 2} y1="32" y2="338" stroke="#d9bd78" strokeDasharray="3 5" /><text x={plotRight} y="27" fill="#d9bd78" fontSize="11" textAnchor="end">After your decision</text></g> : null}
      {candles.map((candle, index) => { const color = candle.close >= candle.open ? "#7dd8bd" : "#d78da4"; return <g key={index} onMouseEnter={() => setHovered(index)} onMouseLeave={() => setHovered(null)} onClick={() => setHovered(index)}><rect x={x(index) - width} y="40" width={width * 2} height="290" fill="transparent" /><line x1={x(index)} x2={x(index)} y1={y(candle.high)} y2={y(candle.low)} stroke={color} strokeWidth="1.6" /><rect x={x(index) - width / 2} y={y(Math.max(candle.open, candle.close))} width={width} height={Math.max(2, Math.abs(y(candle.open) - y(candle.close)))} rx="1.5" fill={color} opacity={hovered === null || hovered === index ? 1 : .65} /></g>; })}
      <text x="24" y="360" fill="#91a5bb" fontSize="11">Earlier</text><text x={plotRight} y="360" fill="#91a5bb" fontSize="11" textAnchor="end">Latest visible candle</text>
    </svg>
    <div className="advanced-chart-levels">{levels.map(level => <span key={level.label}>{level.label} <strong>{level.price.toFixed(2)}</strong></span>)}</div>
  </div>;
}
