"use client";

import { useCallback, useEffect, useRef, useState, type HTMLAttributes, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";

function motionAllowed(event: PointerEvent | ReactPointerEvent): boolean {
  if (event.pointerType === "touch") return false;
  if (typeof window === "undefined" || !window.matchMedia) return true;
  return !window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function MagneticButton({ children, className = "" }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const onPointerMove = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const node = ref.current;
    if (!node || !motionAllowed(event)) return;
    const rect = node.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / Math.max(rect.width, 1) - 0.5) * 12;
    const y = ((event.clientY - rect.top) / Math.max(rect.height, 1) - 0.5) * 12;
    node.style.transform = `translate3d(${Math.max(-6, Math.min(6, x))}px, ${Math.max(-6, Math.min(6, y))}px, 0)`;
  };
  const reset = () => { if (ref.current) ref.current.style.transform = "translate3d(0, 0, 0)"; };

  return (
    <span ref={ref} className={`alice-magnetic inline-flex ${className}`} onPointerMove={onPointerMove} onPointerLeave={reset}>
      {children}
    </span>
  );
}

export function SpotlightCard({ children, className = "", tilt = false, ...props }: HTMLAttributes<HTMLDivElement> & { children: ReactNode; tilt?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const node = ref.current;
    if (!node || !motionAllowed(event)) return;
    const rect = node.getBoundingClientRect();
    const x = Math.min(100, Math.max(0, ((event.clientX - rect.left) / Math.max(rect.width, 1)) * 100));
    const y = Math.min(100, Math.max(0, ((event.clientY - rect.top) / Math.max(rect.height, 1)) * 100));
    node.style.setProperty("--spot-x", `${x}%`);
    node.style.setProperty("--spot-y", `${y}%`);
    if (tilt) {
      const rotateY = ((x - 50) / 50) * 4;
      const rotateX = ((50 - y) / 50) * 4;
      node.style.transform = `perspective(900px) rotateX(${rotateX}deg) rotateY(${rotateY}deg)`;
    }
  };
  const reset = () => {
    if (!ref.current) return;
    ref.current.style.transform = tilt ? "perspective(900px) rotateX(0deg) rotateY(0deg)" : "";
    ref.current.style.setProperty("--spot-x", "50%");
    ref.current.style.setProperty("--spot-y", "50%");
  };

  return <div ref={ref} {...props} className={`alice-spotlight ${tilt ? "alice-tilt-card" : ""} ${className}`} onPointerMove={onPointerMove} onPointerLeave={reset}>{children}</div>;
}

export function TiltCard(props: Omit<HTMLAttributes<HTMLDivElement>, "children"> & { children: ReactNode }) {
  return <SpotlightCard {...props} tilt />;
}

export function ScrollReveal({ children, className = "", once = true, threshold = 0.12, ...props }: HTMLAttributes<HTMLDivElement> & { children: ReactNode; once?: boolean; threshold?: number }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setReady(true);
      setVisible(true);
      return;
    }
    setReady(true);
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      if (entry.isIntersecting) {
        setVisible(true);
        if (once) observer.unobserve(entry.target);
      } else if (!once) {
        setVisible(false);
      }
    }, { threshold });
    observer.observe(node);
    return () => observer.disconnect();
  }, [once, threshold]);
  return <div ref={ref} {...props} data-scroll-reveal-ready={ready} data-scroll-revealed={visible} className={`alice-scroll-reveal ${className}`}>{children}</div>;
}

export function HeroParallaxLayer({ children, className = "", speed = 0.12, ...props }: HTMLAttributes<HTMLDivElement> & { children?: ReactNode; speed?: number }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const update = useCallback(() => {
    frameRef.current = null;
    const node = ref.current;
    if (!node || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    node.style.setProperty("--hero-parallax-y", `${Math.round(window.scrollY * speed * -1)}px`);
  }, [speed]);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const onScroll = () => {
      if (frameRef.current === null) frameRef.current = window.requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    };
  }, [update]);
  return <div ref={ref} {...props} aria-hidden={props["aria-hidden"] ?? true} className={`alice-hero-parallax ${className}`}>{children}</div>;
}

export function BackToTopButton() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const update = () => setVisible(window.scrollY > 320);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);
  return (
    <button type="button" aria-label="Back to top" data-testid="back-to-top" onClick={() => window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })} className={`alice-back-to-top ${visible ? "is-visible" : ""}`} tabIndex={visible ? 0 : -1} aria-hidden={!visible}>
      <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none"><path d="m4.5 11.5 5.5-5 5.5 5M10 7v8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      <span className="sr-only">Back to top</span>
    </button>
  );
}
