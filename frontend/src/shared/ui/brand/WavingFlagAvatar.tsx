import { useEffect, useRef } from "react";
import { miniFlagEngine } from "@/shared/lib/miniFlagEngine";

interface WavingFlagAvatarProps {
  src: string;
  phase?: number;
}

export function WavingFlagAvatar({
  src,
  phase = 0,
}: WavingFlagAvatarProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;

    if (!canvas) {
      return undefined;
    }

    return miniFlagEngine.register(canvas, src, phase);
  }, [src, phase]);

  return (
    <span className="waving-flag-avatar" aria-hidden="true">
      <span className="waving-flag-pole" />
      <span className="waving-flag-mini">
        <canvas ref={canvasRef} className="waving-flag-canvas" />
      </span>
    </span>
  );
}
