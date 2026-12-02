import React, { Suspense } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ChemistryBranch, FormulaRecord, SubjectId } from '../types/formula';
import { SUBJECT_COLOR_IDENTITIES } from '../utils/pwaState';

const LazyLandingParticleCanvas = React.lazy(() => import('./LandingParticleCanvas'));

interface SubjectSwitcherModalProps {
  isOpen: boolean;
  isFirstLaunch: boolean;
  activeSubject: SubjectId;
  activeChemistryBranch: ChemistryBranch | 'ALL';
  formulas: FormulaRecord[];
  onSelectSubject: (
    subject: SubjectId,
    branch?: ChemistryBranch | 'ALL',
    keepImmersiveOpen?: boolean,
    direction?: 'left' | 'right'
  ) => void;
  onClose: () => void;
}

/**
 * Full-Screen Immersive Particle Subject Selection Experience:
 * - Occupies 100% of the viewport edge-to-edge from top pixel to bottom pixel.
 * - Eliminates the conventional white modal, boxed layout, and three subject cards.
 * - Horizontal swiping across the particle field switches seamlessly between
 *   Mathematics (Reddish Brown), Physics (Navy Purple), and Chemistry (Dark Green).
 * - Tapping the subtle integrated subject identification or pressing Enter/Escape
 *   enters the active subject's workspace.
 */
export const SubjectSwitcherModal: React.FC<SubjectSwitcherModalProps> = ({
  isOpen,
  activeSubject,
  activeChemistryBranch,
  onSelectSubject,
  onClose,
}) => {
  const identity = SUBJECT_COLOR_IDENTITIES[activeSubject];

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          id="subjectSelectionModal"
          role="dialog"
          aria-modal="true"
          aria-label="Immersive Subject Selection"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.85, ease: [0.22, 1, 0.36, 1] }}
          onDoubleClick={() => onClose()}
          style={{
            background: identity.fullscreenAtmosphereGradient,
          }}
          className="fixed inset-0 z-50 w-screen h-screen min-h-[100dvh] m-0 p-0 overflow-hidden border-0 rounded-none"
        >
          <Suspense
            fallback={
              <div
                className="fixed inset-0 w-screen h-screen min-h-[100dvh] flex items-center justify-center"
                style={{ background: identity.fullscreenAtmosphereGradient }}
              >
                <span
                  style={{ color: identity.whisperTextHex }}
                  className="text-xs font-light uppercase tracking-[0.42em]"
                >
                  {activeSubject}
                </span>
              </div>
            }
          >
            <LazyLandingParticleCanvas
              activeSubject={activeSubject}
              fullscreen={true}
              onSelectFormation={(nextSubj, direction) => {
                onSelectSubject(
                  nextSubj,
                  nextSubj === 'Chemistry' ? activeChemistryBranch : 'ALL',
                  true,
                  direction
                );
              }}
              onEnterWorkspace={(subj) => {
                onSelectSubject(
                  subj,
                  subj === 'Chemistry' ? activeChemistryBranch : 'ALL',
                  false
                );
                onClose();
              }}
            />
          </Suspense>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
