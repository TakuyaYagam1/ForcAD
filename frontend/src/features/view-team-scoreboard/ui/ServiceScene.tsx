import { CHECKER_FAILED_LABEL } from "../lib/serviceVizRenderer";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

interface ServiceSceneProps {
  src: string;
  poster: string;
  playing: boolean;
  loop: boolean;
  fullscreen: boolean;
  fullscreenHost: RefObject<HTMLDivElement | null>;
  onEnded: () => void;
}

// Keep one decoder and its playback position when the same card opens fullscreen.
export function ServiceScene({
  src, poster, playing, loop, fullscreen, fullscreenHost, onEnded,
}: ServiceSceneProps) {
  const inline = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [host] = useState(() => {
    const node = document.createElement("div");
    node.className = "service-viz-film";
    return node;
  });
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(false);
  const [started, setStarted] = useState(playing);
  const advance = useRef(onEnded);
  useLayoutEffect(() => {
    advance.current = onEnded;
  });

  useEffect(() => {
    const parent = fullscreen ? fullscreenHost.current : inline.current;
    if (!parent) {
      return;
    }

    parent.appendChild(host);
    return () => host.remove();
  }, [fullscreen, fullscreenHost, host]);

  useEffect(() => {
    if (!failed) {
      return;
    }

    const retry = () => setFailed(false);
    window.addEventListener("online", retry);
    const timer = playing ? window.setTimeout(() => {
      if (loop) {
        retry();
      } else {
        advance.current();
      }
    }, loop ? 30000 : 5200) : undefined;
    return () => {
      window.removeEventListener("online", retry);
      window.clearTimeout(timer);
    };
  }, [failed, loop, playing]);

  useEffect(() => {
    const element = video.current;
    if (!element || failed) {
      return;
    }

    if (!playing) {
      element.pause();
      return;
    }

    let active = true;
    void element.play().catch((error: DOMException) => {
      if (active && error.name !== "AbortError") {
        setFailed(true);
      }
    });
    return () => {
      active = false;
    };
  }, [playing, fullscreen, failed]);

  if (playing && !started) {
    setStarted(true);
  }

  return (
    <>
      <div className="service-viz-slot" ref={inline} />
      {createPortal(started && !failed ? (
        <video
          ref={video}
          muted
          playsInline
          preload="none"
          src={src}
          poster={poster}
          loop={loop}
          data-running={playing && running}
          onPlaying={() => setRunning(true)}
          onWaiting={() => setRunning(false)}
          onPause={() => setRunning(false)}
          onEnded={playing && !loop ? onEnded : undefined}
          onError={() => {
            setRunning(false);
            setFailed(true);
          }}
        />
      ) : <img src={poster} alt="" draggable={false} />, host)}
    </>
  );
}

export function CheckerFailed({ playing }: {
  playing: boolean
}) {
  const noise = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = noise.current?.getContext("2d");
    if (!ctx) {
      return;
    }

    // One small grayscale buffer, independent of the display resolution.
    const image = ctx.createImageData(320, 180);
    const pixels = new Uint32Array(image.data.buffer);
    const draw = () => {
      for (let i = 0; i < pixels.length; i++) {
        const level = Math.floor(Math.random() * 192);
        pixels[i] = 0xff000000 | (level * 0x010101);
      }
      ctx.putImageData(image, 0, 0);
    };
    draw();
    if (playing) {
      const timer = window.setInterval(draw, 100);
      return () => window.clearInterval(timer);
    }
  }, [playing]);

  return (
    <div className="service-viz-noise">
      <canvas ref={noise} width={320} height={180} aria-hidden="true" />
      <span>{CHECKER_FAILED_LABEL}</span>
    </div>
  );
}
