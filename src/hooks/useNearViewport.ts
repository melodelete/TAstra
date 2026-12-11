import { useEffect, useRef, useState } from "react";

type Listener = (near: boolean) => void;

interface RootObserver {
  observer: IntersectionObserver;
  listeners: Map<Element, Listener>;
}

const observers = new WeakMap<Element, RootObserver>();
let viewportObserver: RootObserver | null = null;

function createObserver(root: Element | null): RootObserver {
  const listeners = new Map<Element, Listener>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        listeners.get(entry.target)?.(entry.isIntersecting);
      }
    },
    {
      // Prefetch artwork for the next rows before they scroll into view.
      root,
      rootMargin: "1000px 400px",
    },
  );
  return { observer, listeners };
}

function observerFor(root: Element | null): RootObserver {
  if (!root) {
    viewportObserver ??= createObserver(null);
    return viewportObserver;
  }
  let instance = observers.get(root);
  if (!instance) {
    instance = createObserver(root);
    observers.set(root, instance);
  }
  return instance;
}

const scrollRoots = new WeakMap<Element, Element | null>();

function scrollParent(element: Element): Element | null {
  const directParent = element.parentElement;
  if (!directParent) return null;
  if (scrollRoots.has(directParent)) return scrollRoots.get(directParent)!;
  let parent: Element | null = directParent;
  while (parent) {
    const overflow = getComputedStyle(parent).overflowY;
    if (overflow === "auto" || overflow === "scroll" || overflow === "overlay") {
      scrollRoots.set(directParent, parent);
      return parent;
    }
    parent = parent.parentElement;
  }
  scrollRoots.set(directParent, null);
  return null;
}

/** Track whether an element is near the viewport (or its scroll container). */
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
    const root = scrollParent(element);
    const instance = observerFor(root);
    instance.listeners.set(element, setNear);
    instance.observer.observe(element);
    return () => {
      instance.listeners.delete(element);
      instance.observer.unobserve(element);
    };
  }, []);

  return { ref, near };
}
