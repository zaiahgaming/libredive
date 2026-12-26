/**
 * Pixel-exact OpenAI Skydive UI Design Tokens, Official SVG Geometry,
 * 96-Point Liquid-Glass Morph Paths, Gradients & Motion Curves.
 *
 * Extracted directly from verified 1080p/4K official frames and inline SVG/CSS
 * definitions in research/video/UI_FRAME_SPEC.md and research/video/raw/.
 */

// ============================================================================
// 1. Official Brand Geometry & Exact SVG Paths
// ============================================================================

export const SKYDIVE_SVG = {
  /**
   * 6-Lobed Cloud + Rounded Pointer Cutout (fill-rule="evenodd").
   * Official viewBox="107 108 809 809". Used for sidebar launcher & menu bar.
   */
  cloudCursorMonochrome: {
    viewBox: '107 108 809 809',
    path: 'M 603.735230 168.269149 C 672.363228 149.957148 748.612213 167.718147 802.444214 221.551147 C 856.279213 275.387146 874.038258 351.640144 855.726258 420.262146 L 855.726227 420.270050 C 905.904228 470.543049 928.643240 545.455070 908.939240 618.997070 C 889.237240 692.535072 832.083229 746.043070 763.494232 764.497070 L 763.494385 764.497162 C 745.042385 833.084160 691.538338 890.238155 617.996338 909.940155 C 544.460335 929.644155 469.542359 906.897155 419.266358 856.729156 L 419.266205 856.729126 C 350.638207 875.041126 274.389210 857.280098 220.555210 803.449096 C 166.722210 749.613098 148.959221 673.358146 167.272221 604.736145 L 167.272175 604.736114 C 117.097176 554.459114 94.357271 479.549080 114.060171 406.007080 C 133.763170 332.469078 190.920181 278.961080 259.506180 260.507080 L 259.506180 260.507110 C 277.959179 191.922111 331.461174 134.765120 405.005173 115.062121 C 478.547173 95.354721 553.457169 118.099125 603.735169 168.269123 L 603.735230 168.269149 Z M376.9266 449.1719A61.7136 61.7136 0 0 1 456.2294 372.9819L628.8486 432.9067A61.7136 61.7136 0 0 1 628.9554 549.4705L581.6157 566.0018Q568.2635 570.6644 564.6983 584.3506L552.0582 632.8744A61.7136 61.7136 0 0 1 433.2738 635.2071Z',
  },

  /**
   * Pure 6-Lobed Cloud Silhouette (no center cutout) for frosted orb,
   * glowing cloud body, and internal fluid pool clipPath.
   */
  cloudOutline: {
    viewBox: '107 108 809 809',
    path: 'M 603.735230 168.269149 C 672.363228 149.957148 748.612213 167.718147 802.444214 221.551147 C 856.279213 275.387146 874.038258 351.640144 855.726258 420.262146 L 855.726227 420.270050 C 905.904228 470.543049 928.643240 545.455070 908.939240 618.997070 C 889.237240 692.535072 832.083229 746.043070 763.494232 764.497070 L 763.494385 764.497162 C 745.042385 833.084160 691.538338 890.238155 617.996338 909.940155 C 544.460335 929.644155 469.542359 906.897155 419.266358 856.729156 L 419.266205 856.729126 C 350.638207 875.041126 274.389210 857.280098 220.555210 803.449096 C 166.722210 749.613098 148.959221 673.358146 167.272221 604.736145 L 167.272175 604.736114 C 117.097176 554.459114 94.357271 479.549080 114.060171 406.007080 C 133.763170 332.469078 190.920181 278.961080 259.506180 260.507080 L 259.506180 260.507110 C 277.959179 191.922111 331.461174 134.765120 405.005173 115.062121 C 478.547173 95.354721 553.457169 118.099125 603.735169 168.269123 L 603.735230 168.269149 Z',
  },

  /**
   * Standalone Rounded Triangular Pointer Path (18x18 normalized viewBox).
   * Used inside the glowing Cloud Orb AND as the custom AI Agent Cursor.
   */
  roundedPointer: {
    viewBox: '0 0 18 18',
    path: 'M0.548058 4.632088A3.588 3.588 0 0 1 5.158688 0.202435L15.194688 3.686435A3.588 3.588 0 0 1 15.200898 10.463403L12.448589 11.424522Q11.672297 11.695607 11.465020 12.491316L10.730130 15.312466A3.588 3.588 0 0 1 3.824058 15.448088Z',
  },

  /**
   * Secondary classic crisp arrow pointer from layer_04_compact-bar.html.
   */
  classicPointer: {
    viewBox: '-2 -2 30 40',
    path: 'M0 0 .4 31.5 8.6 23.6 14.3 36 20 33.35 14.23 21.2 25.5 20.7Z',
  },

  /**
   * Exact Microphone glyph geometry centered at (0, 0).
   */
  microphone: {
    viewBox: '-13 -16 26 32',
    capsule: { x: -5.6, y: -13.7, width: 11.2, height: 17.5, rx: 5.6 },
    cradlePath: 'M-10 .25a10 9.2 0 0 0 20 0M0 9.5v4.6',
    strokeWidthAt72px: 2.65,
    strokeWidthAt48px: 1.75,
  },

  /**
   * Exact 4-bar voice waveform geometry (at 72px pill reference scale).
   */
  waveform: {
    barCount: 4,
    barWidthAt72px: 3.2,
    barHeightAt72px: 6,
    barRadiusAt72px: 1.6,
    spacingAt72px: 8,
    minScaleY: 1.0,
    maxScaleY: 2.25,
    staggerDelaySec: [0, -0.21, -0.39, -0.54] as const,
  },
} as const;

