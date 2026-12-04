import { useEffect, useRef } from "react";
import {
  silkFlagEngine,
  type SilkFlagVariant,
} from "@/shared/lib/silkFlagEngine";

interface WavingSilkFlagProps {
  src: string;
  phase?: number;
  tilt?: number;
  variant?: SilkFlagVariant;
  className?: string;
}

export function WavingSilkFlag({
  src,
  phase = 0,
  tilt = -0.1,
  variant = "hero",
  className,
}: WavingSilkFlagProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;

    if (!canvas) {
      return undefined;
    }

    return silkFlagEngine.register(canvas, src, phase, tilt, variant);
  }, [src, phase, tilt, variant]);

  const wrapperClass = className
    ? `team-flag-backdrop ${className}`
    : "team-flag-backdrop";

  return (
    <span className={wrapperClass} aria-hidden="true">
      <canvas ref={canvasRef} className="team-flag-canvas" />
    </span>
  );
}
