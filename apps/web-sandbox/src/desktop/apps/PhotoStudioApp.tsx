import React, { useEffect, useRef } from 'react';
import {
  Crop,
  Droplet,
  Eye,
  EyeOff,
  Frame,
  Lasso,
  Layers,
  Move,
  RotateCcw,
  Share,
  SlidersHorizontal,
  Sparkles,
  SquareDashed,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useDesktopStore, type PhotoToolId } from '../desktopStore.js';
import { WindowFrame } from '../WindowFrame.js';
import { useTargetRef } from '../useTargetRef.js';

/**
 * Renders a crisp procedural Cherry Blossoms branch over an azure sky directly onto
 * an HTML5 Canvas, then applies live Exposure, Contrast, Vibrance, Saturation, and Warmth
 * pixel/filter math so AI slider drags update the real image smoothly at 60fps.
 */
function renderCherryBlossoms(
  canvas: HTMLCanvasElement,
  params: {
    exposure: number;
    contrast: number;
    vibrance: number;
    saturation: number;
    warmth: number;
    zoom: number;
    showGrade: boolean;
    showMask: boolean;
    showBlossoms: boolean;
    cropActive: boolean;
  },
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;

  ctx.save();
  ctx.clearRect(0, 0, W, H);

  // Apply live zoom around canvas center
  const scale = params.zoom / 100;
  ctx.translate(W / 2, H / 2);
  ctx.scale(scale, scale);
  ctx.translate(-W / 2, -H / 2);

  // Build live CSS filter string for Exposure / Contrast / Saturation / Vibrance / Warmth
  const effExp = params.showGrade ? params.exposure : 0;
  const effCon = params.showGrade ? params.contrast : 0;
  const effSat = params.showGrade ? params.saturation + params.vibrance * 0.65 : 0;
  const effWarm = params.showGrade ? params.warmth : 0;

  const brightness = Math.max(0.25, 1 + effExp / 120);
  const contrast = Math.max(0.3, 1 + effCon / 110);
  const saturate = Math.max(0, 1 + effSat / 85);
  const sepia = effWarm > 0 ? Math.min(0.45, effWarm / 220) : 0;
  const hueRotate = effWarm < 0 ? effWarm * 0.25 : effWarm * -0.04;

  ctx.filter = `brightness(${brightness.toFixed(3)}) contrast(${contrast.toFixed(3)}) saturate(${saturate.toFixed(3)}) sepia(${sepia.toFixed(3)}) hue-rotate(${hueRotate.toFixed(1)}deg)`;

  // 1. Luminous spring sky backdrop (matching OpenAI frame_001.png)
  const sky = ctx.createLinearGradient(0, 0, W * 0.85, H);
  sky.addColorStop(0, '#5089d8');
  sky.addColorStop(0.42, '#6ba4e8');
  sky.addColorStop(0.78, '#88bdf4');
  sky.addColorStop(1, '#a9d0f8');
  ctx.fillStyle = sky;
  ctx.fillRect(-100, -100, W + 200, H + 200);

  // Soft sunlit atmospheric glow
  const sunGlow = ctx.createRadialGradient(W * 0.72, H * 0.25, 20, W * 0.72, H * 0.25, W * 0.55);
  sunGlow.addColorStop(0, 'rgba(255, 252, 244, 0.28)');
  sunGlow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sunGlow;
  ctx.fillRect(0, 0, W, H);

  if (params.showBlossoms) {
    // 2. Background bokeh blossoms (out-of-focus soft pink clouds)
    const bokehSpots: Array<[number, number, number, number]> = [
      [110, 420, 95, 0.45],
      [215, 510, 115, 0.42],
      [340, 465, 85, 0.35],
      [510, 495, 105, 0.34],
      [685, 480, 90, 0.38],
      [810, 95, 78, 0.32],
      [90, 145, 70, 0.36],
    ];
    for (const [bx, by, br, alpha] of bokehSpots) {
      const grad = ctx.createRadialGradient(bx, by, 4, bx, by, br);
      grad.addColorStop(0, `rgba(255, 224, 236, ${alpha})`);
      grad.addColorStop(0.6, `rgba(246, 185, 209, ${alpha * 0.7})`);
      grad.addColorStop(1, 'rgba(246, 185, 209, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. Organic dark cherry wood branches arching from top-left to mid-right
    ctx.strokeStyle = '#3b2421';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawBranch = (pts: Array<[number, number]>, width: number, color = '#3d2522') => {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (!first || !last) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(first[0], first[1]);
      for (let i = 1; i < pts.length - 1; i++) {
        const cur = pts[i];
        const next = pts[i + 1];
        if (!cur || !next) continue;
        const xc = (cur[0] + next[0]) / 2;
        const yc = (cur[1] + next[1]) / 2;
        ctx.quadraticCurveTo(cur[0], cur[1], xc, yc);
      }
      ctx.lineTo(last[0], last[1]);
      ctx.stroke();
    };

    // Main sweeping branch
    drawBranch(
      [
        [-20, 130],
        [165, 175],
        [370, 240],
        [595, 255],
        [775, 215],
      ],
      13,
      '#3a2320',
    );
    // Upper twig
    drawBranch(
      [
        [150, 172],
        [270, 95],
        [435, 68],
      ],
      7.5,
      '#4b2e29',
    );
    // Lower hanging twig
    drawBranch(
      [
        [330, 228],
        [415, 345],
        [475, 445],
      ],
      6.5,
      '#4a2e2a',
    );
    // Right sub-branch
    drawBranch(
      [
        [555, 252],
        [670, 325],
        [785, 310],
      ],
      5.5,
      '#52332e',
    );

    // 4. Crisp 5-petal sakura blossoms helper
    const drawSakura = (cx: number, cy: number, radius: number, rot: number, tint = 0) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);

      // Soft shadow beneath petals
      ctx.shadowColor = 'rgba(72, 34, 52, 0.22)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 3;

      for (let p = 0; p < 5; p++) {
        ctx.save();
        ctx.rotate((p * Math.PI * 2) / 5);
        const pg = ctx.createRadialGradient(0, -radius * 0.25, 1, 0, -radius * 0.55, radius);
        pg.addColorStop(0, tint > 0 ? '#ffd2e4' : '#ffe3ee');
        pg.addColorStop(0.55, tint > 0 ? '#f9b4cf' : '#ffd0e2');
        pg.addColorStop(1, '#fff6fa');
        ctx.fillStyle = pg;

        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.bezierCurveTo(-radius * 0.52, -radius * 0.28, -radius * 0.5, -radius * 0.96, -radius * 0.1, -radius);
        ctx.lineTo(0, -radius * 0.84);
        ctx.lineTo(radius * 0.1, -radius);
        ctx.bezierCurveTo(radius * 0.5, -radius * 0.96, radius * 0.52, -radius * 0.28, 0, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Rosy center & golden stamens
      ctx.shadowBlur = 0;
      const centerGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, radius * 0.28);
      centerGrad.addColorStop(0, '#c84b76');
      centerGrad.addColorStop(1, 'rgba(232, 128, 165, 0)');
      ctx.fillStyle = centerGrad;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.28, 0, Math.PI * 2);
      ctx.fill();

      for (let s = 0; s < 10; s++) {
        const a = (s * Math.PI * 2) / 10 + 0.15;
        const len = radius * (0.28 + (s % 2) * 0.1);
        ctx.strokeStyle = 'rgba(225, 110, 145, 0.75)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len);
        ctx.stroke();

        ctx.fillStyle = '#f8d26a';
        ctx.beginPath();
        ctx.arc(Math.cos(a) * len, Math.sin(a) * len, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const drawBud = (x: number, y: number, r: number, angle: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.fillStyle = '#e56f98';
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.62, r, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#753939';
      ctx.beginPath();
      ctx.arc(0, r * 0.72, r * 0.42, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    // Hero blossom clusters
    const flowers: Array<[number, number, number, number, number]> = [
      [135, 162, 34, 0.2, 0],
      [190, 128, 30, 0.7, 1],
      [255, 175, 38, 0.4, 0],
      [310, 108, 33, 1.1, 1],
      [378, 86, 28, 0.3, 0],
      [345, 224, 36, 0.85, 1],
      [410, 268, 31, 0.15, 0],
      [482, 232, 35, 0.6, 0],
      [545, 198, 42, 0.25, 0],
      [602, 165, 36, 0.9, 1],
      [632, 236, 40, 0.45, 0],
      [698, 212, 34, 1.2, 1],
      [660, 305, 31, 0.5, 0],
      [442, 382, 35, 0.3, 1],
      [496, 412, 28, 0.95, 0],
      [230, 250, 29, 0.4, 1],
    ];

    for (const [fx, fy, fr, rot, tint] of flowers) {
      drawSakura(fx, fy, fr, rot, tint);
    }

    const buds: Array<[number, number, number, number]> = [
      [755, 200, 11, 0.8],
      [778, 222, 10, 1.1],
      [430, 62, 10, 0.3],
      [512, 445, 10, 2.4],
      [742, 318, 9, 1.5],
    ];
    for (const [bx, by, br, a] of buds) {
      drawBud(bx, by, br, a);
    }
  }

  // Warmth color cast overlay for unmistakable visual response
  ctx.filter = 'none';
  if (params.showGrade && Math.abs(params.warmth) > 2) {
    ctx.fillStyle =
      params.warmth > 0
        ? `rgba(255, 152, 48, ${Math.min(0.26, params.warmth / 340)})`
        : `rgba(56, 156, 255, ${Math.min(0.24, Math.abs(params.warmth) / 360)})`;
    ctx.fillRect(0, 0, W, H);
  }

  ctx.restore();

  // Optional Quick Selection marching-ants branch outline when maskHighlighted
  if (params.showMask) {
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.ellipse(595, 215, 148, 92, -0.18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#111820';
    ctx.lineDashOffset = 5;
    ctx.stroke();
    ctx.restore();
  }

  // Optional rule-of-thirds crop frame
  if (params.cropActive) {
    ctx.save();
    const padX = W * 0.1;
    const padY = H * 0.1;
    const cw = W - padX * 2;
    const ch = H - padY * 2;
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    ctx.fillRect(0, 0, W, padY);
    ctx.fillRect(0, H - padY, W, padY);
    ctx.fillRect(0, padY, padX, ch);
    ctx.fillRect(W - padX, padY, padX, ch);
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 2;
    ctx.strokeRect(padX, padY, cw, ch);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(padX + (cw * i) / 3, padY);
      ctx.lineTo(padX + (cw * i) / 3, padY + ch);
      ctx.moveTo(padX, padY + (ch * i) / 3);
      ctx.lineTo(padX + cw, padY + (ch * i) / 3);
      ctx.stroke();
    }
    ctx.restore();
  }
}

interface SliderRowProps {
  id: string;
  targetKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
  unit?: string;
  accent?: string;
  onChange: (value: number) => void;
}

function StudioSliderRow({
  id,
  targetKey,
  label,
  value,
  min,
  max,
  unit = '',
  accent = '#4aa8ff',
  onChange,
}: SliderRowProps) {
  const sliderRef = useTargetRef<HTMLInputElement>(targetKey, {
    role: 'slider',
    name: `${label} slider`,
    appName: 'Photo Studio',
    getValue: () => `${value}${unit}`,
  });

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11.5px]">
        <label htmlFor={id} className="text-white/78 font-medium">
          {label}
        </label>
        <span className="font-mono text-[11px] text-white/60 tabular-nums">
          {value > 0 && min < 0 ? `+${value}` : value}
          {unit}
        </span>
      </div>
      <input
        ref={sliderRef}
        id={id}
        type="range"
        min={min}
        max={max}
        value={value}
        aria-valuetext={`${value}${unit}`}
        onChange={(e) => onChange(Number(e.target.value))}
        className="studio-slider"
        style={
          {
            '--attr-min': String(min),
            '--attr-max': String(max),
            '--control-value': String(value),
            '--slider-fill-color': accent,
          } as React.CSSProperties
        }
      />
    </div>
  );
}

const TOOLS: Array<{ id: PhotoToolId; label: string; shortcut: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'move', label: 'Move Tool', shortcut: 'V', icon: Move },
  { id: 'marquee', label: 'Rectangular Marquee', shortcut: 'M', icon: SquareDashed },
  { id: 'lasso', label: 'Polygonal Lasso', shortcut: 'L', icon: Lasso },
  { id: 'quick-select', label: 'Quick Selection', shortcut: 'W', icon: Wand2 },
  { id: 'crop', label: 'Crop Tool', shortcut: 'C', icon: Crop },
  { id: 'frame', label: 'Frame Tool', shortcut: 'K', icon: Frame },
  { id: 'eyedropper', label: 'Eyedropper', shortcut: 'I', icon: Droplet },
  { id: 'heal', label: 'Spot Healing Brush', shortcut: 'J', icon: Sparkles },
];

export function PhotoStudioApp() {
  const photo = useDesktopStore((s) => s.photo);
  const patchPhoto = useDesktopStore((s) => s.patchPhoto);
  const togglePhotoLayer = useDesktopStore((s) => s.togglePhotoLayer);
  const resetPhoto = useDesktopStore((s) => s.resetPhoto);
  const closeApp = useDesktopStore((s) => s.closeApp);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const quickSelectBtnRef = useTargetRef<HTMLButtonElement>('photo.tool.quick-select', {
    role: 'button',
    name: 'Quick Selection (W)',
    appName: 'Photo Studio',
  });
  const zoomInBtnRef = useTargetRef<HTMLButtonElement>('photo.zoom.in', {
    role: 'button',
    name: 'Zoom In',
    appName: 'Photo Studio',
    getValue: () => `${photo.zoom}%`,
  });
  const zoomOutBtnRef = useTargetRef<HTMLButtonElement>('photo.zoom.out', {
    role: 'button',
    name: 'Zoom Out',
    appName: 'Photo Studio',
  });
  const cropBtnRef = useTargetRef<HTMLButtonElement>('photo.tool.crop', {
    role: 'button',
    name: 'Crop Tool',
    appName: 'Photo Studio',
  });
  const resetBtnRef = useTargetRef<HTMLButtonElement>('photo.reset', {
    role: 'button',
    name: 'Reset Adjustments',
    appName: 'Photo Studio',
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gradeLayer = photo.layers.find((l) => l.id === 'layer-grade');
    const maskLayer = photo.layers.find((l) => l.id === 'layer-mask');
    const imgLayer = photo.layers.find((l) => l.id === 'layer-blossoms');

    renderCherryBlossoms(canvas, {
      exposure: photo.exposure,
      contrast: photo.contrast,
      vibrance: photo.vibrance,
      saturation: photo.saturation,
      warmth: photo.warmth,
      zoom: photo.zoom,
      showGrade: gradeLayer?.visible ?? true,
      showMask: photo.maskHighlighted && (maskLayer?.visible ?? true),
      showBlossoms: imgLayer?.visible ?? true,
      cropActive: photo.cropActive,
    });
  }, [photo]);

  return (
    <WindowFrame
      title="Cherry Blossoms"
      darkChrome
      onClose={() => closeApp('photo')}
      className="w-full h-full"
      rightControls={
        <div className="flex items-center gap-2 text-[12px] text-white/80">
          <button
            ref={zoomOutBtnRef}
            type="button"
            onClick={() => patchPhoto({ zoom: Math.max(50, photo.zoom - 15) })}
            className="p-1 rounded hover:bg-white/10 cursor-pointer"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="font-medium tabular-nums min-w-[44px] text-center">{photo.zoom}% ▾</span>
          <button
            ref={zoomInBtnRef}
            type="button"
            onClick={() => patchPhoto({ zoom: Math.min(250, photo.zoom + 15) })}
            className="p-1 rounded hover:bg-white/10 cursor-pointer"
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => patchPhoto({ showAdjustments: !photo.showAdjustments })}
            className={`p-1.5 rounded cursor-pointer ${
              photo.showAdjustments ? 'bg-white/15 text-white' : 'hover:bg-white/10 text-white/70'
            }`}
            title="Toggle Adjustments & Layers"
            aria-label="Toggle Adjustments & Layers"
          >
            <Layers className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={resetPhoto}
            ref={resetBtnRef}
            className="p-1.5 rounded hover:bg-white/10 text-white/75 cursor-pointer"
            title="Reset adjustments"
            aria-label="Reset adjustments"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <span className="p-1.5 text-white/65" aria-hidden="true">
            <Share className="w-4 h-4" />
          </span>
        </div>
      }
    >
      <div className="flex-1 min-h-0 flex bg-[#232529]">
        {/* Left Vertical Toolbar (Mirrors OpenAI Photoshop Demo) */}
        <aside
          aria-label="Photo Tools"
          className="w-[50px] shrink-0 bg-[#35373b] border-r border-white/8 flex flex-col items-center py-2.5 gap-1.5"
        >
          {TOOLS.map((tool) => {
            const Icon = tool.icon;
            const active = photo.activeTool === tool.id;
            const refProp =
              tool.id === 'quick-select'
                ? quickSelectBtnRef
                : tool.id === 'crop'
                  ? cropBtnRef
                  : undefined;

            return (
              <button
                key={tool.id}
                ref={refProp}
                type="button"
                title={`${tool.label} (${tool.shortcut})`}
                aria-label={`${tool.label} (${tool.shortcut})`}
                aria-pressed={active}
                onClick={() =>
                  patchPhoto({
                    activeTool: tool.id,
                    cropActive: tool.id === 'crop' ? !photo.cropActive : false,
                    maskHighlighted: tool.id === 'quick-select' ? !photo.maskHighlighted : photo.maskHighlighted,
                  })
                }
                className={`w-[36px] h-[36px] rounded-[9px] flex items-center justify-center transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#e6e8ec] text-[#1c1e22] shadow-sm'
                    : 'text-white/80 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-[18px] h-[18px]" />
              </button>
            );
          })}
        </aside>

        {/* Center Live HTML5 Photo Canvas */}
        <div className="flex-1 min-w-0 relative flex items-center justify-center p-5 overflow-hidden bg-[#222428]">
          <div className="relative w-full h-full max-w-[820px] max-h-[540px] flex items-center justify-center rounded-[4px] overflow-hidden shadow-[0_12px_36px_rgba(0,0,0,0.45)] ring-1 ring-white/10">
            <canvas
              ref={canvasRef}
              width={840}
              height={540}
              className="w-full h-full object-cover block"
              aria-label="Cherry Blossoms photo editor canvas"
            />
            <div className="absolute bottom-2.5 left-3 flex items-center gap-2 rounded-full bg-black/50 backdrop-blur-md px-2.5 py-1 text-[11px] text-white/85 pointer-events-none">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#33c557]" />
              <span>RAW 16-bit</span>
              <span className="text-white/40">•</span>
              <span>Zoom {photo.zoom}%</span>
              {photo.maskHighlighted && (
                <>
                  <span className="text-white/40">•</span>
                  <span className="text-[#7fd4ff]">Mask: Sharp Blossoms</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Right Adjustments & Layers Inspector */}
        {photo.showAdjustments && (
          <aside
            aria-label="Adjustments and Layers"
            className="w-[244px] shrink-0 bg-[#2b2d32] border-l border-white/8 flex flex-col overflow-y-auto"
          >
            <div className="px-3.5 py-3 border-b border-white/8">
              <div className="flex items-center justify-between mb-3">
                <span className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wider text-white/70">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#4aa8ff]" />
                  Color & Light
                </span>
                <button
                  type="button"
                  onClick={resetPhoto}
                  className="text-[11px] text-[#4aa8ff] hover:underline cursor-pointer"
                >
                  Reset
                </button>
              </div>
              <div className="space-y-3">
                <StudioSliderRow
                  id="photo-exposure"
                  targetKey="photo.slider.exposure"
                  label="Exposure"
                  value={photo.exposure}
                  min={-100}
                  max={100}
                  onChange={(exposure) => patchPhoto({ exposure })}
                />
                <StudioSliderRow
                  id="photo-contrast"
                  targetKey="photo.slider.contrast"
                  label="Contrast"
                  value={photo.contrast}
                  min={-100}
                  max={100}
                  onChange={(contrast) => patchPhoto({ contrast })}
                />
                <StudioSliderRow
                  id="photo-vibrance"
                  targetKey="photo.slider.vibrance"
                  label="Vibrance"
                  value={photo.vibrance}
                  min={-100}
                  max={100}
                  accent="#38bdf8"
                  onChange={(vibrance) => patchPhoto({ vibrance })}
                />
                <StudioSliderRow
                  id="photo-saturation"
                  targetKey="photo.slider.saturation"
                  label="Saturation"
                  value={photo.saturation}
                  min={-100}
                  max={100}
                  accent="#a78bfa"
                  onChange={(saturation) => patchPhoto({ saturation })}
                />
                <StudioSliderRow
                  id="photo-warmth"
                  targetKey="photo.slider.warmth"
                  label="Warmth"
                  value={photo.warmth}
                  min={-100}
                  max={100}
                  accent="#fb923c"
                  onChange={(warmth) => patchPhoto({ warmth })}
                />
              </div>
            </div>

            {/* Layers Panel */}
            <div className="px-3.5 py-3 flex-1">
              <div className="flex items-center justify-between mb-2">
                <span className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wider text-white/70">
                  <Layers className="w-3.5 h-3.5 text-[#4aa8ff]" />
                  Layers
                </span>
                <span className="text-[10.5px] text-white/45">{photo.layers.length}</span>
              </div>
              <div className="space-y-1.5">
                {photo.layers.map((layer) => {
                  const selected = photo.selectedLayerId === layer.id;
                  return (
                    <div
                      key={layer.id}
                      onClick={() => patchPhoto({ selectedLayerId: layer.id })}
                      className={`flex items-center justify-between px-2.5 py-2 rounded-[8px] text-[12px] cursor-pointer transition-colors ${
                        selected
                          ? 'bg-[#216ee9]/28 ring-1 ring-[#4aa8ff]/50 text-white'
                          : 'bg-white/[0.04] hover:bg-white/[0.08] text-white/80'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            togglePhotoLayer(layer.id);
                          }}
                          className="text-white/70 hover:text-white cursor-pointer"
                          aria-label={`Toggle ${layer.name} visibility`}
                        >
                          {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 opacity-45" />}
                        </button>
                        <span className="truncate font-medium">{layer.name}</span>
                      </div>
                      <span className="text-[10px] uppercase text-white/40">{layer.kind}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </aside>
        )}
      </div>
    </WindowFrame>
  );
}