// ============================================================================
// 2. Exact 96-Point 4-Stage Liquid-Glass Morph Paths (600x252 Coordinate Space)
// ============================================================================

/**
 * All four shapes contain exactly 96 vertices so Chromium/SVG CSS `d: path(...)`
 * morphs smoothly at 60fps from Expanded Pill -> Narrow -> Bud -> 6-Lobed Flower Orb.
 */
export const SKYDIVE_MORPH_SHAPES = {
  viewBox: '0 0 600 252',
  long: "M343.59,48.00 354.34,48.00 365.06,48.00 375.77,48.00 386.51,48.00 397.33,48.00 408.26,48.00 419.39,48.00 430.77,48.00 442.16,48.00 453.28,48.00 464.22,48.00 475.03,48.00 485.78,48.00 496.49,48.00 507.20,48.07 517.68,50.31 527.03,55.53 534.42,63.25 539.21,72.78 540.99,83.33 539.58,94.01 535.00,103.90 527.53,112.08 517.68,117.69 506.57,119.97 495.45,120.00 484.51,120.00 473.70,120.00 462.95,120.00 452.24,120.00 441.53,120.00 430.77,120.00 420.02,120.00 409.31,120.00 398.59,120.00 387.85,120.00 377.04,120.00 366.10,120.00 354.98,120.00 343.59,120.00 332.20,120.00 321.08,120.00 310.15,120.00 299.33,120.00 288.59,120.00 277.88,120.00 267.16,120.00 256.41,120.00 245.66,120.00 234.94,120.00 224.23,120.00 213.49,120.00 202.67,120.00 191.74,120.00 180.61,120.00 169.23,120.00 157.84,120.00 146.72,120.00 135.78,120.00 124.97,120.00 114.22,120.00 103.51,120.00 92.80,119.93 82.32,117.69 72.97,112.47 65.59,104.76 60.79,95.22 59.01,84.67 60.42,73.99 65.00,64.10 72.47,55.92 82.32,50.31 93.43,48.03 104.55,48.00 115.49,48.00 126.30,48.00 137.04,48.00 147.76,48.00 158.47,48.00 169.23,48.00 179.98,48.00 190.69,48.00 201.40,48.00 212.15,48.00 222.96,48.00 233.90,48.00 245.02,48.00 256.41,48.00 267.80,48.00 278.92,48.00 289.85,48.00 300.67,48.00 311.41,48.00 322.12,48.00 332.84,48.00Z",
  narrow: "M326.26,48.00 332.74,48.00 339.19,48.00 345.64,48.00 352.11,48.00 358.63,48.00 365.21,48.00 371.91,48.00 378.77,48.00 385.63,48.00 392.33,48.00 398.92,48.00 405.42,48.27 411.74,49.64 417.69,52.10 423.11,55.59 427.84,60.01 431.70,65.20 434.56,70.98 436.35,77.17 437.00,83.60 436.48,90.08 434.78,96.44 431.90,102.47 427.84,107.99 422.81,112.64 417.13,116.18 411.01,118.58 404.62,119.82 398.16,120.00 391.71,120.00 385.25,120.00 378.77,120.00 372.30,120.00 365.84,120.00 359.39,120.00 352.92,120.00 346.41,120.00 339.82,120.00 333.12,120.00 326.26,120.00 319.40,120.00 312.70,120.00 306.11,120.00 299.60,120.00 293.13,120.00 286.67,120.00 280.22,120.00 273.74,120.00 267.26,120.00 260.81,120.00 254.36,120.00 247.89,120.00 241.37,120.00 234.79,120.00 228.09,120.00 221.23,120.00 214.37,120.00 207.67,120.00 201.08,120.00 194.58,119.73 188.26,118.36 182.31,115.90 176.89,112.41 172.16,107.99 168.30,102.80 165.44,97.02 163.65,90.83 163.00,84.40 163.52,77.92 165.22,71.56 168.10,65.53 172.16,60.01 177.19,55.36 182.86,51.82 188.99,49.42 195.38,48.18 201.84,48.00 208.29,48.00 214.75,48.00 221.23,48.00 227.70,48.00 234.16,48.00 240.61,48.00 247.08,48.00 253.59,48.00 260.18,48.00 266.88,48.00 273.74,48.00 280.60,48.00 287.30,48.00 293.89,48.00 300.40,48.00 306.87,48.00 313.33,48.00 319.78,48.00Z",
  bud: "M315.03,47.51 318.73,47.73 322.39,48.23 326.00,49.01 329.55,50.06 333.03,51.39 336.44,53.00 339.77,54.91 343.01,57.13 346.05,59.60 348.83,62.25 351.35,65.06 353.61,68.01 355.63,71.12 357.40,74.36 358.92,77.72 360.19,81.21 361.18,84.78 361.90,88.40 362.34,92.07 362.50,95.77 362.37,99.50 361.96,103.24 361.23,107.01 360.19,110.79 358.84,114.48 357.24,117.96 355.41,121.26 353.34,124.36 351.07,127.28 348.58,130.01 345.89,132.54 343.01,134.87 339.95,136.97 336.76,138.83 333.43,140.44 329.99,141.79 326.42,142.88 322.74,143.71 318.95,144.25 315.03,144.49 311.10,144.50 307.27,144.50 303.50,144.50 299.77,144.50 296.07,144.50 292.37,144.50 288.68,144.50 284.97,144.49 281.27,144.27 277.61,143.77 274.00,142.99 270.45,141.94 266.97,140.61 263.56,139.00 260.23,137.09 256.99,134.87 253.95,132.40 251.17,129.75 248.65,126.94 246.39,123.99 244.37,120.88 242.60,117.64 241.08,114.28 239.81,110.79 238.82,107.22 238.10,103.60 237.66,99.93 237.50,96.23 237.63,92.51 238.04,88.76 238.77,84.99 239.81,81.21 241.16,77.52 242.76,74.04 244.59,70.75 246.66,67.64 248.93,64.72 251.42,61.99 254.11,59.46 256.99,57.13 260.05,55.03 263.24,53.17 266.57,51.56 270.01,50.21 273.58,49.12 277.26,48.29 281.05,47.75 284.97,47.51 288.90,47.50 292.73,47.50 296.50,47.50 300.23,47.50 303.93,47.50 307.63,47.50 311.32,47.50Z",
  flower: "M312.46,51.51 315.97,50.81 319.54,50.57 323.10,50.78 326.62,51.46 330.05,52.58 333.34,54.17 336.43,56.21 339.29,58.71 341.79,61.57 343.83,64.66 345.42,67.95 346.54,71.38 347.21,74.90 347.43,78.46 347.19,82.03 346.49,85.54 348.85,88.24 350.84,91.21 352.44,94.40 353.62,97.78 354.36,101.32 354.63,104.95 354.41,108.66 353.67,112.38 352.45,115.98 350.79,119.29 348.73,122.31 346.33,125.00 343.62,127.34 340.63,129.31 337.43,130.88 334.03,132.03 332.88,135.43 331.31,138.63 329.34,141.62 327.00,144.33 324.31,146.73 321.29,148.79 317.98,150.45 314.38,151.67 310.66,152.41 306.95,152.63 303.32,152.36 299.79,151.62 296.40,150.44 293.21,148.84 290.24,146.85 287.54,144.49 284.03,145.19 280.46,145.43 276.90,145.22 273.38,144.54 269.95,143.42 266.66,141.83 263.57,139.79 260.71,137.29 258.21,134.43 256.17,131.34 254.58,128.05 253.46,124.62 252.79,121.10 252.57,117.54 252.81,113.97 253.51,110.46 251.15,107.76 249.16,104.80 247.56,101.60 246.38,98.22 245.64,94.68 245.37,91.05 245.59,87.34 246.33,83.62 247.55,80.02 249.21,76.71 251.27,73.69 253.67,71.00 256.38,68.66 259.37,66.69 262.57,65.12 265.97,63.97 267.12,60.57 268.69,57.37 270.66,54.38 273.00,51.67 275.69,49.27 278.71,47.22 282.02,45.55 285.62,44.33 289.34,43.59 293.05,43.37 296.68,43.64 300.22,44.38 303.60,45.56 306.79,47.16 309.76,49.15Z",
} as const;

