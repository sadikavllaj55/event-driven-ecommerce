import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ExtrudeGeometry, MathUtils, Shape, Vector3 } from 'three';
import { useLocale } from '../../localization/LocaleContext';

const sections = [
  {
    name: 'Kids',
    x: -4.4,
    panel: '#d9e8df',
    rug: '#b7d0c2',
    scale: 0.7,
    garments: [
      { type: 'jumper', color: '#e5b778' },
      { type: 'dress', color: '#c98287' },
      { type: 'trousers', color: '#7896a0' },
    ],
  },
  {
    name: 'Women',
    x: 0,
    panel: '#ead9d3',
    rug: '#d8b8b2',
    scale: 1,
    garments: [
      { type: 'coat', color: '#a87565' },
      { type: 'dress', color: '#9d4f5b' },
      { type: 'jumper', color: '#d2b798' },
    ],
  },
  {
    name: 'Men',
    x: 4.4,
    panel: '#d8dfe0',
    rug: '#aabdc0',
    scale: 1,
    garments: [
      { type: 'coat', color: '#686f70' },
      { type: 'jumper', color: '#947c68' },
      { type: 'trousers', color: '#536e68' },
    ],
  },
] as const;

type GarmentType = (typeof sections)[number]['garments'][number]['type'];

function garmentShape(type: GarmentType) {
  const shape = new Shape();

  if (type === 'dress') {
    return shape
      .moveTo(-0.2, 0)
      .lineTo(-0.29, -0.12)
      .lineTo(-0.25, -0.48)
      .lineTo(-0.2, -0.62)
      .lineTo(-0.55, -1.55)
      .quadraticCurveTo(0, -1.69, 0.55, -1.55)
      .lineTo(0.2, -0.62)
      .lineTo(0.25, -0.48)
      .lineTo(0.29, -0.12)
      .lineTo(0.2, 0)
      .lineTo(0.12, -0.16)
      .quadraticCurveTo(0, -0.23, -0.12, -0.16)
      .closePath();
  }

  if (type === 'trousers') {
    return shape
      .moveTo(-0.31, 0)
      .lineTo(-0.33, -0.45)
      .lineTo(-0.36, -1.5)
      .lineTo(-0.07, -1.5)
      .lineTo(0, -0.65)
      .lineTo(0.07, -1.5)
      .lineTo(0.36, -1.5)
      .lineTo(0.33, -0.45)
      .lineTo(0.31, 0)
      .closePath();
  }

  const isCoat = type === 'coat';
  return shape
    .moveTo(-0.22, 0)
    .lineTo(-0.39, -0.1)
    .lineTo(-0.58, -0.75)
    .lineTo(-0.4, -0.83)
    .lineTo(-0.29, -0.48)
    .lineTo(-0.3, isCoat ? -1.3 : -1.0)
    .quadraticCurveTo(0, isCoat ? -1.36 : -1.06, 0.3, isCoat ? -1.3 : -1.0)
    .lineTo(0.29, -0.48)
    .lineTo(0.4, -0.83)
    .lineTo(0.58, -0.75)
    .lineTo(0.39, -0.1)
    .lineTo(0.22, 0)
    .lineTo(0.12, -0.12)
    .quadraticCurveTo(0, -0.19, -0.12, -0.12)
    .closePath();
}

