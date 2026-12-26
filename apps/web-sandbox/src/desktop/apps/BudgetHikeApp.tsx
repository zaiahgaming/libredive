import { Compass, Mountain, Table2 } from 'lucide-react';
import { useDesktopStore, type BudgetRow } from '../desktopStore.js';
import { WindowFrame } from '../WindowFrame.js';
import { useTargetRef } from '../useTargetRef.js';

// Authentic Oregon Coast Trail elevation profile points (0 -> 46.9 mi, high point 1,160 ft)
// Mirrors tr_05_elevation_bands.png
const ELEVATION_SAMPLES: Array<[number, number]> = [
  [0, 35],
  [3, 25],
  [6, 30],
  [10, 22],
  [14, 28],
  [16.5, 40],
  [19, 32],
  [20.5, 95],
  [21.6, 540],
  [22.4, 1140],
  [23.2, 1080],
  [24.1, 1010],
  [25.2, 620],
  [26.1, 75],
  [27.4, 460],
  [28.5, 290],
  [29.8, 35],
  [33, 28],
  [35.8, 120],
  [37.2, 150],
  [38.8, 45],
  [40.1, 410],
  [41.5, 590],
  [42.6, 1015],
  [43.8, 610],
  [45.1, 210],
  [46.9, 165],
];