// ============================================================================
// 3. Liquid Glass Material Tokens, Cloud Orb Palette & UI Surfaces
// ============================================================================

export const SKYDIVE_COLORS = {
  liquidGlass: {
    lightIdle: {
      backdropFilter: 'blur(24px) saturate(180%)',
      background:
        'linear-gradient(180deg, rgba(255, 255, 255, 0.48) 0%, rgba(240, 245, 248, 0.56) 100%)',
      svgFallbackStops: ['#A2B4BA', '#A4B6BB', '#ADB5B7', '#B7B8B9'] as const,
      rimStops: ['#EBFEFF', '#B6BDC0', '#8C9194', '#DEDEDD'] as const,
      borderColor: 'rgba(235, 254, 255, 0.85)',
      innerGlow: 'inset 0 0 6px rgba(246, 251, 251, 0.58)',
      shadow: '0 1px 2px rgba(73, 82, 90, 0.08), 0 10px 28px rgba(49, 51, 57, 0.14)',
      text: '#111820',
      placeholder: 'rgba(15, 35, 50, 0.68)',
      caret: '#007AFF',
      /** Verified from ps_01_idle_bar.png: dark mic icon stroke over light frosted glass. */
      micStroke: '#111820',
    },
    lightVoice: {
      backdropFilter: 'blur(28px) saturate(190%)',
      background:
        'radial-gradient(59% 59% at 68% 94%, rgba(172, 167, 223, 0.43) 0%, rgba(157, 166, 219, 0) 100%), linear-gradient(180deg, rgba(164, 194, 213, 0.72) 0%, rgba(151, 185, 205, 0.76) 33%, rgba(150, 175, 203, 0.78) 78%, rgba(167, 180, 207, 0.8) 100%)',
      svgFallbackStops: ['#A4C2D5', '#97B9CD', '#96AFCB', '#A7B4CF'] as const,
      rimStops: ['#CAE0F7', '#99B6D5', '#788994', '#D4DEEE'] as const,
      borderColor: 'rgba(202, 224, 247, 0.92)',
      innerGlow: 'inset 0 0 8px rgba(220, 231, 255, 0.52)',
      shadow: '0 1px 2px rgba(73, 82, 90, 0.08), 0 10px 28px rgba(49, 51, 57, 0.18)',
      text: '#FFFFFF',
      placeholder: 'rgba(255, 255, 255, 0.84)',
      caret: '#5AC8FA',
      micStroke: '#FFFFFF',
    },
    darkIdle: {
      backdropFilter: 'blur(24px) saturate(160%)',
      background:
        'linear-gradient(180deg, rgba(42, 46, 52, 0.78) 0%, rgba(34, 36, 41, 0.86) 100%)',
      svgFallbackStops: ['#344650', '#384950', '#3C4249', '#46484F'] as const,
      rimStops: [
        'rgba(255,255,255,0.22)',
        'rgba(255,255,255,0.08)',
        'rgba(255,255,255,0.16)',
      ] as const,
      borderColor: 'rgba(255, 255, 255, 0.2)',
      innerGlow: 'inset 0 1px 4px rgba(255, 255, 255, 0.12)',
      shadow: '0 2px 6px rgba(0, 0, 0, 0.35), 0 12px 32px rgba(0, 0, 0, 0.45)',
      text: '#F4F4F4',
      placeholder: 'rgba(244, 244, 244, 0.58)',
      caret: '#3B9EFF',
      micStroke: '#F4F4F4',
    },
    darkVoice: {
      backdropFilter: 'blur(28px) saturate(180%)',
      background:
        'radial-gradient(59% 59% at 68% 94%, rgba(172, 167, 223, 0.28) 0%, rgba(157, 166, 219, 0) 100%), linear-gradient(180deg, rgba(54, 86, 117, 0.82) 0%, rgba(48, 79, 113, 0.85) 33%, rgba(53, 77, 113, 0.84) 78%, rgba(72, 78, 122, 0.84) 100%)',
      svgFallbackStops: ['#365675', '#304F71', '#354D71', '#484E7A'] as const,
      rimStops: ['#4AA8FF', 'rgba(135,190,255,0.85)', 'rgba(135,190,255,0.45)'] as const,
      /** Verified from pr_01_dark_bar_reply.png: vivid luminous sky-blue outer rim over dark glass. */
      borderColor: '#4AA8FF',
      innerGlow: 'inset 0 0 8px rgba(130, 200, 255, 0.35)',
      shadow: '0 2px 8px rgba(0, 0, 0, 0.4), 0 12px 32px rgba(20, 50, 90, 0.45)',
      text: '#FFFFFF',
      placeholder: 'rgba(255, 255, 255, 0.82)',
      caret: '#5AC8FA',
      micStroke: '#FFFFFF',
    },
  },

  cloudOrb: {
    squircleBackdrop: ['#EFF4FB', '#E4ECF8'] as const,
    outerFringe: ['#8EC5FC', '#69DEFC'] as const,
    glowBody: {
      topCyan: '#58D9FB',
      midSky: '#26B4F7',
      coreBlue: '#0088F0',
      deepCobalt: '#265CFF',
      midnightCore: '#001069',
    },
    pointerDark: ['#004872', '#002F6D'] as const,
    pointerFrosted: ['#3D4F60', '#333D50'] as const,
    frostBaseStops: ['#ACC4DB', '#A9C5DF', '#BDD3E5', '#E5ECF1'] as const,
    frostShadow: '#94ACCB',
    frostShine: '#DCF2FB',
    coolPool: '#C9F3FF',
    deepPool: '#527CCA',
    dropShadow: '0 2px 8px rgba(28, 52, 74, 0.22)',
  },

  compactPill: {
    lightBg: 'rgba(235, 237, 240, 0.82)',
    lightRimStops: ['#DFDFE0', '#989899', '#D2D2D2'] as const,
    lightText: '#1D1D1F',
    lightStopCircle: '#18181B',
    lightStopSquare: '#FFFFFF',
    darkBg: 'rgba(40, 42, 48, 0.84)',
    darkRim: 'rgba(255, 255, 255, 0.2)',
    darkText: '#FAFAFA',
    darkStopCircle: '#FFFFFF',
    darkStopSquare: '#4E5055',
  },

  stopButton: {
    lightGlassCircle: '#000000',
    lightGlassSquare: '#FFFFFF',
    voiceGlassCircle: '#FFFFFF',
    voiceGlassSquareLight: '#99B6CD',
    voiceGlassSquareDark: '#445D80',
  },

  cursorAndRipple: {
    pointerFill: '#141518',
    pointerStroke: '#FFFFFF',
    pointerShadow: '0 2px 4px rgba(24, 33, 54, 0.35)',
    rippleLight: '#216EE9',
    rippleDark: '#83C7FF',
    rippleRightClick: '#A78BFA',
    typeFocusBracket: '#34D399',
  },

  callout: {
    lightBg: 'rgba(244, 245, 249, 0.94)',
    lightText: '#0A0A0C',
    lightShadow: '0 8px 28px rgba(0, 0, 0, 0.14)',
    darkBg: 'rgba(30, 32, 36, 0.88)',
    darkText: '#FFFFFF',
    darkBorder: 'rgba(255, 255, 255, 0.12)',
    customGreenBg: '#33C557',
    customGreenText: '#0A0A0C',
    arrowDefaultLight: '#FFFFFF',
    arrowShadow: '0 2px 6px rgba(0, 0, 0, 0.25)',
  },

  perimeterAura: {
    listening: '#38BDF8',
    actingStart: '#6366F1',
    actingEnd: '#22D3EE',
    pausedOrConfirm: '#F59E0B',
    guiding: '#10B981',
  },

  settingsPanel: {
    light: {
      bg: '#FFFFFF',
      rule: '#EEEEEE',
      text: '#111111',
      muted: '#666666',
      field: '#DEDEDE',
      action: '#F4F4F4',
      danger: '#B42330',
    },
    dark: {
      bg: '#000000',
      sheetBg: '#141416',
      rule: '#1D1D1D',
      text: '#EEEEEE',
      muted: '#A1A1A1',
      field: '#272727',
      action: '#111111',
      danger: '#EF9DA3',
    },
  },
} as const;

