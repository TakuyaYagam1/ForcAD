import { useLayoutEffect, useRef, useState } from "react";

export function useScreenLayout<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({
    width: 0,
    height: 0,
  });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }

    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setSize((old) => old.width === width && old.height === height ? old : {
        width,
        height,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  return {
    ref,
    ...size
  };
}