function Clothing({
  x,
  color,
  type,
  geometry,
}: {
  x: number;
  color: string;
  type: GarmentType;
  geometry: ExtrudeGeometry;
}) {
  return (
    <group position={[x, 0, 0]}>
      <mesh geometry={geometry} position={[0, 0, 0.04]} castShadow receiveShadow>
        <meshStandardMaterial color={color} roughness={0.88} />
      </mesh>
      {type === 'dress' && (
        <>
          <mesh position={[0, -0.62, 0.22]}>
            <boxGeometry args={[0.42, 0.045, 0.025]} />
            <meshStandardMaterial color="#813943" roughness={1} />
          </mesh>
          {[-1, 1].map((side) => (
            <mesh key={side} position={[side * 0.18, -1.12, 0.21]} rotation={[0, 0, side * 0.17]}>
              <cylinderGeometry args={[0.006, 0.01, 0.8, 6]} />
              <meshStandardMaterial color="#843e49" roughness={1} />
            </mesh>
          ))}
        </>
      )}
      {type === 'coat' && (
        <>
          <mesh position={[0, -0.67, 0.22]}>
            <boxGeometry args={[0.025, 1.05, 0.025]} />
            <meshStandardMaterial color="#684d41" roughness={1} />
          </mesh>
          {[-1, 1].map((side) => (
            <mesh key={side} position={[side * 0.12, -0.28, 0.22]} rotation={[0, 0, side * 0.35]}>
              <boxGeometry args={[0.075, 0.38, 0.025]} />
              <meshStandardMaterial color="#805b4b" roughness={1} />
            </mesh>
          ))}
          {[-0.45, -0.67, -0.89].map((y) => (
            <mesh key={y} position={[0.06, y, 0.24]}>
              <sphereGeometry args={[0.025, 10, 8]} />
              <meshStandardMaterial color="#503b32" roughness={0.6} />
            </mesh>
          ))}
        </>
      )}
      {type === 'jumper' && (
        <>
          <mesh position={[0, -0.94, 0.22]}>
            <boxGeometry args={[0.56, 0.07, 0.025]} />
            <meshStandardMaterial color={color} roughness={1} />
          </mesh>
          <mesh position={[0, -0.1, 0.22]} rotation={[0, 0, Math.PI]}>
            <torusGeometry args={[0.115, 0.018, 6, 24, Math.PI]} />
            <meshStandardMaterial color={color} roughness={1} />
          </mesh>
        </>
      )}
      {type === 'trousers' && (
        <mesh position={[0, -0.08, 0.22]}>
          <boxGeometry args={[0.6, 0.06, 0.025]} />
          <meshStandardMaterial color="#435b55" roughness={1} />
        </mesh>
      )}
      <mesh position={[0, 0.27, -0.02]}>
        <cylinderGeometry args={[0.012, 0.012, 0.54, 8]} />
        <meshStandardMaterial color="#aa9c88" metalness={0.5} roughness={0.4} />
      </mesh>
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * 0.13, 0.05, -0.02]} rotation={[0, 0, side * 0.9]}>
          <cylinderGeometry args={[0.012, 0.012, 0.34, 8]} />
          <meshStandardMaterial color="#aa9c88" metalness={0.5} roughness={0.4} />
        </mesh>
      ))}
    </group>
  );
}

function ClosetCamera({ progress }: { progress: number }) {
  const { camera, invalidate } = useThree();
  const position = useMemo(() => new Vector3(), []);
  const target = useMemo(() => new Vector3(), []);
  const lookAt = useMemo(() => new Vector3(-4.4, 1.75, -3.2), []);

  useEffect(() => {
    invalidate();
  }, [invalidate, progress]);

  useFrame((_, delta) => {
    const easing = 1 - Math.exp(-Math.min(delta, 0.05) * 7);
    position.set(
      MathUtils.lerp(-4.4, 4.4, progress),
      2,
      4.8,
    );
    target.set(
      MathUtils.lerp(-4.4, 4.4, progress),
      1.75,
      -3.2,
    );
    camera.position.lerp(position, easing);
    lookAt.lerp(target, easing);
    if (camera.position.distanceToSquared(position) > 0.000001 ||
        lookAt.distanceToSquared(target) > 0.000001) {
      invalidate();
    } else {
      camera.position.copy(position);
      lookAt.copy(target);
    }
    camera.lookAt(lookAt);
  });

  return null;
}