// ============================================================================
// 4. Exact Dimensions, Proportions & Motion Timing Tokens
// ============================================================================

export const SKYDIVE_DIMENSIONS = {
  expandedBar: {
    defaultWidthPx: 320,
    maxWidthPx: 600,
    heightPx: 48,
    radiusPx: 24,
    leftPaddingPx: 20,
    rightMarginPx: 8,
    controlButtonSizePx: 32,
    stopSquareSizePx: 12,
    stopSquareRadiusPx: 2.6,
    topOffsetMacPx: 12,
    topOffsetWinLinuxPx: 16,
  },
  hangingSubPill: {
    heightPx: 26,
    radiusPx: 13,
    marginTopPx: 4,
    paddingX: 12,
    fontSizePx: 12,
  },
  compactOrb: {
    diameterPx: 48,
    overlapPillPx: 7,
    pillHeightPx: 32,
    pillMinWidthPx: 112,
    pillMaxWidthPx: 220,
    miniStopDiameterPx: 20,
    miniStopSquarePx: 7.5,
  },
  calloutCard: {
    pillRadiusPx: 20,
    multiLineRadiusPx: 16,
    seedDotSizePx: 16,
    inlineCursorDotPx: 14,
    trailingDotSizePx: 16,
    trailingDotGapPx: 12,
    fontSizePx: 18,
    lineHeight: 1.35,
  },
  cursor: {
    sizePx: 22,
    strokeWidthPx: 2,
    rippleStrokeWidthPx: 2.2,
  },
  confirmWindow: {
    widthPx: 380,
    heightPx: 210,
  },
} as const;