export function BudgetHikeApp() {
  const budget = useDesktopStore((s) => s.budget);
  const updateBudgetCell = useDesktopStore((s) => s.updateBudgetCell);
  const selectBudgetCell = useDesktopStore((s) => s.selectBudgetCell);
  const closeApp = useDesktopStore((s) => s.closeApp);

  const chartBoxRef = useTargetRef<HTMLDivElement>('budget.elevation.chart', {
    role: 'region',
    name: 'Oregon Coast Trail Elevation Chart',
    appName: 'Budget & Hike Guide',
  });
  const day3CellRef = useTargetRef<HTMLInputElement>('budget.cell.day3', {
    role: 'textfield',
    name: 'Day 3 Oswald West Budget Cell',
    appName: 'Budget & Hike Guide',
    getValue: () => `$${budget.rows[2]?.budgetUsd ?? 95}`,
  });

  const totalBudget = budget.rows.reduce((sum, r) => sum + Number(r.budgetUsd || 0), 0);
  const totalMiles = budget.rows.reduce((sum, r) => sum + Number(r.miles || 0), 0);

  // Build SVG path for elevation chart (viewBox 0 0 760 170)
  const W = 760;
  const H = 160;
  const padL = 42;
  const padR = 16;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const toX = (mi: number) => padL + (mi / 46.9) * plotW;
  const toY = (ft: number) => padT + plotH - (ft / 1500) * plotH;

  const linePath = ELEVATION_SAMPLES.map(
    ([mi, ft], idx) => `${idx === 0 ? 'M' : 'L'}${toX(mi).toFixed(1)},${toY(ft).toFixed(1)}`,
  ).join(' ');
  const areaPath = `${linePath} L${toX(46.9).toFixed(1)},${toY(0).toFixed(1)} L${toX(0).toFixed(1)},${toY(0).toFixed(1)} Z`;

  return (
    <WindowFrame
      title="Oregon Coast Trail — Budget Sheet & Elevation Profile"
      subtitle="Guide Mode (Read-Only Lock) Demo"
      onClose={() => closeApp('budget')}
      className="w-full h-full"
      rightControls={
        <div className="flex items-center gap-3 text-[12px] text-black/60">
          <span className="inline-flex items-center gap-1 font-medium text-[#0f5132]">
            <Mountain className="w-3.5 h-3.5" />
            {totalMiles.toFixed(1)} mi • High point 1,160 ft
          </span>
          <span className="rounded-full bg-black/6 px-2.5 py-0.5 font-mono font-semibold text-[#111820]">
            Total ${totalBudget}
          </span>
        </div>
      }
    >
      <div className="flex-1 min-h-0 flex flex-col bg-[#f5f6f4] text-[#122620] p-4 gap-3.5 overflow-y-auto">
        {/* Top: Elevation Profile Card (Mirrors tr_05_elevation_bands.png) */}
        <div
          ref={chartBoxRef}
          className="rounded-[12px] bg-[#eef0ec] border border-black/10 px-3.5 pt-3.5 pb-7 shadow-xs"
        >
          <div className="flex items-center justify-between mb-1.5">
            <div className="flex items-baseline gap-2.5">
              <h3 className="text-[14px] font-bold text-[#0e3f35]">Elevation</h3>
              <span className="text-[12px] text-black/60">
                46.9 mi shown · high point 1160 ft
              </span>
            </div>
            <span className="text-[11.5px] font-medium text-black/55">
              Relief ×{budget.reliefMultiplier}
            </span>
          </div>

          <div className="relative w-full">
            <svg
              viewBox={`0 0 ${W} ${H}`}
              className="w-full h-[154px] block overflow-visible"
              aria-label="Oregon Coast Trail elevation chart"
            >
              {/* Horizontal Grid Lines */}
              <line x1={padL} y1={toY(1500)} x2={W - padR} y2={toY(1500)} stroke="rgba(18,38,32,0.12)" />
              <line x1={padL} y1={toY(750)} x2={W - padR} y2={toY(750)} stroke="rgba(18,38,32,0.08)" strokeDasharray="3 3" />
              <line x1={padL} y1={toY(0)} x2={W - padR} y2={toY(0)} stroke="rgba(18,38,32,0.18)" />

              {/* Y Axis Labels */}
              <text x={padL - 6} y={toY(1500) + 4} textAnchor="end" fontSize="10" fill="rgba(18,38,32,0.55)">
                1,500 ft
              </text>
              <text x={padL - 6} y={toY(0) + 3} textAnchor="end" fontSize="10" fill="rgba(18,38,32,0.55)">
                0 ft
              </text>

              {/* Filled Terrain Curve */}
              <path d={areaPath} fill="rgba(56, 152, 198, 0.28)" />
              <path d={linePath} fill="none" stroke="#0c78a8" strokeWidth="2.1" strokeLinejoin="round" />

              {/* X Axis Mile Markers */}
              {[0, 10, 20, 30, 40, 46.9].map((mi) => (
                <text
                  key={mi}
                  x={toX(mi)}
                  y={H - 6}
                  textAnchor={mi === 46.9 ? 'end' : 'middle'}
                  fontSize="10"
                  fill="rgba(18,38,32,0.55)"
                >
                  {mi} mi
                </text>
              ))}
            </svg>
          </div>
        </div>

        {/* Bottom: Interactive Trip Budget & Itinerary Spreadsheet */}
        <div className="flex-1 min-h-0 rounded-[12px] bg-white border border-black/10 overflow-hidden flex flex-col shadow-xs">
          <div className="flex items-center justify-between px-3.5 py-2 bg-[#f8fafc] border-b border-black/8">
            <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0e3f35]">
              <Table2 className="w-3.5 h-3.5 text-[#216ee9]" />
              5-Day Hike Itinerary &amp; Budget Sheet
            </span>
            <span className="flex items-center gap-1 text-[11px] text-black/50">
              <Compass className="w-3.5 h-3.5" />
              Columbia River to Garibaldi
            </span>
          </div>

          <div className="overflow-auto flex-1">
            <table className="w-full border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="bg-[#f1f5f9] text-[#475569] text-[11px] uppercase tracking-wider border-b border-black/8">
                  <th className="py-2 px-3 font-semibold">Day</th>
                  <th className="py-2 px-3 font-semibold">Trail Segment</th>
                  <th className="py-2 px-3 font-semibold text-right">Miles</th>
                  <th className="py-2 px-3 font-semibold">Est. Time</th>
                  <th className="py-2 px-3 font-semibold text-right">Budget ($)</th>
                  <th className="py-2 px-3 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/6">
                {budget.rows.map((row: BudgetRow, idx: number) => {
                  const isDay3 = idx === 2;
                  const isSelected = budget.selectedCell?.rowId === row.id;
                  return (
                    <tr
                      key={row.id}
                      onClick={() => selectBudgetCell(row.id, 'budgetUsd')}
                      className={`transition-colors ${
                        isSelected ? 'bg-[#eff6ff]' : 'hover:bg-black/[0.02]'
                      }`}
                    >
                      <td className="py-2 px-3 font-semibold text-[#0e3f35]">{row.day}</td>
                      <td className="py-2 px-3 font-medium text-[#1e293b]">{row.segment}</td>
                      <td className="py-2 px-3 text-right font-mono text-black/70">{row.miles.toFixed(1)}</td>
                      <td className="py-2 px-3 font-mono text-black/65">{row.hours}</td>
                      <td className="py-2 px-3 text-right">
                        <input
                          ref={isDay3 ? day3CellRef : undefined}
                          type="number"
                          aria-label={`${row.day} budget USD`}
                          value={row.budgetUsd}
                          onChange={(e) =>
                            updateBudgetCell(row.id, 'budgetUsd', Math.max(0, Number(e.target.value)))
                          }
                          className="w-[74px] text-right font-mono font-semibold bg-transparent rounded px-1.5 py-0.5 border border-transparent focus:border-[#216ee9] focus:bg-white focus:outline-none"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            row.status === 'Booked'
                              ? 'bg-emerald-100 text-emerald-800'
                              : row.status === 'Review'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {row.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </WindowFrame>
  );
}
