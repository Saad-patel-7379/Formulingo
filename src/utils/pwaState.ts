import type { SubjectId } from '../types/formula';

export interface PWAUpdateGuardInput {
  needRefresh: boolean;
  isLessonActive: boolean;
  isExtracting: boolean;
}

export interface PWAUpdateDecision {
  shouldDefer: boolean;
  showDeferredBadge: boolean;
  showImmediateUpdatePrompt: boolean;
  reason:
    | 'no_update'
    | 'deferred_active_lesson'
    | 'deferred_active_extraction'
    | 'ready_to_prompt';
}

/**
 * Ensures service worker updates never interrupt an active exercise or document extraction.
 */
export function evaluatePWAUpdateGuard(input: PWAUpdateGuardInput): PWAUpdateDecision {
  if (!input.needRefresh) {
    return {
      shouldDefer: false,
      showDeferredBadge: false,
      showImmediateUpdatePrompt: false,
      reason: 'no_update',
    };
  }

  if (input.isLessonActive) {
    return {
      shouldDefer: true,
      showDeferredBadge: true,
      showImmediateUpdatePrompt: false,
      reason: 'deferred_active_lesson',
    };
  }

  if (input.isExtracting) {
    return {
      shouldDefer: true,
      showDeferredBadge: true,
      showImmediateUpdatePrompt: false,
      reason: 'deferred_active_extraction',
    };
  }

  return {
    shouldDefer: false,
    showDeferredBadge: false,
    showImmediateUpdatePrompt: true,
    reason: 'ready_to_prompt',
  };
}

export interface SubjectColorIdentity {
  subject: SubjectId;
  paletteName: string;
  foundationDeepHex: string;
  foundationMidHex: string;
  primaryToneHex: string;
  undertoneHex: string;
  highlightHex: string;
  whisperTextHex: string;
  particlePrimaryNum: number;
  particleSecondaryNum: number;
  particleHighlightNum: number;
  coreWireframeNum: number;
  fullscreenAtmosphereGradient: string;
  ambientGlowGradient: string;
  curtainGradient: string;
  manifoldSubtitle: string;
}

/**
 * Subject-Specific Colour Identities:
 * - Mathematics: Reddish Brown (deep reddish-brown foundation, burnt sienna & muted copper undertones, restrained warm highlights)
 * - Physics: Navy Purple (deep navy foundation, midnight purple undertones, subtle violet & indigo highlights)
 * - Chemistry: Dark Green (deep forest-green foundation, rich emerald & muted teal undertones, restrained green highlights)
 */