export const SKYDIVE_MOTION = {
  barShow: { durationMs: 220, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' },
  barAutoWiden: { durationMs: 180, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' },
  promptSubmitClear: { durationMs: 200, easing: 'ease-out', blurPx: 6 },
  cloudBudding: { durationMs: 600, easing: 'cubic-bezier(0.3, 0, 0.2, 1)', driftYPx: 14 },
  barToOrbMorph: { durationMs: 380, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
  orbFluidPoolLoopMs: 4500,
  arrowDrawOn: { durationMs: 380, easing: 'ease-out' },
  clickRipple: {
    durationMs: 350,
    easing: 'ease-out',
    keyframes: [
      { scale: 0.33, opacity: 0 },
      { scale: 1.12, opacity: 0.8 },
      { scale: 2.37, opacity: 0.52 },
      { scale: 3.15, opacity: 0 },
    ] as const,
  },
  usageNoticeAutoDismissMs: 20_000,
  cursorTravelMs: {
    'step-by-step': 320,
    deliberate: 280,
    balanced: 130,
    fast: 45,
    instant: 0,
  } as const,
} as const;

/**
 * Exact 6 official rows of Skydive's Settings panel (Settings -> Integrations -> Skydive).
 */
export const OFFICIAL_SKYDIVE_SETTINGS_ROWS = [
  {
    id: 'openShortcut',
    label: 'Open Skydive',
    subtext: null,
    controlType: 'shortcut',
  },
  {
    id: 'customInstructions',
    label: 'Custom instructions',
    subtext: null,
    controlType: 'modal-button',
    buttonLabel: 'Edit…',
  },
  {
    id: 'modelSpeed',
    label: 'Model speed',
    subtext: 'Applies next time you stop Skydive.',
    controlType: 'select',
    options: [
      { value: 'default', label: 'Default' },
      { value: 'fastest', label: 'Fastest' },
    ],
  },
  {
    id: 'mouseSpeed',
    label: 'Mouse speed',
    subtext: null,
    controlType: 'select',
    options: [
      { value: 'step-by-step', label: 'Step-by-Step' },
      { value: 'deliberate', label: 'Deliberate' },
      { value: 'balanced', label: 'Balanced' },
      { value: 'fast', label: 'Fast' },
      { value: 'instant', label: 'Instant' },
    ],
  },
  {
    id: 'keepFocus',
    label: 'Keep focus in Skydive',
    subtext: 'Type to Skydive while it controls your apps',
    controlType: 'select',
    options: [
      { value: 'automatic', label: 'Automatic' },
      { value: 'always', label: 'Always' },
      { value: 'never', label: 'Never' },
    ],
  },
  {
    id: 'memory',
    label: 'Memory',
    subtext: null,
    controlType: 'danger-button',
    buttonLabel: "Reset Skydive's memory",
  },
] as const;
