import React, { useCallback, useEffect, useRef, useState } from 'react';
import { animate } from 'motion';
import { AnimatePresence, motion } from 'motion/react';
import type { SubjectId } from '../types/formula';
import {
  ORDERED_SUBJECTS,
  SUBJECT_COLOR_IDENTITIES,
  generateSubjectParticleColors,
  generateSubjectParticlePositions,
  resolveHorizontalSwipeSubject,
} from '../utils/pwaState';

interface LandingParticleCanvasProps {
  activeSubject: SubjectId;
  onSelectFormation?: (subject: SubjectId, direction?: 'left' | 'right') => void;
  onEnterWorkspace?: (subject: SubjectId) => void;
  compact?: boolean;
  fullscreen?: boolean;
}

export const LandingParticleCanvas: React.FC<LandingParticleCanvasProps> = ({
  activeSubject,
  onSelectFormation,
  onEnterWorkspace,
  compact = false,
  fullscreen = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [rendererMode, setRendererMode] = useState<
    'webgpu-tsl' | 'webgl-shader' | 'canvas-fallback'
  >('webgl-shader');
  const [swipeDirection, setSwipeDirection] = useState<'left' | 'right'>('left');

  // Store latest callbacks and state in refs so gesture handlers & Three.js loop never go stale
  const activeSubjectRef = useRef<SubjectId>(activeSubject);
  activeSubjectRef.current = activeSubject;

  const onSelectFormationRef = useRef(onSelectFormation);
  onSelectFormationRef.current = onSelectFormation;

  const onEnterWorkspaceRef = useRef(onEnterWorkspace);
  onEnterWorkspaceRef.current = onEnterWorkspace;

  const morphStateRef = useRef<{
    triggerMorph: (nextSubj: SubjectId, dir?: 'left' | 'right') => void;
    applyDragOffset: (normDx: number) => void;
  } | null>(null);

  const prevSubjectRef = useRef<SubjectId>(activeSubject);

  useEffect(() => {
    if (prevSubjectRef.current !== activeSubject) {
      const prevIdx = ORDERED_SUBJECTS.indexOf(prevSubjectRef.current);
      const nextIdx = ORDERED_SUBJECTS.indexOf(activeSubject);
      const dir: 'left' | 'right' =
        (nextIdx - prevIdx + ORDERED_SUBJECTS.length) % ORDERED_SUBJECTS.length === 1
          ? 'left'
          : 'right';
      setSwipeDirection(dir);
      morphStateRef.current?.triggerMorph(activeSubject, dir);
      prevSubjectRef.current = activeSubject;
    } else {
      morphStateRef.current?.triggerMorph(activeSubject);
    }
  }, [activeSubject]);

  const switchByStep = useCallback((step: 1 | -1) => {
    const current = activeSubjectRef.current;
    const idx = ORDERED_SUBJECTS.indexOf(current);
    const nextIdx = (idx + step + ORDERED_SUBJECTS.length) % ORDERED_SUBJECTS.length;
    const nextSubj = ORDERED_SUBJECTS[nextIdx];
    const dir: 'left' | 'right' = step > 0 ? 'left' : 'right';
    setSwipeDirection(dir);
    prevSubjectRef.current = nextSubj;
    morphStateRef.current?.triggerMorph(nextSubj, dir);
    onSelectFormationRef.current?.(nextSubj, dir);
  }, []);

  // Keyboard navigation (ArrowLeft / ArrowRight to switch subjects, Enter / Escape to enter workspace)
  useEffect(() => {
    if (!fullscreen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
      ) {
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        switchByStep(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        switchByStep(-1);
      } else if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        onEnterWorkspaceRef.current?.(activeSubjectRef.current);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [fullscreen, switchByStep]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let rafId = 0;
    let frameTimeoutId: ReturnType<typeof setTimeout> | null = null;
    let isPaused = false;
    let cleanupFn: (() => void) | null = null;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    // Detect software GL (SwiftShader / llvmpipe) so headless Chromium never stalls
    const isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas');
        const gl = probe.getContext('webgl');
        if (!gl) return true;
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        const rendererStr = dbg
          ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
          : '';
        return /SwiftShader|llvmpipe|Software/i.test(rendererStr);
      } catch {
        return true;
      }
    })();

    const hasWebGPU =
      !isSoftwareGl &&
      typeof navigator !== 'undefined' &&
      'gpu' in navigator &&
      Boolean((navigator as any).gpu);

    const PARTICLE_COUNT = isSoftwareGl
      ? fullscreen
        ? 520
        : 340
      : compact
      ? 1100
      : fullscreen
      ? 2400
      : 1600;

    const mathCoords = generateSubjectParticlePositions('Mathematics', PARTICLE_COUNT);
    const physCoords = generateSubjectParticlePositions('Physics', PARTICLE_COUNT);
    const chemCoords = generateSubjectParticlePositions('Chemistry', PARTICLE_COUNT);

    const mathColors = generateSubjectParticleColors('Mathematics', PARTICLE_COUNT);
    const physColors = generateSubjectParticleColors('Physics', PARTICLE_COUNT);
    const chemColors = generateSubjectParticleColors('Chemistry', PARTICLE_COUNT);

    const getCoordsForSubject = (subj: SubjectId) =>
      subj === 'Mathematics' ? mathCoords : subj === 'Physics' ? physCoords : chemCoords;

    const getColorsForSubject = (subj: SubjectId) =>
      subj === 'Mathematics' ? mathColors : subj === 'Physics' ? physColors : chemColors;

    const animDriver = {
      morphProgress: 1,
      pointerX: 0,
      pointerY: 0,
      dragOffset: 0,
      swipeImpulse: 0,
    };

    const getContainerSize = () => {
      const w = Math.max(
        280,
        container.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1024)
      );
      const h = Math.max(
        compact ? 160 : 220,
        container.clientHeight ||
          (fullscreen && typeof window !== 'undefined'
            ? window.innerHeight
            : compact
            ? 170
            : 240)
      );
      return { width: w, height: h };
    };

    const initExperience = async () => {
      const initialSubject = activeSubjectRef.current;

      // 1. Try Three.js WebGPU + TSL first when hardware WebGPU is available
      if (hasWebGPU) {
        try {
          const THREE_WEBGPU = await import('three/webgpu');
          const TSL = await import('three/tsl');
          if (disposed) return;

          const { width, height } = getContainerSize();

          const renderer = new THREE_WEBGPU.WebGPURenderer({
            antialias: true,
            alpha: true,
          });
          await renderer.init();
          if (disposed) {
            renderer.dispose();
            return;
          }

          setRendererMode('webgpu-tsl');
          renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
          renderer.setSize(width, height);
          container.innerHTML = '';
          container.appendChild(renderer.domElement);

          const scene = new THREE_WEBGPU.Scene();
          const aspect = width / Math.max(1, height);
          const camera = new THREE_WEBGPU.PerspectiveCamera(
            aspect < 0.85 ? 58 : 48,
            aspect,
            0.1,
            60
          );
          camera.position.set(0, 0, aspect < 0.85 ? 5.1 : 4.25);

          const geometry = new THREE_WEBGPU.BufferGeometry();
          const currentFrom = new Float32Array(getCoordsForSubject(initialSubject));
          const currentTo = new Float32Array(getCoordsForSubject(initialSubject));

          const fromAttr = new THREE_WEBGPU.BufferAttribute(currentFrom, 3);
          const toAttr = new THREE_WEBGPU.BufferAttribute(currentTo, 3);
          geometry.setAttribute('position', fromAttr);
          geometry.setAttribute('aTarget', toAttr);

          const initPalette = SUBJECT_COLOR_IDENTITIES[initialSubject];
          const uMorph = TSL.uniform(1.0);
          const uPointer = TSL.uniform(new THREE_WEBGPU.Vector2(0, 0));
          const uColorA = TSL.uniform(
            new THREE_WEBGPU.Color(initPalette.particlePrimaryNum)
          );
          const uColorB = TSL.uniform(
            new THREE_WEBGPU.Color(initPalette.particleHighlightNum)
          );

          const attrTarget = TSL.attribute('aTarget', 'vec3');
          const mixedPos = TSL.mix(TSL.positionLocal, attrTarget, uMorph);
          const waveOffset = TSL.vec3(
            TSL.sin(TSL.time.mul(1.3).add(mixedPos.y.mul(2.0))).mul(0.045),
            TSL.cos(TSL.time.mul(1.15).add(mixedPos.x.mul(2.0))).mul(0.045),
            TSL.sin(TSL.time.mul(1.0).add(mixedPos.z.mul(1.8))).mul(0.045)
          );

          const mat = new THREE_WEBGPU.PointsNodeMaterial({
            transparent: true,
            depthWrite: false,
            blending: THREE_WEBGPU.AdditiveBlending,
          });
          mat.positionNode = mixedPos.add(waveOffset);
          mat.colorNode = TSL.mix(
            uColorA,
            uColorB,
            mixedPos.y.mul(0.32).add(0.5).clamp(0.0, 1.0)
          );
          mat.opacityNode = TSL.float(0.86);

          const points = new THREE_WEBGPU.Points(geometry, mat);
          scene.add(points);

          let activeMorphStop: (() => void) | null = null;

          morphStateRef.current = {
            triggerMorph: (nextSubj: SubjectId, dir?: 'left' | 'right') => {
              if (activeMorphStop) activeMorphStop();
              const m = uMorph.value as number;
              for (let i = 0; i < currentFrom.length; i++) {
                currentFrom[i] = currentFrom[i] + (currentTo[i] - currentFrom[i]) * m;
              }
              currentTo.set(getCoordsForSubject(nextSubj));
              fromAttr.needsUpdate = true;
              toAttr.needsUpdate = true;
              uMorph.value = 0;

              const nextIdentity = SUBJECT_COLOR_IDENTITIES[nextSubj];
              uColorA.value.setHex(nextIdentity.particlePrimaryNum);
              uColorB.value.setHex(nextIdentity.particleHighlightNum);

              if (dir) {
                animDriver.swipeImpulse = dir === 'left' ? -0.55 : 0.55;
                animate(animDriver.swipeImpulse, 0, {
                  duration: 1.15,
                  ease: [0.22, 1, 0.36, 1],
                  onUpdate: (v) => {
                    animDriver.swipeImpulse = v;
                  },
                });
              }

              const ctrl = animate(0, 1, {
                type: 'spring',
                stiffness: 58,
                damping: 16,
                mass: 1.05,
                onUpdate: (v) => {
                  uMorph.value = v;
                },
              });
              activeMorphStop = () => ctrl.stop();
            },
            applyDragOffset: (normDx: number) => {
              animDriver.dragOffset = normDx;
            },
          };

          const renderLoop = () => {
            if (disposed) return;
            if (!isPaused) {
              if (!prefersReducedMotion) {
                points.rotation.y +=
                  0.0032 + animDriver.swipeImpulse * 0.04 + animDriver.dragOffset * 0.02;
                points.rotation.x +=
                  (uPointer.value.y * 0.28 - points.rotation.x) * 0.06;
              }
              renderer.render(scene, camera);
            }
            rafId = requestAnimationFrame(renderLoop);
          };
          rafId = requestAnimationFrame(renderLoop);

          const onPointerMove = (e: PointerEvent) => {
            const rect = container.getBoundingClientRect();
            const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
            const ny = -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
            animate(
              uPointer.value,
              { x: nx, y: ny },
              { type: 'spring', stiffness: 110, damping: 20 }
            );
          };
          container.addEventListener('pointermove', onPointerMove, { passive: true });

          const ro = new ResizeObserver(() => {
            if (disposed) return;
            const { width: w, height: h } = getContainerSize();
            const nextAspect = w / Math.max(1, h);
            camera.aspect = nextAspect;
            camera.fov = nextAspect < 0.85 ? 58 : 48;
            camera.position.z = nextAspect < 0.85 ? 5.1 : 4.25;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
          });
          ro.observe(container);

          cleanupFn = () => {
            if (activeMorphStop) activeMorphStop();
            ro.disconnect();
            container.removeEventListener('pointermove', onPointerMove);
            geometry.dispose();
            mat.dispose();
            renderer.dispose();
          };
          return;
        } catch {
          // Fall through to universal Three.js WebGL path
        }
      }

      // 2. Universal Three.js WebGL + Motion Spring Particle Morphing (with afterDraw() pacing for Software GL)
      try {
        const THREE = await import('three');
        if (disposed) return;

        const { width, height } = getContainerSize();

        const renderer = new THREE.WebGLRenderer({
          antialias: !isSoftwareGl,
          alpha: true,
          powerPreference: 'high-performance',
        });
        renderer.setPixelRatio(
          isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
        );
        renderer.setSize(width, height);
        container.innerHTML = '';
        container.appendChild(renderer.domElement);
        setRendererMode('webgl-shader');

        const scene = new THREE.Scene();
        const aspect = width / Math.max(1, height);
        const camera = new THREE.PerspectiveCamera(
          aspect < 0.85 ? 58 : 48,
          aspect,
          0.1,
          60
        );
        camera.position.set(0, 0, aspect < 0.85 ? 5.1 : 4.25);

        const geometry = new THREE.BufferGeometry();
        const currentPositions = new Float32Array(getCoordsForSubject(initialSubject));
        const startPositions = new Float32Array(currentPositions);
        const endPositions = new Float32Array(currentPositions);

        const currentColors = new Float32Array(getColorsForSubject(initialSubject));
        const startColors = new Float32Array(currentColors);
        const endColors = new Float32Array(currentColors);

        const posAttr = new THREE.BufferAttribute(currentPositions, 3);
        const colAttr = new THREE.BufferAttribute(currentColors, 3);
        geometry.setAttribute('position', posAttr);
        geometry.setAttribute('color', colAttr);

        // Procedural soft circular radial glow texture so particles render as smooth luminous orbs
        const discCanvas = document.createElement('canvas');
        discCanvas.width = 64;
        discCanvas.height = 64;
        const dCtx = discCanvas.getContext('2d');
        if (dCtx) {
          const grad = dCtx.createRadialGradient(32, 32, 2, 32, 32, 30);
          grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
          grad.addColorStop(0.38, 'rgba(255, 255, 255, 0.82)');
          grad.addColorStop(0.72, 'rgba(255, 255, 255, 0.24)');
          grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          dCtx.fillStyle = grad;
          dCtx.fillRect(0, 0, 64, 64);
        }
        const particleDiscTex = new THREE.CanvasTexture(discCanvas);

        const material = new THREE.PointsMaterial({
          size: isSoftwareGl ? 0.135 : fullscreen ? 0.095 : 0.098,
          map: particleDiscTex,
          vertexColors: true,
          transparent: true,
          opacity: 0.92,
          alphaTest: 0.01,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });

        const points = new THREE.Points(geometry, material);
        scene.add(points);

        // Subtle inner geometric core & outer orbital ring for spatial depth
        const initIdentity = SUBJECT_COLOR_IDENTITIES[initialSubject];
        const coreGeo = new THREE.IcosahedronGeometry(0.72, 1);
        const coreMat = new THREE.MeshBasicMaterial({
          color: initIdentity.coreWireframeNum,
          wireframe: true,
          transparent: true,
          opacity: 0.16,
        });
        const coreMesh = new THREE.Mesh(coreGeo, coreMat);
        scene.add(coreMesh);

        const haloGeo = new THREE.TorusGeometry(1.95, 0.008, 8, 72);
        const haloMat = new THREE.MeshBasicMaterial({
          color: initIdentity.particleSecondaryNum,
          transparent: true,
          opacity: 0.14,
        });
        const haloMesh = new THREE.Mesh(haloGeo, haloMat);
        haloMesh.rotation.x = Math.PI * 0.36;
        scene.add(haloMesh);

        let activeMorphCancel: (() => void) | null = null;
        let activeImpulseCancel: (() => void) | null = null;

        morphStateRef.current = {
          triggerMorph: (nextSubj: SubjectId, dir?: 'left' | 'right') => {
            if (activeMorphCancel) activeMorphCancel();
            if (activeImpulseCancel) activeImpulseCancel();

            startPositions.set(currentPositions);
            endPositions.set(getCoordsForSubject(nextSubj));

            startColors.set(currentColors);
            endColors.set(getColorsForSubject(nextSubj));

            const nextIdentity = SUBJECT_COLOR_IDENTITIES[nextSubj];
            coreMat.color.setHex(nextIdentity.coreWireframeNum);
            haloMat.color.setHex(nextIdentity.particleSecondaryNum);

            if (dir) {
              const startImpulse = dir === 'left' ? -0.65 : 0.65;
              animDriver.swipeImpulse = startImpulse;
              const impCtrl = animate(startImpulse, 0, {
                duration: 1.18,
                ease: [0.22, 1, 0.36, 1],
                onUpdate: (v) => {
                  animDriver.swipeImpulse = v;
                },
              });
              activeImpulseCancel = () => impCtrl.stop();
            }

            const controls = animate(0, 1, {
              type: 'spring',
              stiffness: 56,
              damping: 16,
              mass: 1.08,
              onUpdate: (v) => {
                animDriver.morphProgress = v;
                const clampedColorT = Math.min(1, Math.max(0, v));
                for (let i = 0; i < currentPositions.length; i++) {
                  currentPositions[i] =
                    startPositions[i] + (endPositions[i] - startPositions[i]) * v;
                  currentColors[i] =
                    startColors[i] +
                    (endColors[i] - startColors[i]) * clampedColorT;
                }
                posAttr.needsUpdate = true;
                colAttr.needsUpdate = true;
              },
            });
            activeMorphCancel = () => controls.stop();
          },
          applyDragOffset: (normDx: number) => {
            animDriver.dragOffset = normDx;
          },
        };

        let elapsed = 0;
        const afterDraw = () => {
          if (disposed) return;
          if (isSoftwareGl) {
            frameTimeoutId = setTimeout(
              () => {
                rafId = requestAnimationFrame(drawFrame);
              },
              prefersReducedMotion ? 250 : 75
            );
          } else {
            rafId = requestAnimationFrame(drawFrame);
          }
        };

        const drawFrame = () => {
          if (disposed) return;
          if (!isPaused) {
            elapsed += isSoftwareGl ? 0.026 : 0.012;
            if (!prefersReducedMotion) {
              points.rotation.y =
                elapsed * 0.28 +
                animDriver.pointerX * 0.38 +
                animDriver.dragOffset * 0.55 +
                animDriver.swipeImpulse * 0.45;
              points.rotation.x =
                Math.sin(elapsed * 0.42) * 0.14 + animDriver.pointerY * 0.24;
              coreMesh.rotation.y = -elapsed * 0.38 + animDriver.swipeImpulse * 0.3;
              coreMesh.rotation.z = elapsed * 0.2;
              haloMesh.rotation.z = elapsed * 0.18;
              haloMesh.rotation.y = Math.cos(elapsed * 0.3) * 0.25;
            }
            renderer.render(scene, camera);
          }
          afterDraw();
        };

        // Render initial frame immediately
        renderer.render(scene, camera);
        afterDraw();

        const onPointerMove = (e: PointerEvent) => {
          const rect = container.getBoundingClientRect();
          const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
          const ny = -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
          animate(
            animDriver,
            { pointerX: nx, pointerY: ny },
            { type: 'spring', stiffness: 105, damping: 19 }
          );
        };
        container.addEventListener('pointermove', onPointerMove, { passive: true });

        const ro = new ResizeObserver(() => {
          if (disposed) return;
          const { width: w, height: h } = getContainerSize();
          const nextAspect = w / Math.max(1, h);
          camera.aspect = nextAspect;
          camera.fov = nextAspect < 0.85 ? 58 : 48;
          camera.position.z = nextAspect < 0.85 ? 5.1 : 4.25;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
        });
        ro.observe(container);

        cleanupFn = () => {
          if (activeMorphCancel) activeMorphCancel();
          if (activeImpulseCancel) activeImpulseCancel();
          ro.disconnect();
          container.removeEventListener('pointermove', onPointerMove);
          geometry.dispose();
          material.dispose();
          particleDiscTex.dispose();
          coreGeo.dispose();
          coreMat.dispose();
          haloGeo.dispose();
          haloMat.dispose();
          renderer.dispose();
        };
      } catch {
        setRendererMode('canvas-fallback');
      }
    };

    const onVisibilityChange = () => {
      isPaused = document.visibilityState === 'hidden';
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    initExperience();

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      if (frameTimeoutId) clearTimeout(frameTimeoutId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (cleanupFn) cleanupFn();
    };
  }, [compact, fullscreen]);

  // Horizontal Swipe / Pointer Gesture State
  const gestureRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    pointerId: number | null;
    wheelCooldownUntil: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    pointerId: null,
    wheelCooldownUntil: 0,
  });

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    gestureRef.current.active = true;
    gestureRef.current.startX = e.clientX;
    gestureRef.current.startY = e.clientY;
    gestureRef.current.lastX = e.clientX;
    gestureRef.current.lastY = e.clientY;
    gestureRef.current.pointerId = e.pointerId;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!gestureRef.current.active) return;
    gestureRef.current.lastX = e.clientX;
    gestureRef.current.lastY = e.clientY;
    const dx = e.clientX - gestureRef.current.startX;
    const dy = e.clientY - gestureRef.current.startY;
    if (Math.abs(dx) > Math.abs(dy)) {
      const width = containerRef.current?.clientWidth || 600;
      morphStateRef.current?.applyDragOffset(dx / Math.max(200, width));
    }
  };

  const finishGesture = (endX: number, endY: number) => {
    if (!gestureRef.current.active) return;
    gestureRef.current.active = false;
    morphStateRef.current?.applyDragOffset(0);

    const dx = endX - gestureRef.current.startX;
    const dy = endY - gestureRef.current.startY;
    const res = resolveHorizontalSwipeSubject(activeSubjectRef.current, dx, dy, 38);
    if (res.changed && res.direction) {
      setSwipeDirection(res.direction);
      prevSubjectRef.current = res.nextSubject;
      morphStateRef.current?.triggerMorph(res.nextSubject, res.direction);
      onSelectFormationRef.current?.(res.nextSubject, res.direction);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    finishGesture(e.clientX, e.clientY);
  };

  const handlePointerCancel = () => {
    gestureRef.current.active = false;
    morphStateRef.current?.applyDragOffset(0);
  };

  // Touch fallback for synthetic or mobile touch events
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!touchStartRef.current || e.changedTouches.length === 0) return;
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const endTouch = e.changedTouches[0];
    const dx = endTouch.clientX - start.x;
    const dy = endTouch.clientY - start.y;
    const res = resolveHorizontalSwipeSubject(activeSubjectRef.current, dx, dy, 36);
    if (res.changed && res.direction) {
      setSwipeDirection(res.direction);
      prevSubjectRef.current = res.nextSubject;
      morphStateRef.current?.triggerMorph(res.nextSubject, res.direction);
      onSelectFormationRef.current?.(res.nextSubject, res.direction);
    }
  };

  // Horizontal two-finger trackpad wheel swipe
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const now = Date.now();
    if (now < gestureRef.current.wheelCooldownUntil) return;
    if (Math.abs(e.deltaX) > 34 && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.35) {
      gestureRef.current.wheelCooldownUntil = now + 750;
      const step: 1 | -1 = e.deltaX > 0 ? 1 : -1;
      switchByStep(step);
    }
  };

  const identity = SUBJECT_COLOR_IDENTITIES[activeSubject];

  return (
    <div
      id={fullscreen ? 'fullscreenSubjectParticleStage' : 'landingParticleStage'}
      data-renderer-mode={rendererMode}
      data-active-subject={activeSubject}
      data-palette-name={identity.paletteName}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onWheel={handleWheel}
      style={{
        background: identity.fullscreenAtmosphereGradient,
        touchAction: fullscreen ? 'pan-y' : 'manipulation',
      }}
      className={
        fullscreen
          ? 'fixed inset-0 w-screen h-screen min-h-[100dvh] m-0 p-0 overflow-hidden select-none z-50 border-0 rounded-none'
          : `relative w-full rounded-2xl overflow-hidden select-none transition-colors duration-1000 ${
              compact ? 'h-44 sm:h-52' : 'h-56 sm:h-64'
            }`
      }
    >
      {/* Multi-stop atmospheric glow layer that smoothly crossfades with active subject */}
      <motion.div
        key={`glow-${activeSubject}`}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 1.15, ease: [0.22, 1, 0.36, 1] }}
        className="absolute inset-0 pointer-events-none"
        style={{
          background: identity.ambientGlowGradient,
        }}
      />

      {/* Subtle vignette horizon depth */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(circle at 50% 50%, transparent 48%, rgba(2, 4, 9, 0.62) 100%)',
        }}
      />

      {/* Three.js WebGPU / TSL / WebGL Mount Container */}
      <div
        ref={containerRef}
        id="landingThreeCanvasContainer"
        className="absolute inset-0 w-full h-full cursor-grab active:cursor-grabbing"
        aria-label={`Interactive 3D ${activeSubject} particle experience — swipe horizontally to switch subjects`}
      />

      {/* Subtle edge-zone gesture affordances (whisper-quiet directional hairlines, no cards/buttons) */}
      <button
        type="button"
        id={fullscreen ? 'particleSwipePrevZone' : undefined}
        aria-label="Previous Subject"
        onClick={(e) => {
          e.stopPropagation();
          switchByStep(-1);
        }}
        className="absolute left-0 inset-y-0 w-14 sm:w-20 z-10 flex items-center justify-start pl-3 sm:pl-6 opacity-25 hover:opacity-55 focus:opacity-60 transition-opacity duration-500 cursor-pointer bg-transparent border-0 outline-none"
      >
        <span
          className="text-xs sm:text-sm font-light tracking-widest select-none"
          style={{ color: identity.highlightHex }}
        >
          ‹
        </span>
      </button>

      <button
        type="button"
        id={fullscreen ? 'particleSwipeNextZone' : undefined}
        aria-label="Next Subject"
        onClick={(e) => {
          e.stopPropagation();
          switchByStep(1);
        }}
        className="absolute right-0 inset-y-0 w-14 sm:w-20 z-10 flex items-center justify-end pr-3 sm:pr-6 opacity-25 hover:opacity-55 focus:opacity-60 transition-opacity duration-500 cursor-pointer bg-transparent border-0 outline-none"
      >
        <span
          className="text-xs sm:text-sm font-light tracking-widest select-none"
          style={{ color: identity.highlightHex }}
        >
          ›
        </span>
      </button>

      {/* Subtle Subject Identification integrated into the lower particle composition */}
      <div
        className={`absolute inset-x-0 z-10 flex flex-col items-center justify-center pointer-events-none px-6 ${
          fullscreen ? 'bottom-10 sm:bottom-14' : 'bottom-3.5'
        }`}
      >
        <AnimatePresence mode="wait">
          <motion.div
            key={activeSubject}
            initial={{
              opacity: 0,
              x: swipeDirection === 'left' ? 28 : -28,
              filter: 'blur(6px)',
            }}
            animate={{
              opacity: 1,
              x: 0,
              filter: 'blur(0px)',
            }}
            exit={{
              opacity: 0,
              x: swipeDirection === 'left' ? -28 : 28,
              filter: 'blur(6px)',
            }}
            transition={{
              duration: 0.88,
              ease: [0.22, 1, 0.36, 1],
            }}
            className="flex flex-col items-center text-center"
          >
            <button
              type="button"
              id={fullscreen ? 'subtleSubjectIdentityLabel' : 'heroSubtleSubjectLabel'}
              data-testid={`subtle-subject-label-${activeSubject}`}
              onClick={(e) => {
                e.stopPropagation();
                onEnterWorkspace?.(activeSubject);
              }}
              style={{ color: identity.whisperTextHex }}
              className={`pointer-events-auto bg-transparent border-0 outline-none cursor-pointer transition-opacity duration-500 hover:opacity-85 font-light uppercase ${
                fullscreen
                  ? 'text-xs sm:text-sm tracking-[0.42em]'
                  : 'text-[10px] sm:text-[11px] tracking-[0.34em]'
              }`}
              title={
                fullscreen
                  ? `Swipe horizontally to switch subjects • Tap to enter ${activeSubject}`
                  : `${activeSubject} (${identity.paletteName})`
              }
            >
              {activeSubject}
            </button>

            {/* Ultra-subtle progressive horizon hairlines indicating subject position (1, 2, 3) */}
            <div className="flex items-center gap-2.5 mt-2.5">
              {ORDERED_SUBJECTS.map((subj) => {
                const isAct = subj === activeSubject;
                return (
                  <span
                    key={subj}
                    style={{
                      backgroundColor: identity.highlightHex,
                      opacity: isAct ? 0.42 : 0.12,
                      width: isAct ? '18px' : '5px',
                    }}
                    className="h-[1.5px] rounded-full transition-all duration-700"
                  />
                );
              })}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
};

export default LandingParticleCanvas;