function Closet() {
  const geometries = useMemo(() => {
    const createGeometry = (type: GarmentType) => new ExtrudeGeometry(garmentShape(type), {
      depth: 0.15,
      bevelEnabled: true,
      bevelSize: 0.035,
      bevelThickness: 0.04,
      bevelSegments: 3,
    });
    return {
      dress: createGeometry('dress'),
      jumper: createGeometry('jumper'),
      coat: createGeometry('coat'),
      trousers: createGeometry('trousers'),
    };
  }, []);

  useEffect(() => () => Object.values(geometries).forEach((geometry) => geometry.dispose()), [geometries]);

  return (
    <>
      <ambientLight intensity={1.2} />
      <directionalLight
        position={[-3, 6, 5]}
        intensity={2.2}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-10}
        shadow-camera-right={10}
        shadow-camera-top={7}
        shadow-camera-bottom={-7}
        shadow-camera-far={25}
        shadow-normalBias={0.03}
      />
      <mesh position={[0, 2.25, -4.05]} receiveShadow>
        <boxGeometry args={[14, 4.5, 0.1]} />
        <meshStandardMaterial color="#eee8dd" roughness={1} />
      </mesh>
      {[-7, 7].map((x) => (
        <mesh key={x} position={[x, 2.25, 2]} receiveShadow>
          <boxGeometry args={[0.1, 4.5, 12]} />
          <meshStandardMaterial color="#e6ddd1" roughness={1} />
        </mesh>
      ))}
      <mesh position={[0, -0.08, 2]} receiveShadow>
        <boxGeometry args={[14, 0.16, 12]} />
        <meshStandardMaterial color="#c6ab90" roughness={1} />
      </mesh>
      <mesh position={[0, 4.52, 2]}>
        <boxGeometry args={[14, 0.08, 12]} />
        <meshStandardMaterial color="#f2ece3" emissive="#b6a99a" emissiveIntensity={0.15} roughness={1} />
      </mesh>
      <mesh position={[0, 0.12, -3.95]}>
        <boxGeometry args={[14, 0.24, 0.08]} />
        <meshStandardMaterial color="#d8cabb" roughness={1} />
      </mesh>
      <mesh position={[0, 4.27, -3.96]}>
        <boxGeometry args={[14, 0.08, 0.08]} />
        <meshStandardMaterial color="#dbd0c2" roughness={1} />
      </mesh>
      {[-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map((x) => (
        <mesh key={x} position={[x, 0.002, 2]}>
          <boxGeometry args={[0.012, 0.004, 12]} />
          <meshStandardMaterial color="#b4997e" roughness={1} />
        </mesh>
      ))}
      {sections.map((section) => {
        const railHeight = section.scale === 1 ? 3.02 : 2.45;
        const garmentY = railHeight - 0.54 * section.scale;
        return (
          <group key={section.name} position={[section.x, 0, 0]}>
            <mesh position={[0, 2.2, -3.96]} receiveShadow>
              <boxGeometry args={[4.05, 3.95, 0.06]} />
              <meshStandardMaterial color={section.panel} roughness={1} />
            </mesh>
            {[-2.02, 2.02].map((x) => (
              <mesh key={x} position={[x, 2.2, -3.89]}>
                <boxGeometry args={[0.07, 3.95, 0.1]} />
                <meshStandardMaterial color="#e9ded0" roughness={1} />
              </mesh>
            ))}
            <mesh position={[0, 0.015, 0.6]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
              <circleGeometry args={[1.65, 48]} />
              <meshStandardMaterial color={section.rug} roughness={1} />
            </mesh>
            <mesh position={[0, 0.018, 0.6]} rotation={[-Math.PI / 2, 0, 0]}>
              <ringGeometry args={[1.48, 1.52, 48]} />
              <meshStandardMaterial color="#f1e8dc" roughness={1} />
            </mesh>
            <mesh position={[0, railHeight, -2.35]} rotation={[0, 0, Math.PI / 2]} castShadow>
              <cylinderGeometry args={[0.035, 0.035, 3.5, 12]} />
              <meshStandardMaterial color="#a99b85" metalness={0.55} roughness={0.4} />
            </mesh>
            {[-1.7, 1.7].map((x) => (
              <group key={x}>
                <mesh position={[x, railHeight / 2, -2.35]} castShadow>
                  <cylinderGeometry args={[0.035, 0.035, railHeight, 12]} />
                  <meshStandardMaterial color="#a99b85" metalness={0.55} roughness={0.4} />
                </mesh>
                <mesh position={[x, 0.04, -2.35]}>
                  <boxGeometry args={[0.12, 0.08, 0.75]} />
                  <meshStandardMaterial color="#a99b85" metalness={0.55} roughness={0.4} />
                </mesh>
              </group>
            ))}
            <group position={[0, garmentY, -2.35]} scale={section.scale}>
              {section.garments.map((garment, index) => (
                <Clothing
                  key={index}
                  x={(index - 1) * (section.scale === 1 ? 1 : 1.35)}
                  {...garment}
                  geometry={geometries[garment.type]}
                />
              ))}
            </group>
            <mesh position={[0, 4.43, -1.5]}>
              <boxGeometry args={[2.2, 0.04, 0.18]} />
              <meshStandardMaterial color="#fff4dd" emissive="#fff0d6" emissiveIntensity={0.5} />
            </mesh>
          </group>
        );
      })}
    </>
  );
}

export default function ClosetScene() {
  const { t } = useLocale();
  const [progress, setProgress] = useState(0);
  const progressRef = useRef(0);
  const drag = useRef<{
    startX: number;
    startY: number;
    initialProgress: number;
  } | null>(null);
  const sceneRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvasLabel = t(
    'A 3D closet with kids, women, and men sections. Scroll or drag to explore.',
  );

  const updateProgress = useCallback((value: number) => {
    const next = MathUtils.clamp(value, 0, 1);
    progressRef.current = next;
    setProgress(next);
  }, []);

  const handleWheel = useCallback(
    (event: WheelEvent) => {
      const current = progressRef.current;
      const next = MathUtils.clamp(current + event.deltaY * 0.0014, 0, 1);
      if (next !== current) {
        event.preventDefault();
        updateProgress(next);
      }
    },
    [updateProgress],
  );

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) {
      return;
    }

    scene.addEventListener('wheel', handleWheel, { passive: false });
    return () => scene.removeEventListener('wheel', handleWheel);
  }, [handleWheel]);

  const syncCanvas = useCallback((canvas: HTMLCanvasElement) => {
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', canvasLabel);
    canvas.style.touchAction = progress < 1 ? 'none' : 'pan-y';
    canvas.style.cursor = 'grab';
  }, [canvasLabel, progress]);

  useEffect(() => {
    if (canvasRef.current) {
      syncCanvas(canvasRef.current);
    }
  }, [syncCanvas]);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = {
      startX: event.clientX,
      startY: event.clientY,
      initialProgress: progressRef.current,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current) {
      updateProgress(
        drag.current.initialProgress +
          (event.clientX - drag.current.startX - (event.clientY - drag.current.startY)) / 700,
      );
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      updateProgress(progressRef.current + (event.key === 'ArrowLeft' ? -0.08 : 0.08));
    }
  };

  return (
    <div
      ref={sceneRef}
      role="region"
      aria-label={t('Interactive closet. Scroll, drag, or use arrow keys to walk through.')}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onKeyDown={handleKeyDown}
      className={`absolute inset-0 cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-[var(--market-primary)]/40 ${
        progress < 1 ? 'touch-none' : 'touch-pan-y'
      }`}
    >
      <Canvas
        shadows="percentage"
        frameloop="demand"
        dpr={[1, 1.5]}
        camera={{ position: [-4.4, 2, 4.8], fov: 52 }}
        onCreated={({ camera, gl }) => {
          camera.lookAt(-4.4, 1.75, -3.2);
          canvasRef.current = gl.domElement;
          syncCanvas(gl.domElement);
        }}
        fallback={<div className="absolute inset-0 bg-[#eee8dc]" />}
        style={{ touchAction: progress < 1 ? 'none' : 'pan-y', cursor: 'grab' }}
      >
        <color attach="background" args={['#eee8dc']} />
        <ClosetCamera progress={progress} />
        <Closet />
      </Canvas>
      <div
        role="group"
        aria-label={t('Explore closet sections')}
        className="absolute left-1/2 top-20 flex -translate-x-1/2 gap-1 rounded-full bg-[#f3efe7]/90 p-1 shadow-lg backdrop-blur-sm sm:top-24"
        onPointerDown={(event) => event.stopPropagation()}
      >
        {sections.map((section, index) => (
          <button
            key={section.name}
            type="button"
            aria-pressed={Math.round(progress * 2) === index}
            onClick={() => updateProgress(index / 2)}
            className={`min-h-10 rounded-full px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16765f] ${
              Math.round(progress * 2) === index
                ? 'bg-[#193f35] text-white'
                : 'text-[#193f35] hover:bg-white/70'
            }`}
          >
            {t(section.name)}
          </button>
        ))}
      </div>
      <span className="absolute bottom-4 right-5 rounded-full bg-white/75 px-3 py-1.5 text-xs font-medium text-[#193f35] backdrop-blur-sm">
        {t('Scroll or drag to walk through')}
      </span>
    </div>
  );
}
