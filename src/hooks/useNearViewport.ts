import { useEffect, useRef, useState } from "react";

type Listener = (near: boolean) => void;

const listeners = new Map<Element, Listener>();
let sharedObserver: IntersectionObserver | null = null;

function observer(): IntersectionObserver {
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          listeners.get(entry.target)?.(entry.isIntersecting);
        }
      },
      { rootMargin: "600px 0px" },
    );
  }
  return sharedObserver;
}

/** Track whether an element is near the viewport with one shared observer. */
export function useNearViewport<T extends Element>() {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const instance = observer();
    listeners.set(element, setNear);
    instance.observe(element);
    return () => {
      listeners.delete(element);
      instance.unobserve(element);
    };
  }, []);

  return { ref, near };
}
