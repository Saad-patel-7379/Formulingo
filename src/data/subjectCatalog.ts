import type { ChemistryBranch, FormulaRecord, SubjectId } from '../types/formula';

export interface SubjectConfig {
  id: SubjectId;
  name: string;
  shortName: string;
  icon: string;
  tagline: string;
  description: string;
  handbookTitle: string;
  accentBg: string;
  accentBorder: string;
  accentText: string;
  pillBg: string;
  heroGradient: string;
  unitGroups: string[];
  branches?: Array<{
    id: ChemistryBranch;
    name: string;
    shortName: string;
    icon: string;
    description: string;
    gradient: string;
    badgeClass: string;
  }>;
}

export const SUBJECT_CONFIGS: Record<SubjectId, SubjectConfig> = {
  Mathematics: {
    id: 'Mathematics',
    name: 'Mathematics',
    shortName: 'Math',
    icon: '∑',
    tagline: 'Algebra, Calculus, Coordinate Geometry, Trig & Vectors',
    description:
      'Master JEE Main & Advanced identities, series shortcuts, conic tangents, and calculus limits.',
    handbookTitle: 'Arihant Mathematics Handbook (447p)',
    accentBg: 'bg-[#8c3b28]',
    accentBorder: 'border-[#5c2316]',
    accentText: 'text-[#7a3120]',
    pillBg: 'bg-[#f9f1ee] border-[#dfc1b6] text-[#6e2b1c]',
    heroGradient: 'from-[#1a0806] via-[#5e2418] to-[#8c3b28]',
    unitGroups: [
      'Algebra',
      'Trigonometry',
      'Coordinate Geometry',
      'Calculus',
      'Vectors & 3D',
      'Statistics & Logic',
    ],
  },
  Physics: {
    id: 'Physics',
    name: 'Physics',
    shortName: 'Physics',
    icon: '⚡',
    tagline: 'Mechanics, Electrodynamics, Optics, Waves & Modern Physics',
    description:
      'Build instant recall for JEE rotational moments, electrostatic fields, thermodynamics, and quantum laws.',
    handbookTitle: 'JEE Physics Formula & Shortcut Compendium',
    accentBg: 'bg-[#2b1e52]',
    accentBorder: 'border-[#160f2e]',
    accentText: 'text-[#2b1e52]',
    pillBg: 'bg-[#f1eff8] border-[#c8c2e2] text-[#21173d]',
    heroGradient: 'from-[#070b19] via-[#21173d] to-[#3b2d6b]',
    unitGroups: [
      'Mechanics',
      'Thermodynamics & KTG',
      'Electrodynamics',
      'Optics & Waves',
      'Modern Physics',
    ],
  },
  Chemistry: {
    id: 'Chemistry',
    name: 'Chemistry',
    shortName: 'Chemistry',
    icon: '🧪',
    tagline: 'Physical, Organic & Inorganic Chemistry Mastery',
    description:
      'Drill Physical equations, Organic reagent transformations, and Inorganic coordination & bonding rules across 3 dedicated branches.',
    handbookTitle: 'JEE Chemistry 3-Branch Formula & Reaction Atlas',
    accentBg: 'bg-[#144e3a]',
    accentBorder: 'border-[#0a291e]',
    accentText: 'text-[#144e3a]',
    pillBg: 'bg-[#eef6f3] border-[#b7d9cc] text-[#0f3d2d]',
    heroGradient: 'from-[#05140e] via-[#134e3a] to-[#246962]',
    unitGroups: ['Physical Chemistry', 'Organic Chemistry', 'Inorganic Chemistry'],
    branches: [
      {
        id: 'Physical Chemistry',
        name: 'Physical Chemistry',
        shortName: 'Physical',
        icon: '⚛️',
        description:
          'Thermodynamics, Chemical & Ionic Equilibrium, Electrochemistry, Kinetics, Solutions & Atomic Structure.',
        gradient: 'linear-gradient(135deg, #0d2f24 0%, #1d634b 100%)',
        badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300',
      },
      {
        id: 'Organic Chemistry',
        name: 'Organic Chemistry',
        shortName: 'Organic',
        icon: '⌬',
        description:
          'GOC, Isomerism, Degree of Unsaturation, Named Reactions, Carbonyls, Amines & Biomolecules.',
        gradient: 'linear-gradient(135deg, #123e35 0%, #287271 100%)',
        badgeClass: 'bg-teal-100 text-teal-900 border-teal-300',
      },
      {
        id: 'Inorganic Chemistry',
        name: 'Inorganic Chemistry',
        shortName: 'Inorganic',
        icon: '💎',
        description:
          'Chemical Bonding, VSEPR Hybridization, Coordination CFSE & Magnetic Moment, p/d/f-Block & Metallurgy.',
        gradient: 'linear-gradient(135deg, #1b4d3e 0%, #3a7d6c 100%)',
        badgeClass: 'bg-emerald-50 text-emerald-950 border-emerald-300',
      },
    ],
  },
};

// Clean formula database: ready to be populated anew across all three subjects
export const INITIAL_PHYSICS_AND_CHEMISTRY_FORMULAS: FormulaRecord[] = [];
