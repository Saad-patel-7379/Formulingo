import React, { useEffect, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { Button, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { AnimatePresence, motion } from 'motion/react';
import { evaluatePWAUpdateGuard } from '../utils/pwaState';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: 'accepted' | 'dismissed';
    platform: string;
  }>;
  prompt(): Promise<void>;
}

interface PWAManagerProps {
  isLessonActive: boolean;
  isExtracting: boolean;
  onBeforeApplyUpdate?: () => void;
}

export const PWAManager: React.FC<PWAManagerProps> = ({
  isLessonActive,
  isExtracting,
  onBeforeApplyUpdate,
}) => {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState<boolean>(false);
  const [showInstallGuideModal, setShowInstallGuideModal] = useState<boolean>(false);

  const {
    offlineReady: [offlineReady, setOfflineReady],
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      // Periodically check for updates every 60 minutes when online
      if (registration) {
        setInterval(() => {
          if (navigator.onLine) {
            registration.update().catch(() => {});
          }
        }, 60 * 60 * 1000);
      }
    },
    onRegisterError(error) {
      console.warn('Service worker registration notice:', error);
    },
  });

  useEffect(() => {
    const checkStandalone = () => {
      const standaloneMatch =
        window.matchMedia?.('(display-mode: standalone)').matches ||
        (window.navigator as any).standalone === true;
      setIsStandalone(Boolean(standaloneMatch));
    };
    checkStandalone();

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const updateDecision = evaluatePWAUpdateGuard({
    needRefresh,
    isLessonActive,
    isExtracting,
  });

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredPrompt(null);
      }
    } else {
      setShowInstallGuideModal(true);
    }
  };

  const handleSafeReload = () => {
    onBeforeApplyUpdate?.();
    updateServiceWorker(true);
  };

  return (
    <>
      {/* Header Inline PWA Controls: Offline Status & Install App Trigger */}
      <div className="inline-flex items-center gap-1.5">
        {!isOnline && (
          <span
            id="pwaNetworkBadge"
            role="status"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-xl bg-amber-100 border-2 border-amber-300 text-amber-900 font-extrabold text-[10px] sm:text-xs"
            title="Offline Mode Active — All formulas & FSRS progress saved locally"
          >
            <span>📡</span>
            <span className="hidden md:inline">Offline Ready</span>
          </span>
        )}

        {updateDecision.showDeferredBadge && (
          <span
            id="pwaDeferredUpdateBadge"
            role="status"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-xl bg-sky-100 border-2 border-sky-300 text-sky-900 font-extrabold text-[10px]"
            title="New update downloaded — will prompt safely after your active session finishes"
          >
            <span>🔄</span>
            <span className="hidden lg:inline">Update Queued</span>
          </span>
        )}

        {!isStandalone && (
          <Button
            id="pwaInstallBtn"
            onPress={handleInstallClick}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-emerald-50 border-2 border-emerald-200 text-emerald-800 hover:bg-emerald-100 font-extrabold text-xs cursor-pointer select-none focus:outline-none focus:ring-2 focus:ring-emerald-500"
            aria-label="Install Formulingo App"
          >
            <span>📲</span>
            <span className="hidden lg:inline">Install App</span>
          </Button>
        )}
      </div>

      {/* Non-intrusive Bottom-Left PWA Offline-Ready / Safe Update Toast (Guarded during lessons!) */}
      <AnimatePresence>
        {(offlineReady || updateDecision.showImmediateUpdatePrompt) && (
          <motion.div
            id="pwaUpdateBanner"
            role="region"
            aria-label="Application Update and Offline Notification"
            initial={{ opacity: 0, y: 24, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.95 }}
            transition={{ type: 'spring', stiffness: 360, damping: 28 }}
            className="fixed bottom-20 left-3 sm:left-6 z-40 max-w-sm card-3d bg-slate-900 text-white border-slate-700 p-3.5 shadow-2xl space-y-2.5 text-xs"
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <span className="text-lg">
                  {updateDecision.showImmediateUpdatePrompt ? '🚀' : '⚡'}
                </span>
                <div>
                  <div className="font-black text-white">
                    {updateDecision.showImmediateUpdatePrompt
                      ? 'New Formulingo Update Ready'
                      : 'Offline Formula Engine Ready'}
                  </div>
                  <p className="text-[11px] text-slate-300 font-medium mt-0.5 leading-snug">
                    {updateDecision.showImmediateUpdatePrompt
                      ? 'A newer version is cached. Your formula progress is safely saved.'
                      : 'Formulingo is cached for instant offline JEE formula practice.'}
                  </p>
                </div>
              </div>
              <Button
                onPress={() => {
                  setOfflineReady(false);
                  setNeedRefresh(false);
                }}
                className="p-1 rounded-lg text-slate-400 hover:text-white font-bold cursor-pointer"
                aria-label="Dismiss notification"
              >
                ✕
              </Button>
            </div>

            {updateDecision.showImmediateUpdatePrompt && (
              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  onPress={() => setNeedRefresh(false)}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs cursor-pointer"
                >
                  Later
                </Button>
                <Button
                  id="pwaApplyUpdateBtn"
                  onPress={handleSafeReload}
                  className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer"
                >
                  Update Now ↻
                </Button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Accessible React Aria Install Guide Modal for iOS / Desktop Browsers */}
      {showInstallGuideModal && (
        <ModalOverlay
          isOpen={showInstallGuideModal}
          onOpenChange={setShowInstallGuideModal}
          isDismissable
          className="fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <Modal className="card-3d max-w-md w-full bg-white p-5 sm:p-6 space-y-4 outline-none anim-pop">
            <Dialog className="outline-none space-y-4">
              {({ close }) => (
                <>
                  <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                    <div className="flex items-center gap-2.5">
                      <img
                        src="/pwa-192x192.png"
                        alt="Formulingo Icon"
                        className="w-11 h-11 rounded-2xl shadow-sm border border-emerald-200"
                      />
                      <div>
                        <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                          📲 Native PWA Experience
                        </span>
                        <Heading
                          slot="title"
                          className="text-base sm:text-lg font-black text-slate-800 mt-0.5"
                        >
                          Install Formulingo on Your Device
                        </Heading>
                      </div>
                    </div>
                    <Button
                      onPress={close}
                      className="p-1.5 rounded-xl bg-slate-100 text-slate-500 hover:text-slate-800 font-black cursor-pointer"
                      aria-label="Close install guide"
                    >
                      ✕
                    </Button>
                  </div>

                  <div className="space-y-2.5 text-xs text-slate-600 leading-relaxed">
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                      <div className="font-black text-slate-800">
                        🍎 iPhone / iPad (Safari):
                      </div>
                      <p>
                        Tap the <strong>Share</strong> button{' '}
                        <span className="px-1.5 py-0.5 rounded bg-white border border-slate-300 font-mono text-[10px]">
                          ↑
                        </span>{' '}
                        in Safari&apos;s toolbar, then select{' '}
                        <strong>&ldquo;Add to Home Screen&rdquo;</strong> for full-screen
                        offline access without browser bars.
                      </p>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                      <div className="font-black text-slate-800">
                        🤖 Android / Desktop Chrome &amp; Edge:
                      </div>
                      <p>
                        Click the <strong>Install Formulingo</strong> icon in the address
                        bar or open the browser menu <strong>⋮ → Install App</strong>.
                      </p>
                    </div>
                  </div>

                  <div className="flex justify-end pt-1">
                    <Button
                      onPress={close}
                      className="btn-3d btn-green px-5 py-2.5 text-xs cursor-pointer"
                    >
                      Got It
                    </Button>
                  </div>
                </>
              )}
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
    </>
  );
};

export default PWAManager;