export const SUBJECT_COLOR_IDENTITIES: Record<SubjectId, SubjectColorIdentity> = {
  Mathematics: {
    subject: 'Mathematics',
    paletteName: 'Reddish Brown',
    foundationDeepHex: '#140604',
    foundationMidHex: '#260d09',
    primaryToneHex: '#8c3b28',
    undertoneHex: '#b86548',
    highlightHex: '#deb099',
    whisperTextHex: 'rgba(222, 176, 153, 0.54)',
    particlePrimaryNum: 0x9e442e,
    particleSecondaryNum: 0xc46d4e,
    particleHighlightNum: 0xe3b59e,
    coreWireframeNum: 0x8c3b28,
    fullscreenAtmosphereGradient:
      'radial-gradient(ellipse 85% 75% at 50% 46%, #3b150e 0%, #240c08 42%, #120503 100%)',
    ambientGlowGradient:
      'radial-gradient(circle at 50% 48%, rgba(184, 101, 72, 0.28) 0%, rgba(140, 59, 40, 0.12) 44%, transparent 74%)',
    curtainGradient:
      'linear-gradient(135deg, #160705 0%, #2b100b 32%, #6e2b1c 72%, #8c3b28 100%)',
    manifoldSubtitle: 'Harmonic Torus Manifold & Golden Ratio Lattice',
  },
  Physics: {
    subject: 'Physics',
    paletteName: 'Navy Purple',
    foundationDeepHex: '#050814',
    foundationMidHex: '#0d132a',
    primaryToneHex: '#2b1e52',
    undertoneHex: '#5e548e',
    highlightHex: '#9d95cc',
    whisperTextHex: 'rgba(175, 169, 214, 0.54)',
    particlePrimaryNum: 0x4a3e85,
    particleSecondaryNum: 0x6f65a8,
    particleHighlightNum: 0xafa9d6,
    coreWireframeNum: 0x3b2d6e,
    fullscreenAtmosphereGradient:
      'radial-gradient(ellipse 85% 75% at 50% 46%, #1f173b 0%, #0d132a 44%, #050712 100%)',
    ambientGlowGradient:
      'radial-gradient(circle at 50% 48%, rgba(94, 84, 142, 0.28) 0%, rgba(43, 30, 82, 0.14) 44%, transparent 74%)',
    curtainGradient:
      'linear-gradient(135deg, #050814 0%, #0d132a 32%, #231942 72%, #3c2e6b 100%)',
    manifoldSubtitle: 'Coupled Relativistic Wave & Orbital Field',
  },
  Chemistry: {
    subject: 'Chemistry',
    paletteName: 'Dark Green',
    foundationDeepHex: '#04100b',
    foundationMidHex: '#0a2419',
    primaryToneHex: '#144e3a',
    undertoneHex: '#287271',
    highlightHex: '#8abfa9',
    whisperTextHex: 'rgba(158, 204, 185, 0.54)',
    particlePrimaryNum: 0x1b664c,
    particleSecondaryNum: 0x2f857d,
    particleHighlightNum: 0x8ec4ae,
    coreWireframeNum: 0x185943,
    fullscreenAtmosphereGradient:
      'radial-gradient(ellipse 85% 75% at 50% 46%, #113b2b 0%, #0a2419 44%, #030d09 100%)',
    ambientGlowGradient:
      'radial-gradient(circle at 50% 48%, rgba(40, 114, 113, 0.26) 0%, rgba(20, 78, 58, 0.14) 44%, transparent 74%)',
    curtainGradient:
      'linear-gradient(135deg, #04100b 0%, #0a2419 32%, #144e3a 72%, #226b5c 100%)',
    manifoldSubtitle: 'Delocalized Aromatic π-Cloud & Crystal Lattice',
  },
};

export const ORDERED_SUBJECTS: readonly SubjectId[] = [
  'Mathematics',
  'Physics',
  'Chemistry',
] as const;

/**
 * Pure gesture resolver for horizontal swipe subject navigation.
 * Enforces horizontal dominance so vertical scrolling or small taps never trigger accidental switches.
 */
export function resolveHorizontalSwipeSubject(
  currentSubject: SubjectId,
  deltaX: number,
  deltaY: number,
  thresholdPx = 42
): { nextSubject: SubjectId; direction: 'left' | 'right' | null; changed: boolean } {
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  // Reject if gesture is predominantly vertical or below horizontal threshold
  if (absX < thresholdPx || absX < absY * 1.3) {
    return { nextSubject: currentSubject, direction: null, changed: false };
  }

  const currentIdx = ORDERED_SUBJECTS.indexOf(currentSubject);
  const len = ORDERED_SUBJECTS.length;

  // Swiping left (deltaX < 0) advances to the next subject; swiping right (deltaX > 0) moves to previous
  if (deltaX < 0) {
    const nextIdx = (currentIdx + 1) % len;
    return {
      nextSubject: ORDERED_SUBJECTS[nextIdx],
      direction: 'left',
      changed: true,
    };
  } else {
    const prevIdx = (currentIdx - 1 + len) % len;
    return {
      nextSubject: ORDERED_SUBJECTS[prevIdx],
      direction: 'right',
      changed: true,
    };
  }
}

/**
 * Curtain transition timing specification (>= 1000ms visual presence as required).
 */
export const CURTAIN_TRANSITION_CONFIG = {
  subjectDurationMs: 1180,
  subjectDurationSec: 1.18,
  tabDurationMs: 1060,
  tabDurationSec: 1.06,
  ease: [0.22, 1, 0.36, 1] as [number, number, number, number],
  times: [0, 0.44, 1] as [number, number, number],
};

/**
 * Exercise launch line-reveal timing specification (slower, controlled, ceremonial reveal).
 */
