"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { resolveModalSheetSnap, type ModalSheetSnap } from "@/lib/sheet-drag";

import { IconButton } from "./Button";
import styles from "./BottomSheet.module.css";

const openSheetStack: symbol[] = [];
let savedBodyOverflow: string | null = null;

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  headerAction?: ReactNode;
  subheader?: ReactNode;
  footer?: ReactNode;
  flushBody?: boolean;
  children: ReactNode;
}

interface SheetDragSession {
  pointerId: number;
  startY: number;
  startHeight: number;
  naturalHeight: number;
  fullHeight: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  moved: boolean;
  startedOnGrip: boolean;
}

function BottomSheetContent({
  onClose,
  title,
  headerAction,
  subheader,
  footer,
  flushBody = false,
  children,
}: Omit<BottomSheetProps, "open">) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const naturalHeightRef = useRef<number>(0);
  const dragRef = useRef<SheetDragSession | null>(null);
  const [snap, setSnap] = useState<ModalSheetSnap>("default");
  const [dragState, setDragState] = useState<{ height: number | null; offsetY: number } | null>(
    null,
  );

  useEffect(() => {
    const sheetId = Symbol("bottom-sheet");
    if (openSheetStack.length === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    openSheetStack.push(sheetId);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && openSheetStack[openSheetStack.length - 1] === sheetId) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      const idx = openSheetStack.lastIndexOf(sheetId);
      if (idx !== -1) openSheetStack.splice(idx, 1);
      if (openSheetStack.length === 0) {
        document.body.style.overflow = savedBodyOverflow ?? "";
        savedBodyOverflow = null;
      }
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const handleDragDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, a, input, select, textarea")) return;

    const sheetEl = sheetRef.current;
    const sheetHeight = sheetEl?.offsetHeight ?? 0;
    const fullHeight = Math.round(window.innerHeight * 0.92);
    if (snap === "default" && sheetHeight > 0) {
      naturalHeightRef.current = sheetHeight;
    }
    const naturalHeight = naturalHeightRef.current || sheetHeight;
    const now = performance.now();

    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight: sheetHeight,
      naturalHeight,
      fullHeight,
      lastY: e.clientY,
      lastTime: now,
      velocityY: 0,
      moved: false,
      startedOnGrip: Boolean((e.target as HTMLElement).closest("[data-sheet-grip]")),
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleDragMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const deltaFromStart = e.clientY - d.startY;
    if (!d.moved && Math.abs(deltaFromStart) < 6) return;
    d.moved = true;

    const now = performance.now();
    const dt = now - d.lastTime;
    if (dt > 0) {
      d.velocityY = (e.clientY - d.lastY) / dt;
      d.lastY = e.clientY;
      d.lastTime = now;
    }

    const targetHeight = d.startHeight - deltaFromStart;
    if (targetHeight >= d.naturalHeight) {
      setDragState({
        height: Math.min(d.fullHeight, targetHeight),
        offsetY: 0,
      });
    } else {
      setDragState({
        height: d.naturalHeight,
        offsetY: Math.max(0, d.naturalHeight - targetHeight),
      });
    }
  };

  const finishDrag = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragState(null);
    if (!d || cancelled) return;

    if (!d.moved) {
      if (d.startedOnGrip && d.fullHeight - d.naturalHeight > 48) {
        setSnap((prev) => (prev === "default" ? "full" : "default"));
      }
      return;
    }

    const next = resolveModalSheetSnap({
      startSnap: snap,
      startHeight: d.startHeight,
      naturalHeight: d.naturalHeight,
      fullHeight: d.fullHeight,
      deltaY: e.clientY - d.startY,
      velocityY: d.velocityY,
    });
    if (next === "closed") {
      onClose();
    } else {
      setSnap(next);
    }
  };

  const isDragging = dragState !== null;

  const content = (
    <div
      className={styles.scrim}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={sheetRef}
        className={`${styles.sheet} ${snap === "full" ? styles.sheetFull : ""} ${isDragging ? styles.sheetDragging : ""}`}
        style={
          dragState
            ? {
                height: dragState.height ?? undefined,
                transform: dragState.offsetY > 0 ? `translateY(${dragState.offsetY}px)` : undefined,
              }
            : undefined
        }
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div
          className={styles.dragZone}
          onPointerDown={handleDragDown}
          onPointerMove={handleDragMove}
          onPointerUp={(e) => finishDrag(e, false)}
          onPointerCancel={(e) => finishDrag(e, true)}
        >
          <div className={styles.gripRow} data-sheet-grip="true" aria-hidden="true">
            <span className={styles.grip} />
          </div>

          <div className={styles.header}>
            <h2 className="type-subheading">{title}</h2>
            <div className={styles.headerActions}>
              {headerAction}
              <IconButton aria-label={`Close ${title}`} onClick={onClose}>
                <X size={18} strokeWidth={1.5} />
              </IconButton>
            </div>
          </div>
        </div>

        {subheader && <div className={styles.subheader}>{subheader}</div>}

        <div
          className={`${styles.body} ${flushBody ? styles.bodyFlush : ""} ${footer ? styles.bodyWithFooter : ""}`}
        >
          {children}
        </div>

        {footer && <div className={styles.footer}>{footer}</div>}
      </div>
    </div>
  );

  if (typeof document === "undefined") return null;
  return createPortal(content, document.body);
}

/**
 * Shared slide-up modal sheet used by mobile web and the Phase 3 mobile spec
 * (`docs/DESIGN.md`): dark scrim, top drag zone (`36x4` grip + header) supporting
 * swipe up to expand (`92dvh`), swipe down to dismiss, interactive header actions,
 * a scrolling body, and an optional sticky safe-area-padded footer.
 */
export function BottomSheet({ open, ...rest }: BottomSheetProps) {
  if (!open) return null;
  return <BottomSheetContent {...rest} />;
}
