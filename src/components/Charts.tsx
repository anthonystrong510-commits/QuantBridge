import React, { useMemo } from 'react';
import type { Candle } from '../types';

export function SparklineChart({
  data,
  positive,
  height = 44,
}: {
  data: number[];
  positive: boolean;
  height?: number;
}) {
  const path = useMemo(() => {
    if (!data || data.length < 2) return '';
    const min = Math.min(...data);
    const max = Math.max(...data);
    const span = max - min || 1;
    const width = 140;
    const pts = data.map((val, i) => {
      const x = (i / (data.length - 1)) * width;
      const y = height - 4 - ((val - min) / span) * (height - 8);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return `M ${pts.join(' L ')}`;
  }, [data, height]);

  const stroke = positive ? '#10b981' : '#f43f5e';

  return (
    <svg viewBox={`0 0 140 ${height}`} className="w-full overflow-visible" style={{ height }}>
      <path d={path} fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CandlestickChart({
  candles,
  symbol,
  digits = 2,
  bid,
  ask,
}: {
  candles: Candle[];
  symbol: string;
  digits?: number;
  bid?: number;
  ask?: number;
}) {
  const visible = useMemo(() => candles.slice(-56), [candles]);

  const { minPrice, maxPrice, ema9, ema21 } = useMemo(() => {
    if (visible.length === 0) {
      return { minPrice: 0, maxPrice: 1, ema9: [], ema21: [] };
    }
    const lows = visible.map((c) => c.low);
    const highs = visible.map((c) => c.high);
    const minP = Math.min(...lows);
    const maxP = Math.max(...highs);
    const pad = (maxP - minP) * 0.1 || maxP * 0.002;

    const calcEma = (period: number) => {
      const k = 2 / (period + 1);
      const out: number[] = [];
      let prev = visible[0].close;
      for (let i = 0; i < visible.length; i++) {
        prev = visible[i].close * k + prev * (1 - k);
        out.push(prev);
      }
      return out;
    };

    return {
      minPrice: minP - pad,
      maxPrice: maxP + pad,
      ema9: calcEma(9),
      ema21: calcEma(21),
    };
  }, [visible]);

  if (visible.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center text-sm text-slate-400">
        Waiting for live {symbol} market candles...
      </div>
    );
  }

  const width = 760;
  const height = 250;
  const rightPad = 76;
  const plotW = width - rightPad;
  const span = maxPrice - minPrice || 1;
  const yFor = (p: number) => height - 18 - ((p - minPrice) / span) * (height - 32);
  const step = plotW / visible.length;
  const barW = Math.max(3, step * 0.56);

  const ema9Path = ema9
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${(i * step + step / 2).toFixed(1)},${yFor(v).toFixed(1)}`)
    .join(' ');
  const ema21Path = ema21
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${(i * step + step / 2).toFixed(1)},${yFor(v).toFixed(1)}`)
    .join(' ');

  const gridLevels = [0, 0.25, 0.5, 0.75, 1].map((t) => minPrice + span * t);

  return (
    <div className="w-full">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-60 sm:h-64 select-none">
        {gridLevels.map((lvl, idx) => {
          const y = yFor(lvl);
          return (
            <g key={idx}>
              <line x1={0} y1={y} x2={plotW} y2={y} stroke="#1e293b" strokeDasharray="3 3" strokeWidth="1" />
              <text x={plotW + 8} y={y + 4} fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">
                {lvl.toFixed(digits)}
              </text>
            </g>
          );
        })}

        <path d={ema21Path} fill="none" stroke="#f59e0b" strokeWidth="1.4" opacity="0.75" />
        <path d={ema9Path} fill="none" stroke="#38bdf8" strokeWidth="1.4" opacity="0.85" />

        {visible.map((c, i) => {
          const x = i * step + step / 2;
          const up = c.close >= c.open;
          const color = up ? '#10b981' : '#f43f5e';
          const yHigh = yFor(c.high);
          const yLow = yFor(c.low);
          const yOpen = yFor(c.open);
          const yClose = yFor(c.close);
          const rectTop = Math.min(yOpen, yClose);
          const rectH = Math.max(1.5, Math.abs(yClose - yOpen));
          return (
            <g key={c.time + '-' + i}>
              <line x1={x} y1={yHigh} x2={x} y2={yLow} stroke={color} strokeWidth="1.2" />
              <rect x={x - barW / 2} y={rectTop} width={barW} height={rectH} fill={color} rx="0.8" />
            </g>
          );
        })}

        {typeof bid === 'number' && (
          <g>
            <line
              x1={0}
              y1={yFor(bid)}
              x2={plotW}
              y2={yFor(bid)}
              stroke="#10b981"
              strokeWidth="1"
              strokeDasharray="4 2"
            />
            <rect x={plotW + 4} y={yFor(bid) - 9} width={68} height={18} rx="4" fill="#065f46" />
            <text x={plotW + 9} y={yFor(bid) + 3.5} fill="#ecfdf5" fontSize="10" fontFamily="JetBrains Mono, monospace">
              {bid.toFixed(digits)}
            </text>
          </g>
        )}

        {typeof ask === 'number' && (
          <line
            x1={0}
            y1={yFor(ask)}
            x2={plotW}
            y2={yFor(ask)}
            stroke="#f43f5e"
            strokeWidth="0.8"
            strokeDasharray="2 3"
            opacity="0.7"
          />
        )}
      </svg>
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-slate-400">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-sky-400 inline-block" /> EMA 9
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-amber-400 inline-block" /> EMA 21
          </span>
        </div>
        <span className="font-mono tabular-nums text-slate-500">Live 1m OHLCV Stream</span>
      </div>
    </div>
  );
}

export function EquityCurveChart({ points }: { points: Array<{ time: string; equity: number }> }) {
  const { path, areaPath, minEq, maxEq } = useMemo(() => {
    if (!points || points.length < 2) {
      return { path: '', areaPath: '', minEq: 0, maxEq: 0 };
    }
    const vals = points.map((p) => p.equity);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const width = 720;
    const height = 210;

    const coords = points.map((p, i) => {
      const x = (i / (points.length - 1)) * (width - 70);
      const y = height - 20 - ((p.equity - min) / span) * (height - 40);
      return { x, y };
    });

    const line = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const last = coords[coords.length - 1];
    const area = `${line} L ${last.x.toFixed(1)},${height - 20} L 0,${height - 20} Z`;
    return { path: line, areaPath: area, minEq: min, maxEq: max };
  }, [points]);

  if (!points || points.length < 2) {
    return <div className="h-48 flex items-center justify-center text-sm text-slate-400">No equity curve points.</div>;
  }

  const positive = points[points.length - 1].equity >= points[0].equity;
  const stroke = positive ? '#10b981' : '#f43f5e';
  const fill = positive ? 'rgba(16, 185, 129, 0.14)' : 'rgba(244, 63, 94, 0.14)';

  return (
    <svg viewBox="0 0 720 210" className="w-full h-52">
      <line x1={0} y1={20} x2={650} y2={20} stroke="#1e293b" strokeDasharray="3 3" />
      <line x1={0} y1={105} x2={650} y2={105} stroke="#1e293b" strokeDasharray="3 3" />
      <line x1={0} y1={190} x2={650} y2={190} stroke="#1e293b" strokeDasharray="3 3" />
      <text x={658} y={24} fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">
        ${maxEq.toLocaleString(undefined, { maximumFractionDigits: 0 })}
      </text>
      <text x={658} y={193} fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">
        ${minEq.toLocaleString(undefined, { maximumFractionDigits: 0 })}
      </text>
      <path d={areaPath} fill={fill} />
      <path d={path} fill="none" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}