export const LINE_REVEAL_CONFIG = {
  totalVisibleMs: 1080,
  lineSweepDurationSec: 0.82,
  backdropFadeDurationSec: 0.46,
  backdropFadeDelaySec: 0.58,
  badgeRevealDurationSec: 0.64,
  ease: [0.16, 1, 0.3, 1] as [number, number, number, number],
};

const TAB_ORDER = ['path', 'tests', 'memory', 'verify', 'studio'] as const;

export function resolveTabCurtainDirection(
  fromTab: string,
  toTab: string
): 'left' | 'right' {
  const fromIdx = TAB_ORDER.indexOf(fromTab as any);
  const toIdx = TAB_ORDER.indexOf(toTab as any);
  if (fromIdx === -1 || toIdx === -1 || toIdx >= fromIdx) {
    return 'left';
  }
  return 'right';
}

/**
 * Generates deterministic, rich multi-layered 3D particle target coordinates for the
 * full-screen Three.js TSL / WebGPU experience across Formulingo's three JEE subjects:
 * - Mathematics: Parametric Torus Knot (p=2, q=3) + Golden Ratio Fibonacci Phyllis Spiral + Outer Clifford Halo
 * - Physics: 3-Axis Coupled Relativistic Orbital Shells + Transverse Harmonic Wave + Dipole Field Filaments
 * - Chemistry: Hexagonal Benzene Ring (D6h) + Delocalized Pi-Electron Cloud + Octahedral Coordination Shell
 */
export function generateSubjectParticlePositions(
  subject: SubjectId,
  count: number
): Float32Array {
  const out = new Float32Array(count * 3);
  const twoPi = Math.PI * 2;

  for (let i = 0; i < count; i++) {
    const u = i / Math.max(1, count - 1);
    let x = 0;
    let y = 0;
    let z = 0;

    if (subject === 'Mathematics') {
      const layer = i % 7;
      if (layer < 4) {
        // Parametric (2,3) Torus Knot manifold with harmonic ribbon thickness
        const t = u * twoPi * 3;
        const p = 2;
        const q = 3;
        const r = 1.55 + 0.56 * Math.cos(q * t);
        const ribbonOffset = ((i % 17) - 8) * 0.024;
        x = (r + ribbonOffset) * Math.cos(p * t);
        y = (r + ribbonOffset) * Math.sin(p * t);
        z = 0.72 * Math.sin(q * t) + (((i * 7) % 13) - 6) * 0.022;
      } else if (layer < 6) {
        // Golden ratio phyllotaxis vortex core
        const goldenAngle = Math.PI * (3 - Math.sqrt(5));
        const rad = 1.05 * Math.sqrt(u);
        const theta = i * goldenAngle;
        x = rad * Math.cos(theta);
        y = rad * Math.sin(theta);
        z = 0.34 * Math.sin(rad * 5.5) * Math.cos(theta * 2);
      } else {
        // Outer ambient mathematical horizon shell
        const phi = Math.acos(1 - 2 * u);
        const theta = i * 2.3999632;
        const rOuter = 2.45 + ((i % 5) - 2) * 0.08;
        x = rOuter * Math.sin(phi) * Math.cos(theta);
        y = rOuter * Math.sin(phi) * Math.sin(theta);
        z = rOuter * Math.cos(phi) * 0.65;
      }
    } else if (subject === 'Physics') {
      const ringIdx = i % 6;
      const theta = u * twoPi * 4;
      if (ringIdx < 3) {
        // 3-Axis Coupled Atomic & Relativistic Gyroscopic Shells
        const rx = 2.05 * Math.cos(theta);
        const ry = 0.78 * Math.sin(theta);
        const tilt = (ringIdx * Math.PI) / 3;
        const cosT = Math.cos(tilt);
        const sinT = Math.sin(tilt);
        x = rx * cosT - ry * sinT;
        y = rx * sinT + ry * cosT;
        z = 0.64 * Math.sin(theta * 2 + ringIdx);
      } else if (ringIdx < 5) {
        // Transverse Electromagnetic Standing Wave Helix
        const wx = (u - 0.5) * 4.2;
        const phase = ringIdx === 3 ? 0 : Math.PI * 0.5;
        x = wx;
        y = 0.65 * Math.sin(wx * 3.2 + phase);
        z = 0.65 * Math.cos(wx * 3.2 + phase);
      } else {
        // Magnetic Dipole Flux Halo
        const phi = u * twoPi;
        const rDipole = 2.35 * Math.sin(phi) * Math.sin(phi);
        const azim = (i % 12) * (twoPi / 12);
        x = rDipole * Math.cos(phi) * 1.35;
        y = rDipole * Math.sin(phi) * Math.cos(azim) * 1.35;
        z = rDipole * Math.sin(phi) * Math.sin(azim);
      }
    } else {
      // Chemistry: Hexagonal Benzene Aromatic Ring (D6h) + Delocalized Pi-Cloud & Octahedral Shell
      const group = i % 6;
      const vertexAngle = (group * Math.PI) / 3;
      const nextAngle = ((group + 1) * Math.PI) / 3;
      const localT = (i % 60) / 60;

      if (i % 4 === 0) {
        // Delocalized aromatic pi-electron torus clouds above & below molecular plane
        const ringAngle = u * twoPi;
        const r = 1.38 + (((i * 5) % 11) - 5) * 0.038;
        x = r * Math.cos(ringAngle);
        y = r * Math.sin(ringAngle);
        z = (i % 2 === 0 ? 0.44 : -0.44) + 0.11 * Math.cos(ringAngle * 6);
      } else if (i % 4 === 3) {
        // Outer sp3d2 octahedral coordination lattice shell
        const phi = Math.acos(1 - 2 * u);
        const theta = i * 2.3999632;
        const rShell = 2.35 + 0.18 * Math.cos(6 * theta);
        x = rShell * Math.sin(phi) * Math.cos(theta);
        y = rShell * Math.sin(phi) * Math.sin(theta);
        z = rShell * Math.cos(phi) * 0.72;
      } else {
        // Hexagonal C-C covalent sigma framework + radial orbital lobes
        const rBond = 1.62;
        const vx1 = rBond * Math.cos(vertexAngle);
        const vy1 = rBond * Math.sin(vertexAngle);
        const vx2 = rBond * Math.cos(nextAngle);
        const vy2 = rBond * Math.sin(nextAngle);
        if (localT < 0.7) {
          const bondLerp = localT / 0.7;
          x = vx1 + (vx2 - vx1) * bondLerp;
          y = vy1 + (vy2 - vy1) * bondLerp;
          z = (((i * 3) % 7) - 3) * 0.032;
        } else {
          const rOuter = 1.62 + ((localT - 0.7) / 0.3) * 0.78;
          x = rOuter * Math.cos(vertexAngle);
          y = rOuter * Math.sin(vertexAngle);
          z = 0.22 * Math.sin(localT * Math.PI * 4);
        }
      }
    }

    out[i * 3] = x;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = z;
  }

  return out;
}

/**
 * Generates normalized RGB [0..1] per-vertex colors for the given subject's colour identity,
 * blending primary tone, undertone, and restrained highlights across the particle field.
 */
export function generateSubjectParticleColors(
  subject: SubjectId,
  count: number
): Float32Array {
  const identity = SUBJECT_COLOR_IDENTITIES[subject];
  const out = new Float32Array(count * 3);

  const hexToRgb01 = (num: number): [number, number, number] => [
    ((num >> 16) & 255) / 255,
    ((num >> 8) & 255) / 255,
    (num & 255) / 255,
  ];

  const [r1, g1, b1] = hexToRgb01(identity.particlePrimaryNum);
  const [r2, g2, b2] = hexToRgb01(identity.particleSecondaryNum);
  const [r3, g3, b3] = hexToRgb01(identity.particleHighlightNum);

  for (let i = 0; i < count; i++) {
    const band = (i % 24) / 23;
    let r = r1;
    let g = g1;
    let b = b1;

    if (band < 0.65) {
      const t = band / 0.65;
      r = r1 + (r2 - r1) * t;
      g = g1 + (g2 - g1) * t;
      b = b1 + (b2 - b1) * t;
    } else {
      const t = (band - 0.65) / 0.35;
      r = r2 + (r3 - r2) * t;
      g = g2 + (g3 - g2) * t;
      b = b2 + (b3 - b2) * t;
    }

    out[i * 3] = r;
    out[i * 3 + 1] = g;
    out[i * 3 + 2] = b;
  }

  return out;
}
